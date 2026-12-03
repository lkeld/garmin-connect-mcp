import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assetKey, compareVersions, Updater, verifySignature, type ReleaseManifest } from '../src/update/updater.js';
import { VERSION } from '../src/version.js';
import { tempPaths } from './helpers/fakes.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const publicKeyBase64 = Buffer.from(publicKey.export({ format: 'jwk' }).x as string, 'base64url').toString('base64');
const payload = Buffer.from('new engine binary bytes');
const signatureFor = (bytes: Buffer) => sign(null, bytes, privateKey).toString('base64');

let server: Server;
let origin = '';
let served: Record<string, Buffer | string> = {};

beforeAll(async () => {
  server = createServer((req, res) => {
    const body = served[req.url ?? ''];
    if (body === undefined) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': typeof body === 'string' ? 'application/json' : 'application/octet-stream' });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

function publish(version: string, bytes = payload, overrides: Partial<{ sha256: string; signature: string; size: number }> = {}): void {
  const manifest: ReleaseManifest = {
    version,
    releasedAt: '2026-12-10T00:00:00Z',
    notes: '- Fixed a sync bug',
    assets: {
      [assetKey('standalone') as string]: {
        url: `${origin}/download/engine`,
        name: 'garmin-connect-mcp',
        size: overrides.size ?? bytes.length,
        sha256: overrides.sha256 ?? createHash('sha256').update(bytes).digest('hex'),
        signature: overrides.signature ?? signatureFor(bytes),
      },
    },
  };
  served = { '/latest.json': JSON.stringify(manifest), '/download/engine': bytes };
}

describe('updates', () => {
  it('orders versions including pre-releases', () => {
    expect(compareVersions('1.0.1', '1.0.0')).toBe(1);
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('2.0.0-beta.2', '2.0.0')).toBe(-1);
    expect(compareVersions('2.0.0-beta.10', '2.0.0-beta.2')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });

  it('maps install kinds to release assets', () => {
    expect(assetKey('windows-setup', 'win32', 'x64')).toBe('windows-x64-setup');
    expect(assetKey('deb', 'linux', 'arm64')).toBe('linux-arm64-deb');
    expect(assetKey('standalone', 'darwin', 'arm64')).toBe('darwin-arm64-binary');
    expect(assetKey('npm')).toBeNull();
  });

  it('verifies Ed25519 signatures with a raw base64 public key (Sparkle format)', () => {
    expect(verifySignature(payload, signatureFor(payload), publicKeyBase64)).toBe(true);
    expect(verifySignature(Buffer.from('tampered'), signatureFor(payload), publicKeyBase64)).toBe(false);
    expect(verifySignature(payload, 'not-base64!', publicKeyBase64)).toBe(false);
  });

  it('finds, downloads and verifies a newer release', async () => {
    publish('99.0.0');
    const paths = await tempPaths();
    const updater = new Updater(paths, { manifestUrl: `${origin}/latest.json`, installKind: 'standalone', publicKey: publicKeyBase64 });
    const check = await updater.check();
    expect(check).toMatchObject({ currentVersion: VERSION, latestVersion: '99.0.0', available: true, notes: '- Fixed a sync bug' });
    const downloaded = await updater.download(check);
    expect(await readFile(downloaded.path)).toEqual(payload);
    const target = join(paths.dataDir, 'fake-binary');
    await writeFile(target, 'old');
    await updater.installStandalone(downloaded.path, target);
    expect(await readFile(target)).toEqual(payload);
    expect((await updater.cached(60_000))?.latestVersion).toBe('99.0.0');
  });

  it('refuses tampered, truncated or wrongly signed downloads', async () => {
    const paths = await tempPaths();
    const updater = new Updater(paths, { manifestUrl: `${origin}/latest.json`, installKind: 'standalone', publicKey: publicKeyBase64 });
    publish('99.0.0', payload, { sha256: 'a'.repeat(64) });
    await expect(updater.download()).rejects.toThrow(/checksum/);
    const other = generateKeyPairSync('ed25519').privateKey;
    publish('99.0.0', payload, { signature: sign(null, payload, other).toString('base64') });
    await expect(updater.download()).rejects.toThrow(/not signed/);
    publish('99.0.0', payload, { size: payload.length + 10 });
    await expect(updater.download()).rejects.toThrow(/incomplete/);
  });

  it('reports no update for the same version and explains other install kinds', async () => {
    publish(VERSION);
    const paths = await tempPaths();
    expect(await new Updater(paths, { manifestUrl: `${origin}/latest.json`, installKind: 'standalone' }).check()).toMatchObject({ available: false });
    publish('99.0.0');
    const npm = await new Updater(paths, { manifestUrl: `${origin}/latest.json`, installKind: 'npm' }).check();
    expect(npm).toMatchObject({ available: true, asset: null, howToUpdate: expect.stringContaining('npm install -g') });
    await expect(new Updater(paths, { manifestUrl: `${origin}/latest.json`, installKind: 'npm' }).download(npm)).rejects.toThrow(/npm install/);
  });

  it('turns network problems into a readable result instead of throwing', async () => {
    const paths = await tempPaths();
    const result = await new Updater(paths, { manifestUrl: `${origin}/missing.json`, installKind: 'standalone' }).check();
    expect(result).toMatchObject({ available: false, error: 'No published release was found yet' });
  });
});
