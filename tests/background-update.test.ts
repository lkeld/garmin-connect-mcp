import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { backgroundUpdateLauncher, bundleVersion, maybeStartBackgroundUpdate, RETRY_AFTER_MS, type Launcher } from '../src/update/background.js';
import type { Updater, UpdateCheck } from '../src/update/updater.js';
import { VERSION } from '../src/version.js';
import { tempPaths } from './helpers/fakes.js';

async function fakeMacApp(version: string): Promise<string> {
  const bundle = join(await mkdtemp(join(tmpdir(), 'gcm-bg-')), 'Garmin Connect MCP.app');
  await mkdir(join(bundle, 'Contents', 'MacOS'), { recursive: true });
  await writeFile(join(bundle, 'Contents', 'Info.plist'), `<?xml version="1.0"?>\n<plist version="1.0"><dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>${version}</string>\n</dict></plist>\n`);
  return join(bundle, 'Contents', 'MacOS', 'garmin-connect-mcp');
}

function fakeUpdater(result: Partial<UpdateCheck>): Updater {
  const check: UpdateCheck = { currentVersion: VERSION, latestVersion: null, available: false, installKind: 'macos-app', notes: null, releasedAt: null, asset: null, howToUpdate: '', checkedAt: new Date().toISOString(), ...result };
  return { check: async () => check } as unknown as Updater;
}

describe('background updates', () => {
  it('starts the Mac app invisibly with --background-update', async () => {
    const execPath = await fakeMacApp(VERSION);
    const launcher = backgroundUpdateLauncher('macos-app', execPath, {});
    expect(launcher?.command).toBe('/usr/bin/open');
    expect(launcher?.args).toEqual(['-n', '-g', '-j', '-a', join(execPath, '..', '..', '..'), '--args', '--background-update']);
    expect(backgroundUpdateLauncher('macos-app', execPath, { GARMIN_MCP_APPCAST_URL: 'http://127.0.0.1:9/appcast.xml' })?.args).toContain('GARMIN_MCP_APPCAST_URL=http://127.0.0.1:9/appcast.xml');
  });

  it('only updates installs that can update silently', async () => {
    expect(backgroundUpdateLauncher('macos-app', '/usr/local/bin/garmin-connect-mcp', {})).toBeNull();
    expect(backgroundUpdateLauncher('windows-setup', join(tmpdir(), 'nowhere', 'garmin-connect-mcp.exe'), {})).toBeNull();
    for (const kind of ['deb', 'rpm', 'standalone', 'npm', 'docker', 'development'] as const) expect(backgroundUpdateLauncher(kind, '/x/y', {})).toBeNull();
  });

  it('reads the installed bundle version', async () => {
    const execPath = await fakeMacApp('9.8.7');
    expect(bundleVersion(join(execPath, '..', '..', '..'))).toBe('9.8.7');
  });

  it('launches once per version, then waits before retrying', async () => {
    const execPath = await fakeMacApp(VERSION);
    const paths = await tempPaths();
    const launched: Launcher[] = [];
    let clock = Date.parse('2026-12-03T00:00:00Z');
    const options = { env: {}, installKind: 'macos-app' as const, execPath, updater: fakeUpdater({ available: true, latestVersion: '99.0.0' }), launch: (launcher: Launcher) => launched.push(launcher), now: () => clock };
    expect(await maybeStartBackgroundUpdate(paths, options)).toBe('started');
    expect(await maybeStartBackgroundUpdate(paths, options)).toBe('recently-attempted');
    clock += RETRY_AFTER_MS + 1;
    expect(await maybeStartBackgroundUpdate(paths, options)).toBe('started');
    expect(launched).toHaveLength(2);
    expect(launched[0]?.args).toContain('--background-update');
  });

  it('does nothing when up to date, already installed, failing or switched off', async () => {
    const paths = await tempPaths();
    const never = (): void => { throw new Error('should not launch'); };
    const base = { env: {}, installKind: 'macos-app' as const, launch: never };
    expect(await maybeStartBackgroundUpdate(paths, { ...base, execPath: await fakeMacApp(VERSION), updater: fakeUpdater({ available: false, latestVersion: VERSION }) })).toBe('up-to-date');
    expect(await maybeStartBackgroundUpdate(paths, { ...base, execPath: await fakeMacApp('99.0.0'), updater: fakeUpdater({ available: true, latestVersion: '99.0.0' }) })).toBe('already-installed');
    expect(await maybeStartBackgroundUpdate(paths, { ...base, execPath: await fakeMacApp(VERSION), updater: fakeUpdater({ error: 'offline' }) })).toBe('check-failed');
    expect(await maybeStartBackgroundUpdate(paths, { ...base, env: { GARMIN_MCP_AUTO_UPDATE: '0' }, execPath: await fakeMacApp(VERSION), updater: fakeUpdater({ available: true, latestVersion: '99.0.0' }) })).toBe('disabled');
    expect(await maybeStartBackgroundUpdate(paths, { ...base, installKind: 'deb', execPath: '/usr/lib/garmin-connect-mcp/garmin-connect-mcp', updater: fakeUpdater({ available: true, latestVersion: '99.0.0' }) })).toBe('unsupported');
  });
});

describe('restart needed after an in-place update', () => {
  it('asks the replaced binary for its version (Linux/Windows packages)', async () => {
    const { installedNewerVersion } = await import('../src/update/background.js');
    const { writeFile: write, mkdtemp: temp } = await import('node:fs/promises');
    const binary = join(await temp(join(tmpdir(), 'gcm-bin-')), 'garmin-connect-mcp');
    await write(binary, 'old');
    const { statSync } = await import('node:fs');
    const info = statSync(binary);
    const stamp = `${info.ino}:${info.size}:${info.mtimeMs}`;
    expect(installedNewerVersion('deb', binary, stamp, () => '99.0.0')).toBeNull();
    await write(binary, 'new binary bytes');
    expect(installedNewerVersion('deb', binary, stamp, () => '99.0.0')).toBe('99.0.0');
    expect(installedNewerVersion('deb', binary, stamp, () => VERSION)).toBeNull();
    expect(installedNewerVersion('npm', binary, stamp, () => '99.0.0')).toBeNull();
  });
});
