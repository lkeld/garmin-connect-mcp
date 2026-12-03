#!/usr/bin/env node
// Regenerate platform icons from assets/icons/*.svg (needs rsvg-convert, iconutil on macOS, and ImageMagick).
// Renditions of 24 px and below use the simplified *-small.svg art (no spark) so the heart stays crisp.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../assets/icons/', import.meta.url));
const source = (svg, size) => {
  const small = svg.replace(/\.svg$/, '-small.svg');
  return size <= 24 && existsSync(join(dir, small)) ? small : svg;
};
const render = (svg, size, out) =>
  execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), join(dir, source(svg, size)), '-o', out]);

// macOS .icns
const iconset = join(dir, 'AppIcon.iconset');
rmSync(iconset, { recursive: true, force: true });
mkdirSync(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  render('icon-macos.svg', size, join(iconset, `icon_${size}x${size}.png`));
  render('icon-macos.svg', size * 2, join(iconset, `icon_${size}x${size}@2x.png`));
}
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(dir, 'AppIcon.icns')]);
rmSync(iconset, { recursive: true, force: true });

// Windows .ico and Linux PNGs
const pngs = [];
for (const size of [16, 24, 32, 48, 64, 128, 256]) {
  const out = join(dir, `icon-${size}.png`);
  render('icon.svg', size, out);
  pngs.push(out);
}
execFileSync('magick', [...pngs, join(dir, 'app.ico')]);
for (const out of pngs) if (!/-(48|128|256)\.png$/.test(out)) rmSync(out);
render('icon.svg', 512, join(dir, 'icon-512.png'));
render('icon.svg', 1024, join(dir, 'icon-1024.png'));
console.log('Icons written to assets/icons');
