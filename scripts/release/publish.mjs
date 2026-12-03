#!/usr/bin/env node
// Sign release artifacts, write latest.json (engine updater) and appcast.xml (Sparkle), and create the GitHub release.
//   node scripts/release/publish.mjs [--draft] [--dry-run] [--target <branch|sha>]
// Picks up whatever was built: dist/*.dmg, dist/*-setup.exe, dist/*.deb, dist/*.rpm and build/bin/<target>/ engines.
import { createHash, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPrivateKey, publicKeyBase64 } from './keys.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] : undefined; };
const repo = 'lkeld/garmin-connect-mcp';
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const tag = `v${version}`;
const [major, minor, patch] = version.split('-')[0].split('.').map(Number);
const buildNumber = major * 10000 + minor * 100 + patch;
// 1.0.0 only updates while its window is open, silently on quit. Marking releases critical for builds below
// 1.0.1 makes those copies show Sparkle's "Install Update" window as soon as they're opened. 1.0.1+ installs
// update silently in the background, so this doesn't affect them.
const SILENT_UPDATES_SINCE_BUILD = 10001;
const privateKey = loadPrivateKey();
const embeddedKey = readFileSync(join(root, 'src/update/public-key.ts'), 'utf8').match(/RELEASE_PUBLIC_KEY = '([^']+)'/)?.[1];
if (embeddedKey !== publicKeyBase64(privateKey)) throw new Error('The signing key does not match src/update/public-key.ts; run `node scripts/release/keys.mjs sync`');

const out = join(root, 'dist', 'release');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const candidates = [
  { key: 'macos-app', from: join(root, 'dist', `Garmin-Connect-MCP-${version}-mac.dmg`), name: `Garmin-Connect-MCP-${version}-mac.dmg`, alias: 'Garmin-Connect-MCP-mac.dmg' },
  { key: 'windows-x64-setup', from: join(root, 'dist', `Garmin-Connect-MCP-${version}-windows-x64-setup.exe`), name: `Garmin-Connect-MCP-${version}-windows-x64-setup.exe`, alias: 'Garmin-Connect-MCP-windows-x64-setup.exe' },
  { key: 'windows-arm64-setup', from: join(root, 'dist', `Garmin-Connect-MCP-${version}-windows-arm64-setup.exe`), name: `Garmin-Connect-MCP-${version}-windows-arm64-setup.exe`, alias: 'Garmin-Connect-MCP-windows-arm64-setup.exe' },
  { key: 'linux-x64-deb', from: join(root, 'dist', `garmin-connect-mcp_${version}_amd64.deb`), name: `garmin-connect-mcp_${version}_amd64.deb` },
  { key: 'linux-arm64-deb', from: join(root, 'dist', `garmin-connect-mcp_${version}_arm64.deb`), name: `garmin-connect-mcp_${version}_arm64.deb` },
  { key: 'linux-x64-rpm', from: join(root, 'dist', `garmin-connect-mcp-${version}-1.x86_64.rpm`), name: `garmin-connect-mcp-${version}-1.x86_64.rpm` },
  { key: 'linux-arm64-rpm', from: join(root, 'dist', `garmin-connect-mcp-${version}-1.aarch64.rpm`), name: `garmin-connect-mcp-${version}-1.aarch64.rpm` },
  { key: 'linux-x64-binary', from: join(root, 'build/bin/linux-x64/garmin-connect-mcp'), name: 'garmin-connect-mcp-linux-x64' },
  { key: 'linux-arm64-binary', from: join(root, 'build/bin/linux-arm64/garmin-connect-mcp'), name: 'garmin-connect-mcp-linux-arm64' },
  { key: 'windows-x64-binary', from: join(root, 'build/bin/windows-x64/garmin-connect-mcp.exe'), name: 'garmin-connect-mcp-windows-x64.exe' },
  { key: 'windows-arm64-binary', from: join(root, 'build/bin/windows-arm64/garmin-connect-mcp.exe'), name: 'garmin-connect-mcp-windows-arm64.exe' },
];
const skip = new Set((option('skip') ?? '').split(',').filter(Boolean));

const assets = {};
const files = [];
for (const candidate of candidates) {
  if (skip.has(candidate.key) || !existsSync(candidate.from)) continue;
  const target = join(out, candidate.name);
  copyFileSync(candidate.from, target);
  const bytes = readFileSync(target);
  assets[candidate.key] = {
    name: candidate.name,
    url: `https://github.com/${repo}/releases/download/${tag}/${candidate.name}`,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    signature: sign(null, bytes, privateKey).toString('base64'),
  };
  files.push(target);
  if (candidate.alias) {
    copyFileSync(target, join(out, candidate.alias));
    files.push(join(out, candidate.alias));
  }
}
if (!assets['macos-app'] && !flag('allow-without-mac')) throw new Error(`Missing dist/Garmin-Connect-MCP-${version}-mac.dmg (run packaging/macos/build.sh)`);

const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
const section = changelog.split(/^## /m).find((part) => part.startsWith(`${version} `) || part.startsWith(`${version}\n`)) ?? '';
const notes = section.split('\n').slice(1).join('\n').trim();
const releasedAt = new Date().toISOString();

writeFileSync(join(out, 'latest.json'), `${JSON.stringify({ version, releasedAt, notes, assets }, null, 2)}\n`);
files.push(join(out, 'latest.json'));

const escape = (text) => text.replace(/[&<>"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]);
const html = notes.split('\n').filter((line) => line.trim()).map((line) => line.startsWith('- ')
  ? `<li>${escape(line.slice(2)).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')}</li>`
  : `<p>${escape(line)}</p>`).join('').replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>');
if (assets['macos-app']) {
  const mac = assets['macos-app'];
  const appcast = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Garmin Connect MCP</title>
    <link>https://github.com/${repo}</link>
    <description>Updates for Garmin Connect MCP</description>
    <language>en</language>
    <item>
      <title>Version ${version}</title>
      <pubDate>${new Date(releasedAt).toUTCString()}</pubDate>
      <sparkle:version>${buildNumber}</sparkle:version>
      <sparkle:shortVersionString>${version}</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>13.0</sparkle:minimumSystemVersion>
      <sparkle:criticalUpdate sparkle:version="${SILENT_UPDATES_SINCE_BUILD}"></sparkle:criticalUpdate>
      <sparkle:releaseNotesLink>https://github.com/${repo}/releases/tag/${tag}</sparkle:releaseNotesLink>
      <description><![CDATA[${html}]]></description>
      <enclosure url="${mac.url}" length="${mac.size}" type="application/octet-stream" sparkle:edSignature="${mac.signature}"/>
    </item>
  </channel>
</rss>
`;
  writeFileSync(join(out, 'appcast.xml'), appcast);
  files.push(join(out, 'appcast.xml'));
}

console.log(`Release ${tag}: ${Object.keys(assets).join(', ')}`);
if (flag('dry-run')) { console.log(`Dry run; files in ${out}`); process.exit(0); }

const notesFile = join(out, 'NOTES.md');
const downloadLabels = {
  'macos-app': 'Mac (Apple silicon and Intel)',
  'windows-x64-setup': 'Windows (most PCs)',
  'windows-arm64-setup': 'Windows on Arm',
  'linux-x64-deb': 'Ubuntu/Debian (x86-64)',
  'linux-arm64-deb': 'Ubuntu/Debian (Arm)',
  'linux-x64-rpm': 'Fedora/openSUSE (x86-64)',
  'linux-arm64-rpm': 'Fedora/openSUSE (Arm)',
};
const downloads = Object.entries(downloadLabels).filter(([key]) => assets[key]).map(([key, label]) => `[${label}](${assets[key].url})`).join(' · ');
writeFileSync(notesFile, `${notes}\n\n**Download:** ${downloads}. Installed apps update automatically.\n`);
const target = option('target') ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root }).toString().trim();
execFileSync('gh', ['release', 'create', tag, ...files, '--repo', repo, '--title', `Garmin Connect MCP ${version}`, '--notes-file', notesFile, '--target', target, ...(flag('draft') ? ['--draft'] : [])], { stdio: 'inherit' });
console.log(`Published https://github.com/${repo}/releases/tag/${tag}`);
