import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHttpApp } from '../src/http/server.js';
import { redirectAllowed } from '../src/http/oauth.js';
import { testRuntime } from './helpers/runtime.js';

let server: Server;
let base = '';
let accessCode = '';

beforeAll(async () => {
  const { runtime } = await testRuntime('remote');
  const { app, accessCodes } = createHttpApp(runtime, { publicUrl: 'http://localhost:0' });
  accessCode = await accessCodes.reset();
  server = await new Promise((resolve) => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

const json = async (response: Response) => JSON.parse(await response.text()) as Record<string, any>;
const form = (values: Record<string, string>) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values).toString(), redirect: 'manual' as const });
const hidden = (html: string, name: string) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1]?.replaceAll('&amp;', '&') ?? '';

describe('remote MCP server (single-user OAuth)', () => {
  it('only allows known AI-app callbacks to register', () => {
    expect(redirectAllowed('https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(redirectAllowed('http://127.0.0.1:33418/callback')).toBe(true);
    expect(redirectAllowed('https://evil.example/callback')).toBe(false);
    expect(redirectAllowed('http://user@localhost/cb')).toBe(false);
    expect(redirectAllowed('https://other.example/cb', ['https://other.example/cb'])).toBe(true);
  });

  it('runs the full OAuth flow with the access code, then serves MCP', async () => {
    const unauthenticated = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get('www-authenticate')).toMatch(/resource_metadata=/);

    const metadata = await json(await fetch(`${base}/.well-known/oauth-authorization-server`));
    expect(metadata.code_challenge_methods_supported).toContain('S256');

    const rejected = await fetch(`${base}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'], client_name: 'x' }) });
    expect(rejected.status).toBe(400);
    const registration = await json(await fetch(`${base}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude', token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) }));
    const clientId = registration.client_id as string;

    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const authorize = await fetch(`${base}/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', scope: 'garmin' })}`);
    expect(authorize.status).toBe(200);
    const page = await authorize.text();
    expect(page).toContain('Allow Claude to use your Garmin data?');
    const request = hidden(page, 'request');
    const signature = hidden(page, 'signature');

    const wrong = await fetch(`${base}/oauth/approve`, form({ request, signature, access_code: 'AAAA-BBBB-CCCC-DDDD', decision: 'approve' }));
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain('That access code is not correct');
    const tampered = await fetch(`${base}/oauth/approve`, form({ request: `${request}x`, signature, access_code: accessCode, decision: 'approve' }));
    expect(tampered.status).toBe(400);

    const approved = await fetch(`${base}/oauth/approve`, form({ request, signature, access_code: accessCode.toLowerCase(), decision: 'approve' }));
    expect(approved.status).toBe(302);
    const redirect = new URL(approved.headers.get('location') ?? '');
    expect(redirect.origin + redirect.pathname).toBe('https://claude.ai/api/mcp/auth_callback');
    expect(redirect.searchParams.get('state')).toBe('xyz');
    const code = redirect.searchParams.get('code') ?? '';

    const badVerifier = await fetch(`${base}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: 'wrong'.repeat(10), client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' }) });
    expect(badVerifier.status).toBe(400);
    const tokens = await json(await fetch(`${base}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' }) }));
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });

    const initialize = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${tokens.access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }),
    });
    expect(initialize.status).toBe(200);
    expect((await json(initialize)).result.serverInfo.name).toBe('garmin-connect-mcp');

    const refreshed = await json(await fetch(`${base}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId }) }));
    expect(refreshed.access_token).not.toBe(tokens.access_token);
    const reused = await fetch(`${base}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId }) });
    expect(reused.status).toBe(400);

    const revoke = await fetch(`${base}/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refreshed.access_token, client_id: clientId }) });
    expect(revoke.status).toBe(200);
    const afterRevoke = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${refreshed.access_token}` }, body: '{}' });
    expect(afterRevoke.status).toBe(401);
  });

  it('serves the status page and health check without exposing secrets', async () => {
    const home = await (await fetch(`${base}/`)).text();
    expect(home).toContain('/mcp');
    expect(home).not.toContain(accessCode);
    expect(await json(await fetch(`${base}/health`))).toMatchObject({ status: 'ok', garminConnected: false });
  });
});
