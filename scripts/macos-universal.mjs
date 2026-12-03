#!/usr/bin/env node
// Merge single-architecture Mach-O executables into a universal (fat) binary.
// Equivalent to `lipo -create`, which is killed on some systems for large Bun executables.
// Usage: node scripts/macos-universal.mjs out in-arm64 in-x86_64
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';

const [output, ...inputs] = process.argv.slice(2);
if (!output || inputs.length < 2) { console.error('usage: macos-universal.mjs <out> <in...>'); process.exit(64); }
const ALIGN = 14; // 16 KiB, valid for arm64 and x86_64 slices
const slices = inputs.map((path) => {
  const bytes = readFileSync(path);
  if (bytes.readUInt32LE(0) !== 0xfeedfacf) throw new Error(`${path} is not a 64-bit Mach-O file`);
  return { bytes, cputype: bytes.readUInt32LE(4), cpusubtype: bytes.readUInt32LE(8) & 0x00ffffff };
});
const headerSize = 8 + slices.length * 20;
let offset = headerSize;
const header = Buffer.alloc(headerSize);
header.writeUInt32BE(0xcafebabe, 0);
header.writeUInt32BE(slices.length, 4);
const parts = [header];
slices.forEach((slice, index) => {
  const aligned = Math.ceil(offset / 2 ** ALIGN) * 2 ** ALIGN;
  if (aligned > offset) parts.push(Buffer.alloc(aligned - offset));
  const entry = 8 + index * 20;
  header.writeUInt32BE(slice.cputype, entry);
  header.writeUInt32BE(slice.cpusubtype, entry + 4);
  header.writeUInt32BE(aligned, entry + 8);
  header.writeUInt32BE(slice.bytes.length, entry + 12);
  header.writeUInt32BE(ALIGN, entry + 16);
  parts.push(slice.bytes);
  offset = aligned + slice.bytes.length;
});
writeFileSync(output, Buffer.concat(parts));
chmodSync(output, 0o755);
