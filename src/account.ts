import { randomBytes } from 'node:crypto';
import { SecretBox } from './crypto.js';
import { readJsonFile, removeFile, writeJsonFile } from './platform/files.js';
import type { AppPaths } from './platform/paths.js';
import type { SettingsStore } from './settings.js';
import type { GarminClient } from './garmin/client.js';
import { completeMfa, completeTicketLogin, credentialLogin, GarminAuthError } from './garmin/sso.js';
import type { LoginSuccess, MfaState, Region, StoredAccount } from './garmin/types.js';
import { VaultError, type AccountVault } from './garmin/vault.js';

const PENDING_AAD = 'garmin-connect-mcp/pending-mfa/v1';
const PENDING_TTL_MS = 10 * 60_000;

export type AccountSummary = {
  displayName: string | null;
  fullName: string | null;
  profileImageUrl: string | null;
  region: Region;
  subject: string;
};

export type AccountStatus = {
  connected: boolean;
  needsReauth: boolean;
  reauthReason: string | null;
  account: AccountSummary | null;
  tokenExpiresAt: string | null;
  signedInAt: string | null;
  secretStore: string | null;
  error: string | null;
};

type PendingLogin = { expiresAt: number; sealed: string; region: Region };

export type PasswordLoginResult =
  | { status: 'success'; account: AccountSummary }
  | { status: 'mfa'; method: string; challenge: string };

/** Sign-in, sign-out and status for the single Garmin account on this computer. */
export class AccountService {
  constructor(
    private readonly paths: AppPaths,
    private readonly settings: SettingsStore,
    private readonly vault: AccountVault,
    private readonly client: GarminClient,
  ) {}

  async status(): Promise<AccountStatus> {
    let account: StoredAccount | null = null;
    let error: string | null = null;
    try {
      account = await this.vault.load();
    } catch (cause) {
      error = cause instanceof VaultError ? cause.message : 'Could not read the saved Garmin sign-in';
    }
    const authState = await this.vault.authState();
    const profile = account ? await this.vault.cachedProfile() : null;
    const sameProfile = profile && account && profile.subject === account.subject ? profile : null;
    return {
      connected: Boolean(account),
      needsReauth: Boolean(error) || (Boolean(account) && authState.needsReauth),
      reauthReason: error ?? (authState.needsReauth ? authState.reason ?? 'Garmin asked you to sign in again' : null),
      account: account ? {
        displayName: sameProfile?.displayName ?? null,
        fullName: sameProfile?.fullName ?? null,
        profileImageUrl: sameProfile?.profileImageUrl ?? null,
        region: account.region,
        subject: account.subject,
      } : null,
      tokenExpiresAt: account ? new Date(account.tokens.expiresAt * 1000).toISOString() : null,
      signedInAt: account?.savedAt ?? null,
      secretStore: await this.vault.secretStoreKind(),
      error,
    };
  }

  /** Finish sign-in with a service ticket captured from Garmin's own sign-in page. */
  async loginWithTicket(ticket: string, region: Region, serviceUrl?: string): Promise<AccountSummary> {
    return this.finish(await completeTicketLogin(ticket.trim(), region, serviceUrl), region);
  }

  async loginWithPassword(email: string, password: string, region: Region): Promise<PasswordLoginResult> {
    const result = await credentialLogin(email, password, region);
    if (result.status === 'success') return { status: 'success', account: await this.finish(result, region) };
    return { status: 'mfa', method: result.method, challenge: await this.savePending(result.state, region) };
  }

  async submitMfa(challenge: string, code: string): Promise<AccountSummary> {
    const { state, region } = await this.loadPending(challenge);
    try {
      const result = await completeMfa(code, state);
      await removeFile(this.paths.pendingLoginFile);
      return await this.finish(result, region);
    } catch (error) {
      if (error instanceof GarminAuthError && error.code !== 'invalid_mfa') await removeFile(this.paths.pendingLoginFile);
      throw error;
    }
  }

  async logout(): Promise<void> {
    await this.vault.clear();
  }

  private async finish(login: LoginSuccess, region: Region): Promise<AccountSummary> {
    const account: StoredAccount = { version: 1, region, subject: login.subject, tokens: login.tokens, savedAt: new Date().toISOString() };
    await this.vault.save(account);
    await this.vault.clearAuthState();
    await this.settings.update({ region });
    const social = login.profile;
    await this.vault.saveProfile({
      subject: login.subject,
      ...(social.profileId !== undefined ? { profileId: social.profileId as number | string } : {}),
      ...(typeof social.displayName === 'string' ? { displayName: social.displayName } : {}),
      ...(typeof social.fullName === 'string' ? { fullName: social.fullName } : {}),
      ...(typeof social.userName === 'string' ? { userName: social.userName } : {}),
      ...(typeof social.profileImageUrlMedium === 'string' ? { profileImageUrl: social.profileImageUrlMedium } : {}),
      fetchedAt: new Date(0).toISOString(),
    });
    // Load timezone and units now so the first AI request is fast; failures are non-fatal.
    const profile = await this.client.profile(true).catch(() => null);
    return {
      displayName: profile?.displayName ?? (typeof social.displayName === 'string' ? social.displayName : null),
      fullName: profile?.fullName ?? (typeof social.fullName === 'string' ? social.fullName : null),
      profileImageUrl: profile?.profileImageUrl ?? (typeof social.profileImageUrlMedium === 'string' ? social.profileImageUrlMedium : null),
      region,
      subject: login.subject,
    };
  }

  /** The MFA session cookies are sealed with a one-time key that only the caller holds. */
  private async savePending(state: MfaState, region: Region): Promise<string> {
    const key = randomBytes(32);
    const pending: PendingLogin = { expiresAt: Date.now() + PENDING_TTL_MS, sealed: new SecretBox(key).encryptJson(state, PENDING_AAD), region };
    await writeJsonFile(this.paths.pendingLoginFile, pending);
    return key.toString('base64url');
  }

  private async loadPending(challenge: string): Promise<{ state: MfaState; region: Region }> {
    const pending = await readJsonFile<PendingLogin>(this.paths.pendingLoginFile);
    if (!pending || pending.expiresAt < Date.now()) {
      await removeFile(this.paths.pendingLoginFile);
      throw new GarminAuthError('mfa_expired', 'The verification step expired. Start the sign-in again.');
    }
    const key = Buffer.from(challenge, 'base64url');
    if (key.length !== 32) throw new GarminAuthError('invalid_state', 'The verification session is invalid. Start the sign-in again.');
    try {
      return { state: new SecretBox(key).decryptJson<MfaState>(pending.sealed, PENDING_AAD), region: pending.region };
    } catch {
      throw new GarminAuthError('invalid_state', 'The verification session is invalid. Start the sign-in again.');
    }
  }
}
