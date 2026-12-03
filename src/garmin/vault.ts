import { readFile } from 'node:fs/promises';
import { SecretBox } from '../crypto.js';
import { isMissing, readJsonFile, removeFile, writeFileAtomic, writeJsonFile } from '../platform/files.js';
import type { AppPaths } from '../platform/paths.js';
import { detectKeyStore, generateKey, keyStoreFor, type KeyStore, type SecretStoreKind } from '../platform/secrets.js';
import type { SettingsStore } from '../settings.js';
import { storedAccountSchema, type GarminProfile, type StoredAccount } from './types.js';

const ACCOUNT_AAD = 'garmin-connect-mcp/account/v1';

export class VaultError extends Error {
  constructor(readonly code: 'locked' | 'corrupt', message: string) {
    super(message);
    this.name = 'VaultError';
  }
}

export type AuthState = { needsReauth: boolean; reason?: string; since?: string };

/**
 * Encrypted single-account storage. The Garmin tokens are sealed with AES-256-GCM in
 * `garmin-account.enc`; the 256-bit key is kept in the OS credential store selected at
 * sign-in (macOS Keychain, Secret Service, Windows DPAPI) or a private file on servers.
 */
export class AccountVault {
  private keyCache: { kind: SecretStoreKind; key: string } | null = null;

  constructor(private readonly paths: AppPaths, private readonly settings: SettingsStore, private readonly env: NodeJS.ProcessEnv = process.env) {}

  private async configuredStore(): Promise<KeyStore | null> {
    const { secretStore } = await this.settings.stored();
    return secretStore ? keyStoreFor(secretStore, this.paths) : null;
  }

  private async key(createWith?: KeyStore): Promise<{ kind: SecretStoreKind; key: string } | null> {
    if (this.keyCache) return this.keyCache;
    const store = createWith ?? await this.configuredStore();
    if (!store) return null;
    let key = await store.read();
    if (!key && createWith) {
      key = generateKey();
      await store.write(key);
    }
    if (!key) return null;
    this.keyCache = { kind: store.kind, key };
    return this.keyCache;
  }

  async hasAccount(): Promise<boolean> {
    try {
      await readFile(this.paths.accountFile);
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }

  async load(): Promise<StoredAccount | null> {
    let sealed: string;
    try {
      sealed = await readFile(this.paths.accountFile, 'utf8');
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    const decrypt = (key: { key: string }): StoredAccount | null => {
      try {
        return storedAccountSchema.parse(new SecretBox(Buffer.from(key.key, 'base64url')).decryptJson(sealed, ACCOUNT_AAD));
      } catch {
        return null;
      }
    };
    let key = await this.key();
    if (!key) throw new VaultError('locked', 'The key that protects your Garmin sign-in is missing. Sign in again from Garmin Connect MCP.');
    let account = decrypt(key);
    if (!account) {
      // A long-running process may hold the key from before a sign-out and new sign-in in the app: re-read it once.
      this.keyCache = null;
      key = await this.key();
      account = key ? decrypt(key) : null;
    }
    if (!account) throw new VaultError('corrupt', 'Your saved Garmin sign-in could not be decrypted. Sign in again from Garmin Connect MCP.');
    return account;
  }

  async save(account: StoredAccount): Promise<void> {
    const parsed = storedAccountSchema.parse(account);
    let key = await this.key();
    if (!key) {
      const preferred = this.env.GARMIN_MCP_SECRET_STORE?.trim() as SecretStoreKind | 'auto' | undefined;
      const store = await detectKeyStore(this.paths, preferred || 'auto');
      key = await this.key(store);
      if (!key) throw new VaultError('locked', 'Could not create a key to protect your Garmin sign-in');
      await this.settings.update({ secretStore: store.kind });
    }
    await writeFileAtomic(this.paths.accountFile, new SecretBox(Buffer.from(key.key, 'base64url')).encryptJson(parsed, ACCOUNT_AAD));
  }

  async clear(): Promise<void> {
    await removeFile(this.paths.accountFile);
    await removeFile(this.paths.profileFile);
    await removeFile(this.paths.authStateFile);
    await removeFile(this.paths.pendingLoginFile);
    const store = await this.configuredStore();
    if (store) await store.remove().catch(() => undefined);
    this.keyCache = null;
    await this.settings.update({ secretStore: null });
  }

  async secretStoreKind(): Promise<SecretStoreKind | null> {
    return (await this.settings.stored()).secretStore;
  }

  async authState(): Promise<AuthState> {
    return (await readJsonFile<AuthState>(this.paths.authStateFile)) ?? { needsReauth: false };
  }

  async markNeedsReauth(reason: string): Promise<void> {
    await writeJsonFile(this.paths.authStateFile, { needsReauth: true, reason, since: new Date().toISOString() } satisfies AuthState);
  }

  async clearAuthState(): Promise<void> {
    await removeFile(this.paths.authStateFile);
  }

  async cachedProfile(): Promise<(GarminProfile & { subject?: string }) | null> {
    return readJsonFile<GarminProfile & { subject?: string }>(this.paths.profileFile);
  }

  async saveProfile(profile: GarminProfile & { subject: string }): Promise<void> {
    await writeJsonFile(this.paths.profileFile, profile);
  }
}
