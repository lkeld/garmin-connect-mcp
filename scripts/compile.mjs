#!/usr/bin/env node
// Compile the engine into standalone executables (no Node.js required) with Bun.
// Usage: node scripts/compile.mjs [--targets darwin-arm64,darwin-x64,linux-x64,linux-arm64,windows-x64,windows-arm64] [--out build/bin]
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const host = `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
const targets = option('targets', host).split(',').map((value) => value.trim()).filter(Boolean);
const outDir = resolve(root, option('out', 'build/bin'));
const known = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'linux-x64-musl', 'linux-arm64-musl', 'windows-x64', 'windows-arm64'];

const bun = process.env.BUN ?? 'bun';
const version = spawnSync(bun, ['--version'], { encoding: 'utf8' });
if (version.status !== 0) {
  console.error('Bun is required to compile standalone binaries: https://bun.sh');
  process.exit(1);
}

for (const target of targets) {
  if (!known.includes(target)) {
    console.error(`Unknown target ${target}. Known: ${known.join(', ')}`);
    process.exit(1);
  }
  const directory = join(outDir, target);
  mkdirSync(directory, { recursive: true });
  const outfile = join(directory, target.startsWith('windows') ? 'garmin-connect-mcp.exe' : 'garmin-connect-mcp');
  const buildArgs = ['build', join(root, 'src', 'bin.ts'), '--compile', `--target=bun-${target}`, '--minify', `--outfile=${outfile}`];
  if (target.startsWith('windows')) buildArgs.push('--windows-title=Garmin Connect MCP', '--windows-publisher=Garmin Connect MCP contributors', '--windows-description=Garmin Connect MCP server');
  console.log(`Compiling ${target} with Bun ${version.stdout.trim()}…`);
  let result = spawnSync(bun, buildArgs, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0 && target.startsWith('windows')) {
    // Bun can only embed Windows version metadata when compiling on Windows; elsewhere build without it.
    result = spawnSync(bun, buildArgs.filter((arg) => !arg.startsWith('--windows-')), { cwd: root, stdio: 'inherit' });
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
  console.log(`  → ${outfile} (${(statSync(outfile).size / 1048576).toFixed(1)} MiB)`);
}
