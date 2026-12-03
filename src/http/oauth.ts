import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Response } from 'express';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import { InvalidClientMetadataError, InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { hashToken, hashesEqual, randomToken } from '../crypto.js';
import { readJsonFile, writeJsonFile } from '../platform/files.js';
import type { AppPaths } from '../platform/paths.js';
import { consentPage } from './views.js';

export const SCOPE = 'garmin';
const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 90 * 24 * 60 * 60;
const CODE_TTL_MS = 5 * 60_000;
const MAX_CLIENTS = 200;

type TokenRecord = { clientId: string; scopes: string[]; expiresAt: number; resource?: string };
type StoreFile = {
  version: 1;
  secret: string;
  clients: Record<string, OAuthClientInformationFull & { lastUsedAt?: number }>;
  accessTokens: Record<string, TokenRecord>;
  refreshTokens: Record<string, TokenRecord>;
};
type PendingCode = { clientId: string; codeChallenge: string; redirectUri: string; scopes: string[]; resource?: string; expiresAt: number };

/** Redirect URIs accepted during dynamic client registration. */
export function redirectAllowed(value: string, extra: readonly string[] = []): boolean {
  if (['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback', 'https://chatgpt.com/connector_platform_oauth_redirect'].includes(value) || extra.includes(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateAccessCode(): string {
  const bytes = randomBytes(16);
  const characters = [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]).join('');
  return characters.match(/.{4}/g)!.join('-');
}

function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

type AccessCodeFile = { salt: string; hash: string; createdAt: string };

/** The owner's access code approves new AI clients; only a scrypt hash is stored. */
export class AccessCodes {
  constructor(private readonly paths: AppPaths, private readonly env: NodeJS.ProcessEnv = process.env) {}

  private hash(code: string, salt: string): string {
    return scryptSync(normalizeCode(code), Buffer.from(salt, 'base64url'), 32, { N: 16384, r: 8, p: 1 }).toString('base64url');
  }

  fromEnvironment(): boolean {
    return Boolean(this.env.GARMIN_MCP_ACCESS_CODE?.trim());
  }

  /** Ensure a code exists; returns the plaintext only when it was just created. */
  async ensure(): Promise<string | null> {
    if (this.fromEnvironment()) return null;
    if (await readJsonFile<AccessCodeFile>(this.paths.accessCodeFile)) return null;
    return this.reset();
  }

  async reset(): Promise<string> {
    const code = generateAccessCode();
    const salt = randomBytes(16).toString('base64url');
    await writeJsonFile(this.paths.accessCodeFile, { salt, hash: this.hash(code, salt), createdAt: new Date().toISOString() } satisfies AccessCodeFile);
    return code;
  }

  async verify(candidate: string): Promise<boolean> {
    if (!candidate || candidate.length > 100) return false;
    const fromEnv = this.env.GARMIN_MCP_ACCESS_CODE?.trim();
    if (fromEnv) {
      const a = Buffer.from(normalizeCode(fromEnv));
      const b = Buffer.from(normalizeCode(candidate));
      return a.length === b.length && timingSafeEqual(a, b);
    }
    const stored = await readJsonFile<AccessCodeFile>(this.paths.accessCodeFile);
    if (!stored) return false;
    return hashesEqual(stored.hash, this.hash(candidate, stored.salt));
  }
}

/** Single-user OAuth 2.1 authorization server for remote MCP clients (Claude, ChatGPT, ...). */
export class OwnerOAuthProvider implements OAuthServerProvider {
  private cache: StoreFile | null = null;
  private readonly codes = new Map<string, PendingCode>();
  private failedApprovals: number[] = [];

  constructor(
    private readonly paths: AppPaths,
    private readonly accessCodes: AccessCodes,
    private readonly options: { mcpUrl: string; extraRedirectUris: string[] },
  ) {}

  private async store(): Promise<StoreFile> {
    if (this.cache) return this.cache;
    const loaded = await readJsonFile<StoreFile>(this.paths.oauthFile);
    this.cache = loaded?.version === 1 ? loaded : { version: 1, secret: randomToken(32), clients: {}, accessTokens: {}, refreshTokens: {} };
    if (!loaded) await this.save();
    return this.cache;
  }

  private async save(): Promise<void> {
    const store = this.cache;
    if (!store) return;
    const now = Math.floor(Date.now() / 1000);
    for (const table of [store.accessTokens, store.refreshTokens]) {
      for (const [key, record] of Object.entries(table)) if (record.expiresAt < now) delete table[key];
    }
    await writeJsonFile(this.paths.oauthFile, store);
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: async (clientId: string) => (await this.store()).clients[clientId],
      registerClient: async (metadata: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>) => {
        const uris = metadata.redirect_uris.map(String);
        if (!uris.length || uris.some((uri) => !redirectAllowed(uri, this.options.extraRedirectUris))) {
          throw new InvalidClientMetadataError('Redirect URI is not allowed for this server. Add it to GARMIN_MCP_REDIRECT_URIS to permit another MCP client.');
        }
        const store = await this.store();
        const client: OAuthClientInformationFull = {
          ...metadata,
          client_id: randomUUID(),
          client_id_issued_at: Math.floor(Date.now() / 1000),
          token_endpoint_auth_method: metadata.token_endpoint_auth_method ?? 'none',
        };
        store.clients[client.client_id] = client;
        const ids = Object.keys(store.clients);
        if (ids.length > MAX_CLIENTS) {
          for (const id of ids.sort((a, b) => (store.clients[a]?.client_id_issued_at ?? 0) - (store.clients[b]?.client_id_issued_at ?? 0)).slice(0, ids.length - MAX_CLIENTS)) delete store.clients[id];
        }
        await this.save();
        return client;
      },
    };
  }

  /** Signed, self-contained copy of the authorization request embedded in the consent form. */
  private async sign(payload: string): Promise<string> {
    return createHmac('sha256', (await this.store()).secret).update(payload).digest('base64url');
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const request = Buffer.from(JSON.stringify({
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state ?? null,
      scopes: params.scopes?.length ? params.scopes : [SCOPE],
      resource: params.resource?.href ?? null,
      issuedAt: Date.now(),
    })).toString('base64url');
    res.status(200).type('html').send(consentPage({
      clientName: client.client_name ?? 'An MCP client',
      redirectHost: (() => { try { return new URL(params.redirectUri).host; } catch { return 'unknown'; } })(),
      request,
      signature: await this.sign(request),
    }));
  }

  /** Handle the consent form; returns the redirect URL for the client. */
  async approve(form: Record<string, unknown>): Promise<{ redirect: string } | { error: string; request?: string; signature?: string; clientName?: string; redirectHost?: string }> {
    const request = typeof form.request === 'string' ? form.request : '';
    const signature = typeof form.signature === 'string' ? form.signature : '';
    if (!request || !signature || !hashesEqual(signature, await this.sign(request))) return { error: 'This approval form is invalid or expired. Start connecting again from your AI app.' };
    const parsed = JSON.parse(Buffer.from(request, 'base64url').toString('utf8')) as { clientId: string; redirectUri: string; codeChallenge: string; state: string | null; scopes: string[]; resource: string | null; issuedAt: number };
    if (Date.now() - parsed.issuedAt > 15 * 60_000) return { error: 'This approval page expired. Start connecting again from your AI app.' };
    const client = (await this.store()).clients[parsed.clientId];
    if (!client) return { error: 'Unknown client. Start connecting again from your AI app.' };
    const redirect = new URL(parsed.redirectUri);
    if (form.decision === 'deny') {
      redirect.searchParams.set('error', 'access_denied');
      if (parsed.state) redirect.searchParams.set('state', parsed.state);
      return { redirect: redirect.href };
    }
    const now = Date.now();
    this.failedApprovals = this.failedApprovals.filter((time) => now - time < 60 * 60_000);
    if (this.failedApprovals.length >= 20) return { error: 'Too many wrong access codes. Wait an hour, or reset the code with `garmin-connect-mcp access-code --reset`.' };
    if (!(await this.accessCodes.verify(typeof form.access_code === 'string' ? form.access_code : ''))) {
      this.failedApprovals.push(now);
      return { error: 'That access code is not correct.', request, signature, clientName: client.client_name ?? 'An MCP client', redirectHost: redirect.host };
    }
    const code = randomToken(32);
    this.codes.set(code, { clientId: parsed.clientId, codeChallenge: parsed.codeChallenge, redirectUri: parsed.redirectUri, scopes: parsed.scopes, ...(parsed.resource ? { resource: parsed.resource } : {}), expiresAt: now + CODE_TTL_MS });
    redirect.searchParams.set('code', code);
    if (parsed.state) redirect.searchParams.set('state', parsed.state);
    return { redirect: redirect.href };
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const pending = this.codes.get(authorizationCode);
    if (!pending || pending.clientId !== client.client_id || pending.expiresAt < Date.now()) throw new InvalidGrantError('Invalid or expired authorization code');
    return pending.codeChallenge;
  }

  private async issue(clientId: string, scopes: string[], resource?: string): Promise<OAuthTokens> {
    const store = await this.store();
    const accessToken = randomToken(32);
    const refreshToken = randomToken(32);
    const now = Math.floor(Date.now() / 1000);
    store.accessTokens[hashToken(accessToken)] = { clientId, scopes, expiresAt: now + ACCESS_TTL_S, ...(resource ? { resource } : {}) };
    store.refreshTokens[hashToken(refreshToken)] = { clientId, scopes, expiresAt: now + REFRESH_TTL_S, ...(resource ? { resource } : {}) };
    const client = store.clients[clientId];
    if (client) client.lastUsedAt = now;
    await this.save();
    return { access_token: accessToken, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refreshToken, scope: scopes.join(' ') };
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string, _codeVerifier?: string, redirectUri?: string, resource?: URL): Promise<OAuthTokens> {
    const pending = this.codes.get(authorizationCode);
    this.codes.delete(authorizationCode);
    if (!pending || pending.clientId !== client.client_id || pending.expiresAt < Date.now()) throw new InvalidGrantError('Invalid or expired authorization code');
    if (redirectUri && redirectUri !== pending.redirectUri) throw new InvalidGrantError('redirect_uri does not match the authorization request');
    if (resource && pending.resource && resource.href !== pending.resource) throw new InvalidGrantError('resource does not match the authorization request');
    return this.issue(client.client_id, pending.scopes, pending.resource ?? this.options.mcpUrl);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[]): Promise<OAuthTokens> {
    const store = await this.store();
    const key = hashToken(refreshToken);
    const record = store.refreshTokens[key];
    if (!record || record.clientId !== client.client_id || record.expiresAt < Math.floor(Date.now() / 1000)) throw new InvalidGrantError('Invalid or expired refresh token');
    delete store.refreshTokens[key];
    const granted = scopes?.length ? scopes.filter((scope) => record.scopes.includes(scope)) : record.scopes;
    return this.issue(client.client_id, granted.length ? granted : record.scopes, record.resource);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const record = (await this.store()).accessTokens[hashToken(token)];
    if (!record || record.expiresAt < Math.floor(Date.now() / 1000)) throw new InvalidTokenError('Invalid or expired access token');
    return { token, clientId: record.clientId, scopes: record.scopes, expiresAt: record.expiresAt, resource: new URL(record.resource ?? this.options.mcpUrl) };
  }

  async revokeToken(_client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const store = await this.store();
    const key = hashToken(request.token);
    delete store.accessTokens[key];
    delete store.refreshTokens[key];
    await this.save();
  }

  /** Sign out every connected AI client (used after resetting the access code). */
  async revokeAll(): Promise<void> {
    const store = await this.store();
    store.accessTokens = {};
    store.refreshTokens = {};
    await this.save();
  }
}
