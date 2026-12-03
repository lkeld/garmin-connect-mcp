import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { readJsonFile, writeJsonFile } from '../platform/files.js';
import type { AppPaths } from '../platform/paths.js';
import { isCompiledBinary } from '../runtime.js';
import { VERSION } from '../version.js';
import { RELEASE_PUBLIC_KEY } from './public-key.js';

export const DEFAULT_MANIFEST_URL = 'https://github.com/lkeld/garmin-connect-mcp/releases/latest/download/latest.json';

const assetSchema = z.object({
  url: z.string().url(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  signature: z.string().min(80).max(100),
  size: z.number().int().positive(),
  name: z.string().min(1).max(200),
});
export const manifestSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  releasedAt: z.string(),
  notes: z.string().max(20_000).default(''),
  assets: z.record(z.string(), assetSchema),
});
export type ReleaseManifest = z.infer<typeof manifestSchema>;
export type ReleaseAsset = z.infer<typeof assetSchema>;

/** How this copy was installed decides which asset updates it. */
export type InstallKind = 'macos-app' | 'windows-setup' | 'deb' | 'rpm' | 'standalone' | 'npm' | 'docker' | 'development';

export function compareVersions(a: string, b: string): number {
  const parse = (value: string) => {
    const [core, pre] = value.split('-', 2) as [string, string | undefined];
    return { parts: core.split('.').map((part) => Number(part) || 0), pre };
  };
  const left = parse(a);
  const right = parse(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left.parts[index] ?? 0) - (right.parts[index] ?? 0);
    if (difference) return Math.sign(difference);
  }
  if (left.pre && !right.pre) return -1;
  if (!left.pre && right.pre) return 1;
  return (left.pre ?? '').localeCompare(right.pre ?? '', 'en', { numeric: true });
}

export function detectInstallKind(env: NodeJS.ProcessEnv = process.env, execPath = process.execPath): InstallKind {
  const declared = env.GARMIN_MCP_INSTALL_KIND?.trim();
  if (declared) return declared as InstallKind;
  if (env.GARMIN_MCP_DOCKER === '1') return 'docker';
  if (!isCompiledBinary()) return /node_modules/.test(process.argv[1] ?? '') ? 'npm' : 'development';
  // Packagers drop an install.json next to the engine binary.
  const marker = join(dirname(execPath), 'install.json');
  if (existsSync(marker)) {
    try {
      const kind = (JSON.parse(readFileSync(marker, 'utf8')) as { kind?: string }).kind;
      if (kind) return kind as InstallKind;
    } catch { /* fall through */ }
  }
  if (execPath.includes('.app/Contents/')) return 'macos-app';
  return 'standalone';
}

export function assetKey(kind: InstallKind, platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  const cpu = arch === 'arm64' ? 'arm64' : 'x64';
  switch (kind) {
    case 'macos-app': return 'macos-app';
    case 'windows-setup': return `windows-${cpu}-setup`;
    case 'deb': return `linux-${cpu}-deb`;
    case 'rpm': return `linux-${cpu}-rpm`;
    case 'standalone': return `${platform === 'win32' ? 'windows' : platform === 'darwin' ? 'darwin' : 'linux'}-${cpu}-binary`;
    default: return null;
  }
}

export function verifySignature(bytes: Buffer, signature: string, publicKey = RELEASE_PUBLIC_KEY): boolean {
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKey, 'base64').toString('base64url') }, format: 'jwk' });
    return verify(null, bytes, key, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

export type UpdateCheck = {
  currentVersion: string;
  latestVersion: string | null;
  available: boolean;
  installKind: InstallKind;
  notes: string | null;
  releasedAt: string | null;
  asset: (ReleaseAsset & { key: string }) | null;
  howToUpdate: string;
  checkedAt: string;
  error?: string;
};

const HOW_TO_UPDATE: Record<InstallKind, string> = {
  'macos-app': 'The Garmin Connect MCP app installs updates automatically in the background (or choose Check for Updates… in its menu).',
  'windows-setup': 'The Garmin Connect MCP app installs updates automatically in the background (no action needed).',
  deb: 'Open the Garmin Connect MCP app and choose Install update (or install the new .deb).',
  rpm: 'Open the Garmin Connect MCP app and choose Install update (or install the new .rpm).',
  standalone: 'Run `garmin-connect-mcp update`.',
  npm: 'Run `npm install -g garmin-connect-mcp@latest`.',
  docker: 'Pull the new image and recreate the container (`docker compose pull && docker compose up -d`).',
  development: 'Pull the latest source and rebuild.',
};

export class Updater {
  constructor(
    private readonly paths: AppPaths,
    private readonly options: { manifestUrl?: string; fetcher?: typeof fetch; installKind?: InstallKind; publicKey?: string } = {},
  ) {}

  private get cacheFile(): string {
    return join(this.paths.dataDir, 'update-check.json');
  }

  private manifestUrl(): string {
    return this.options.manifestUrl ?? process.env.GARMIN_MCP_UPDATE_URL ?? DEFAULT_MANIFEST_URL;
  }

  async fetchManifest(): Promise<ReleaseManifest> {
    const response = await (this.options.fetcher ?? fetch)(this.manifestUrl(), { headers: { Accept: 'application/json', 'User-Agent': `garmin-connect-mcp/${VERSION}` }, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(response.status === 404 ? 'No published release was found yet' : `The update server returned HTTP ${response.status}`);
    return manifestSchema.parse(await response.json());
  }

  /** The last stored check (no network). Starts a background refresh when older than `maxAgeMs`. */
  async cached(maxAgeMs: number): Promise<UpdateCheck | null> {
    const cached = await readJsonFile<UpdateCheck>(this.cacheFile);
    const fresh = cached && cached.currentVersion === VERSION && Date.now() - Date.parse(cached.checkedAt) < maxAgeMs;
    if (!fresh) void this.check().catch(() => undefined);
    return cached && cached.currentVersion === VERSION ? cached : null;
  }

  /** Check for a newer release. `maxAgeMs` reuses a recent result to avoid network calls. */
  async check(maxAgeMs = 0): Promise<UpdateCheck> {
    const installKind = this.options.installKind ?? detectInstallKind();
    if (maxAgeMs > 0) {
      const cached = await readJsonFile<UpdateCheck>(this.cacheFile);
      if (cached && cached.currentVersion === VERSION && Date.now() - Date.parse(cached.checkedAt) < maxAgeMs) return cached;
    }
    const base = { currentVersion: VERSION, installKind, howToUpdate: HOW_TO_UPDATE[installKind], checkedAt: new Date().toISOString() };
    let result: UpdateCheck;
    try {
      const manifest = await this.fetchManifest();
      const available = compareVersions(manifest.version, VERSION) > 0;
      const key = assetKey(installKind);
      const asset = key && manifest.assets[key] ? { ...manifest.assets[key], key } : null;
      result = { ...base, latestVersion: manifest.version, available, notes: manifest.notes || null, releasedAt: manifest.releasedAt, asset };
    } catch (error) {
      result = { ...base, latestVersion: null, available: false, notes: null, releasedAt: null, asset: null, error: error instanceof Error ? error.message : 'Update check failed' };
    }
    await writeJsonFile(this.cacheFile, result).catch(() => undefined);
    return result;
  }

  /** Download the update for this install and verify its checksum and Ed25519 signature. */
  async download(check?: UpdateCheck): Promise<{ path: string; version: string; asset: string; verified: true }> {
    const current = check ?? await this.check();
    if (!current.available || !current.latestVersion) throw new Error('No update is available');
    if (!current.asset) throw new Error(`This copy was installed as "${current.installKind}". ${current.howToUpdate}`);
    const asset = current.asset;
    const response = await (this.options.fetcher ?? fetch)(asset.url, { redirect: 'follow', headers: { 'User-Agent': `garmin-connect-mcp/${VERSION}` }, signal: AbortSignal.timeout(15 * 60_000) });
    if (!response.ok || !response.body) throw new Error(`Download failed (HTTP ${response.status})`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > Math.max(asset.size * 1.05, asset.size + 1024)) { await reader.cancel(); throw new Error('The download is larger than expected; aborted'); }
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length !== asset.size) throw new Error('The download is incomplete; try again');
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw new Error('The download is corrupted (checksum mismatch); try again');
    if (!verifySignature(bytes, asset.signature, this.options.publicKey)) throw new Error('The update is not signed by the Garmin Connect MCP release key; refusing to install it');
    const directory = join(this.paths.dataDir, 'updates');
    await rm(directory, { recursive: true, force: true });
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const target = join(directory, basename(asset.name));
    await writeFile(target, bytes, { mode: 0o600 });
    return { path: target, version: current.latestVersion, asset: asset.key, verified: true };
  }

  /** Replace this standalone binary with the verified new one (used by `garmin-connect-mcp update`). */
  async installStandalone(downloaded: string, target = process.execPath): Promise<void> {
    const staged = `${target}.new`;
    await writeFile(staged, await readFile(downloaded), { mode: 0o755 });
    if (process.platform !== 'win32') {
      await chmod(staged, 0o755);
      await rename(staged, target);
    } else {
      // A running .exe cannot be overwritten on Windows, but it can be renamed out of the way.
      const old = `${target}.old`;
      await rm(old, { force: true }).catch(() => undefined);
      await rename(target, old);
      await rename(staged, target);
    }
  }
}
