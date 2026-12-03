import { spawn } from 'node:child_process';
import { log } from '../log.js';
import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { delimiter, join } from 'node:path';
import { removeFile, writeFileAtomic, isMissing } from './files.js';
import type { AppPaths } from './paths.js';

export const SECRET_STORE_KINDS = ['keychain', 'secret-service', 'dpapi', 'file'] as const;
export type SecretStoreKind = (typeof SECRET_STORE_KINDS)[number];

/**
 * Stores the 256-bit key that encrypts Garmin tokens at rest. Tokens themselves live in
 * an AES-256-GCM file, so only this short key needs the operating system's credential
 * store (and token refreshes never touch the keychain).
 */
export interface KeyStore {
  readonly kind: SecretStoreKind;
  readonly description: string;
  available(): Promise<boolean>;
  read(): Promise<string | null>;
  write(key: string): Promise<void>;
  remove(): Promise<void>;
}

const SERVICE = 'Garmin Connect MCP';
const ACCOUNT = 'token-encryption-key';
const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export class SecretStoreError extends Error {
  constructor(readonly kind: SecretStoreKind, message: string) {
    super(message);
    this.name = 'SecretStoreError';
  }
}

export function generateKey(): string {
  return randomBytes(32).toString('base64url');
}

export function validKey(value: string | null | undefined): value is string {
  return typeof value === 'string' && KEY_PATTERN.test(value);
}

type RunResult = { code: number; stdout: string; stderr: string };

function run(command: string, args: string[], input?: string, timeoutMs = 20_000, env?: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env: env ?? process.env, windowsHide: true });
    } catch {
      resolve({ code: 127, stdout: '', stderr: 'spawn failed' });
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000); });
    child.on('error', () => { clearTimeout(timer); resolve({ code: 127, stdout, stderr: stderr || 'spawn failed' }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input ?? '');
  });
}

async function onPath(binary: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  if (binary.includes('/') || binary.includes('\\')) {
    try { await access(binary, constants.X_OK); return binary; } catch { return null; }
  }
  for (const directory of (env.PATH ?? '').split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, binary);
    try { await access(candidate, constants.X_OK); return candidate; } catch { /* keep looking */ }
  }
  return null;
}

/** macOS login keychain via /usr/bin/security. The key is passed on stdin, never in argv. */
export class KeychainKeyStore implements KeyStore {
  readonly kind = 'keychain' as const;
  readonly description = 'macOS Keychain';
  constructor(private readonly binary = '/usr/bin/security', private readonly service = SERVICE) {}

  async available(): Promise<boolean> {
    return process.platform === 'darwin' && Boolean(await onPath(this.binary));
  }

  async read(): Promise<string | null> {
    const result = await run(this.binary, ['find-generic-password', '-s', this.service, '-a', ACCOUNT, '-w']);
    if (result.code === 44) return null;
    if (result.code !== 0) throw new SecretStoreError(this.kind, 'Could not read the Garmin key from the macOS Keychain. Unlock your login keychain and try again.');
    const key = result.stdout.trim();
    return validKey(key) ? key : null;
  }

  async write(key: string): Promise<void> {
    if (!validKey(key)) throw new SecretStoreError(this.kind, 'Refusing to store an invalid key');
    // `-w` as the last option reads the password from stdin (twice, for confirmation).
    // This is safe here because the key is 43 characters (the prompt truncates at 128).
    const result = await run(this.binary, ['add-generic-password', '-U', '-s', this.service, '-a', ACCOUNT, '-l', this.service, '-j', 'Encrypts Garmin Connect MCP sign-in tokens on this Mac', '-w'], `${key}\n${key}\n`);
    if (result.code !== 0) throw new SecretStoreError(this.kind, 'Could not save the Garmin key to the macOS Keychain');
    if ((await this.read()) !== key) throw new SecretStoreError(this.kind, 'The macOS Keychain did not return the saved key');
  }

  async remove(): Promise<void> {
    const result = await run(this.binary, ['delete-generic-password', '-s', this.service, '-a', ACCOUNT]);
    if (result.code !== 0 && result.code !== 44) throw new SecretStoreError(this.kind, 'Could not remove the Garmin key from the macOS Keychain');
  }
}

/** Freedesktop Secret Service (GNOME Keyring, KWallet) via `secret-tool`. */
export class SecretServiceKeyStore implements KeyStore {
  readonly kind = 'secret-service' as const;
  readonly description = 'system keyring (Secret Service)';
  constructor(private readonly binary = 'secret-tool', private readonly env: NodeJS.ProcessEnv = process.env) {}

  private attributes(): string[] {
    return ['application', 'garmin-connect-mcp', 'kind', ACCOUNT];
  }

  async available(): Promise<boolean> {
    if (process.platform === 'win32' || process.platform === 'darwin') return false;
    if (!this.env.DBUS_SESSION_BUS_ADDRESS) return false;
    const binary = await onPath(this.binary, this.env);
    if (!binary) return false;
    const probe = await run(binary, ['lookup', 'application', 'garmin-connect-mcp', 'kind', 'availability-probe'], undefined, 8_000, this.env);
    // Exit 1 with empty stderr means "not found" (service reachable); errors print to stderr.
    return probe.code === 0 || (probe.code === 1 && !probe.stderr.trim());
  }

  async read(): Promise<string | null> {
    const result = await run(this.binary, ['lookup', ...this.attributes()], undefined, 20_000, this.env);
    if (result.code === 1 && !result.stderr.trim()) return null;
    if (result.code !== 0) throw new SecretStoreError(this.kind, 'Could not read the Garmin key from the system keyring. Make sure it is unlocked.');
    const key = result.stdout.trim();
    return validKey(key) ? key : null;
  }

  async write(key: string): Promise<void> {
    if (!validKey(key)) throw new SecretStoreError(this.kind, 'Refusing to store an invalid key');
    const result = await run(this.binary, ['store', `--label=${SERVICE} token key`, ...this.attributes()], key, 20_000, this.env);
    if (result.code !== 0) throw new SecretStoreError(this.kind, 'Could not save the Garmin key to the system keyring');
    if ((await this.read()) !== key) throw new SecretStoreError(this.kind, 'The system keyring did not return the saved key');
  }

  async remove(): Promise<void> {
    await run(this.binary, ['clear', ...this.attributes()], undefined, 20_000, this.env);
  }
}

/**
 * Environment for the Windows PowerShell child. The value goes through the environment rather than stdin (this
 * doesn't widen access: any process running as this user can call DPAPI anyway). PSModulePath is dropped because
 * one inherited from PowerShell 7 (say, when Claude or the app was started from pwsh) makes Windows PowerShell try
 * to load PowerShell 7's modules, and ConvertTo-SecureString then fails to load.
 */
export function dpapiEnv(value: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, entry] of Object.entries(base)) if (name.toLowerCase() !== 'psmodulepath') env[name] = entry;
  env.GARMIN_MCP_DPAPI_IN = value;
  return env;
}

function powershellCommand(script: string): string[] {
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

/** Windows Data Protection API (current-user scope) through built-in PowerShell. */
export class DpapiKeyStore implements KeyStore {
  readonly kind = 'dpapi' as const;
  readonly description = 'Windows Data Protection (DPAPI)';
  constructor(private readonly path: string, private readonly binary = 'powershell.exe') {}

  async available(): Promise<boolean> {
    return process.platform === 'win32' && Boolean(await onPath(this.binary));
  }

  async read(): Promise<string | null> {
    let protectedValue: string;
    try {
      protectedValue = (await readFile(this.path, 'utf8')).trim();
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (!protectedValue) return null;
    const script = "$ErrorActionPreference='Stop'; $p=$env:GARMIN_MCP_DPAPI_IN.Trim(); $s=ConvertTo-SecureString -String $p; [Console]::Out.Write([System.Net.NetworkCredential]::new('', $s).Password)";
    const result = await run(this.binary, powershellCommand(script), undefined, 30_000, dpapiEnv(protectedValue));
    if (result.code !== 0) {
      log('warn', 'dpapi_unprotect_failed', { code: result.code, stderr: result.stderr.slice(0, 600) });
      throw new SecretStoreError(this.kind, 'Windows could not unprotect the Garmin key. Sign in again from Garmin Connect MCP.');
    }
    const key = result.stdout.trim();
    return validKey(key) ? key : null;
  }

  async write(key: string): Promise<void> {
    if (!validKey(key)) throw new SecretStoreError(this.kind, 'Refusing to store an invalid key');
    const script = "$ErrorActionPreference='Stop'; $k=$env:GARMIN_MCP_DPAPI_IN.Trim(); $s=ConvertTo-SecureString -String $k -AsPlainText -Force; [Console]::Out.Write((ConvertFrom-SecureString -SecureString $s))";
    const result = await run(this.binary, powershellCommand(script), undefined, 30_000, dpapiEnv(key));
    const protectedValue = result.stdout.trim();
    if (result.code !== 0 || !/^[0-9a-fA-F]+$/.test(protectedValue)) {
      log('warn', 'dpapi_protect_failed', { code: result.code, stderr: result.stderr.slice(0, 600) });
      throw new SecretStoreError(this.kind, 'Windows could not protect the Garmin key');
    }
    await writeFileAtomic(this.path, `${protectedValue}\n`);
    if ((await this.read()) !== key) throw new SecretStoreError(this.kind, 'Windows did not return the protected key');
  }

  async remove(): Promise<void> {
    await removeFile(this.path);
  }
}

/** Plain 0600 key file for headless servers and containers (no OS credential store). */
export class FileKeyStore implements KeyStore {
  readonly kind = 'file' as const;
  readonly description = 'private file (no system keychain)';
  constructor(private readonly path: string) {}

  async available(): Promise<boolean> {
    return true;
  }

  async read(): Promise<string | null> {
    try {
      const key = (await readFile(this.path, 'utf8')).trim();
      return validKey(key) ? key : null;
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async write(key: string): Promise<void> {
    if (!validKey(key)) throw new SecretStoreError(this.kind, 'Refusing to store an invalid key');
    await writeFileAtomic(this.path, `${key}\n`);
  }

  async remove(): Promise<void> {
    await removeFile(this.path);
  }
}

export function keyStoreFor(kind: SecretStoreKind, paths: AppPaths): KeyStore {
  switch (kind) {
    case 'keychain': return new KeychainKeyStore();
    case 'secret-service': return new SecretServiceKeyStore();
    case 'dpapi': return new DpapiKeyStore(join(paths.dataDir, 'token-key.dpapi'));
    case 'file': return new FileKeyStore(join(paths.dataDir, 'token-key'));
  }
}

/** Choose the strongest store that actually works in this environment. */
export async function detectKeyStore(paths: AppPaths, preferred?: SecretStoreKind | 'auto'): Promise<KeyStore> {
  if (preferred && preferred !== 'auto') {
    const store = keyStoreFor(preferred, paths);
    if (!(await store.available())) throw new SecretStoreError(preferred, `The ${store.description} is not available in this environment`);
    return store;
  }
  const order: SecretStoreKind[] = process.platform === 'darwin' ? ['keychain', 'file']
    : process.platform === 'win32' ? ['dpapi', 'file']
      : ['secret-service', 'file'];
  for (const kind of order) {
    const store = keyStoreFor(kind, paths);
    if (await store.available()) return store;
  }
  return keyStoreFor('file', paths);
}

