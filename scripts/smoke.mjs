#!/usr/bin/env node
// Smoke-test an engine binary (or `node dist/src/bin.js`): version, app protocol and an MCP stdio handshake.
// Usage: node scripts/smoke.mjs [path-to-garmin-connect-mcp]
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [command, ...prefix] = process.argv[2] ? [process.argv[2]] : [process.execPath, 'dist/src/bin.js'];
const env = { ...process.env, GARMIN_MCP_HOME: mkdtempSync(join(tmpdir(), 'gcm-smoke-')), GARMIN_MCP_SECRET_STORE: 'file' };
const run = (...args) => execFileSync(command, [...prefix, ...args], { env }).toString().trim();
const fail = (message) => { console.error(`smoke: ${message}`); process.exit(1); };

const version = run('--version');
if (!/^\d+\.\d+\.\d+/.test(version)) fail(`unexpected version ${version}`);
const status = JSON.parse(run('app', 'status'));
if (!status.ok || status.result.account.connected !== false) fail('app status failed');

const child = spawn(command, [...prefix, 'serve'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
let buffer = '';
const timer = setTimeout(() => fail('no MCP response within 10 s'), 10_000);
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  for (const line of buffer.split('\n').slice(0, -1)) {
    const message = JSON.parse(line);
    if (message.id === 2) {
      clearTimeout(timer);
      const count = message.result.tools.length;
      if (count < 30) fail(`only ${count} tools`);
      console.log(`smoke: ok — version ${version}, ${count} tools`);
      child.kill();
      process.exit(0);
    }
  }
  buffer = buffer.split('\n').at(-1);
});
child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } })}\n`);
child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
