import { createHmac } from 'node:crypto';
import express, { type Express, type Request, type Response } from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { GarminAuthError } from '../garmin/sso.js';
import { regionSchema } from '../garmin/types.js';
import { log } from '../log.js';
import { createGarminMcpServer } from '../mcp/server.js';
import type { Runtime } from '../runtime.js';
import { randomToken, hashesEqual } from '../crypto.js';
import { AccessCodes, OwnerOAuthProvider, SCOPE } from './oauth.js';
import { donePage, errorPage, homePage, mfaPage, setupPage, styles } from './views.js';

export type HttpOptions = { port: number; host: string; publicUrl?: string };

const PERMISSION_LABELS: Record<string, string> = { read: 'Read only', write: 'Read & write', full: 'Full access' };

export function createHttpApp(runtime: Runtime, options: { publicUrl: string; extraRedirectUris?: string[] }): { app: Express; provider: OwnerOAuthProvider; accessCodes: AccessCodes } {
  const publicUrl = options.publicUrl.replace(/\/$/, '');
  const mcpUrl = `${publicUrl}/mcp`;
  const accessCodes = new AccessCodes(runtime.paths);
  const provider = new OwnerOAuthProvider(runtime.paths, accessCodes, { mcpUrl, extraRedirectUris: options.extraRedirectUris ?? [] });
  const setupSecret = randomToken(32);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], styleSrc: ["'self'"], scriptSrc: ["'none'"], imgSrc: ["'self'", 'data:'], formAction: ["'self'", 'https:', 'http://localhost:*', 'http://127.0.0.1:*'], frameAncestors: ["'none'"], baseUri: ["'none'"], objectSrc: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  }));
  app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  app.get('/assets/style.css', (_req, res) => { res.type('text/css').set('Cache-Control', 'public, max-age=3600').send(styles); });
  app.get('/health', async (_req, res) => {
    const status = await runtime.account.status();
    res.json({ status: 'ok', garminConnected: status.connected && !status.needsReauth });
  });
  app.get('/', async (_req, res) => {
    const [status, settings] = await Promise.all([runtime.account.status(), runtime.settings.load()]);
    res.type('html').send(homePage({ mcpUrl, connected: status.connected && !status.needsReauth, accountName: status.account?.fullName ?? status.account?.displayName ?? null, permissions: PERMISSION_LABELS[settings.permissions] ?? settings.permissions }));
  });

  app.use(mcpAuthRouter({
    provider,
    issuerUrl: new URL(publicUrl),
    resourceServerUrl: new URL(mcpUrl),
    scopesSupported: [SCOPE],
    resourceName: 'Garmin Connect MCP',
    serviceDocumentationUrl: new URL('https://github.com/lkeld/garmin-connect-mcp#readme'),
  }));

  const form = express.urlencoded({ extended: false, limit: '16kb', parameterLimit: 20 });
  const approveLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });
  app.post('/oauth/approve', approveLimiter, form, async (req: Request, res: Response) => {
    const result = await provider.approve(req.body as Record<string, unknown>);
    if ('redirect' in result) { res.redirect(302, result.redirect); return; }
    if (result.request && result.signature) {
      const { consentPage } = await import('./views.js');
      res.status(401).type('html').send(consentPage({ clientName: result.clientName ?? 'An MCP client', redirectHost: result.redirectHost ?? '', request: result.request, signature: result.signature, error: result.error }));
      return;
    }
    res.status(400).type('html').send(errorPage(result.error));
  });

  // Garmin sign-in for servers without a desktop (protected by the access code).
  const setupLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false });
  const mfaToken = (challenge: string, expires: number) => `${expires}.${createHmac('sha256', setupSecret).update(`${challenge}.${expires}`).digest('base64url')}`;
  app.get('/setup', (_req, res) => { res.type('html').send(setupPage({ needsCode: true })); });
  app.post('/setup', setupLimiter, form, async (req: Request, res: Response) => {
    const body = req.body as Record<string, string | undefined>;
    if (!(await accessCodes.verify(body.access_code ?? ''))) { res.status(401).type('html').send(setupPage({ needsCode: true, error: 'That access code is not correct.', ...(body.email ? { email: body.email } : {}) })); return; }
    try {
      const region = regionSchema.parse(body.region ?? 'global');
      const result = await runtime.account.loginWithPassword(body.email ?? '', body.password ?? '', region);
      if (result.status === 'mfa') {
        const expires = Date.now() + 10 * 60_000;
        res.type('html').send(mfaPage({ challenge: result.challenge, token: mfaToken(result.challenge, expires), method: result.method }));
        return;
      }
      res.type('html').send(donePage(result.account.fullName ?? result.account.displayName));
    } catch (error) {
      res.status(400).type('html').send(setupPage({ needsCode: true, error: error instanceof GarminAuthError ? error.message : 'Sign-in failed. Try again.', ...(body.email ? { email: body.email } : {}) }));
    }
  });
  app.post('/setup/mfa', setupLimiter, form, async (req: Request, res: Response) => {
    const body = req.body as Record<string, string | undefined>;
    const [expires, signature] = (body.token ?? '').split('.');
    const challenge = body.challenge ?? '';
    if (!expires || !signature || Number(expires) < Date.now() || !hashesEqual(mfaToken(challenge, Number(expires)), `${expires}.${signature}`)) {
      res.status(400).type('html').send(errorPage('This verification page expired. Start the sign-in again.'));
      return;
    }
    try {
      const account = await runtime.account.submitMfa(challenge, body.code ?? '');
      res.type('html').send(donePage(account.fullName ?? account.displayName));
    } catch (error) {
      const message = error instanceof GarminAuthError ? error.message : 'Verification failed.';
      if (error instanceof GarminAuthError && error.code === 'invalid_mfa') res.status(401).type('html').send(mfaPage({ challenge, token: body.token ?? '', method: 'code', error: message }));
      else res.status(400).type('html').send(errorPage(message));
    }
  });

  const bearer = requireBearerAuth({ verifier: provider, requiredScopes: [], resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(new URL(mcpUrl)) });
  const mcpLimiter = rateLimit({ windowMs: 60_000, limit: 240, standardHeaders: 'draft-8', legacyHeaders: false });
  app.post('/mcp', mcpLimiter, bearer, express.json({ limit: '40mb' }), async (req: Request, res: Response) => {
    const settings = await runtime.settings.load();
    const server = createGarminMcpServer(runtime, { rawApi: settings.rawApi });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      log('error', 'mcp_http_request_failed', { message: error instanceof Error ? error.message : 'unknown' });
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'MCP request failed' }, id: null });
    }
  });
  app.all('/mcp', bearer, (_req, res) => {
    res.set('Allow', 'POST').status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'This server accepts MCP requests over POST' }, id: null });
  });
  app.use((_req, res) => { res.status(404).json({ error: 'not_found' }); });
  return { app, provider, accessCodes };
}

export async function startHttpServer(runtime: Runtime, options: HttpOptions): Promise<void> {
  const publicUrl = (options.publicUrl ?? `http://localhost:${options.port}`).replace(/\/$/, '');
  const extra = (process.env.GARMIN_MCP_REDIRECT_URIS ?? '').split(',').map((value) => value.trim()).filter(Boolean);
  const { app, accessCodes } = createHttpApp(runtime, { publicUrl, extraRedirectUris: extra });
  const created = await accessCodes.ensure();
  const server = app.listen(options.port, options.host, () => {
    log('info', 'http_server_started', { port: options.port, host: options.host, publicUrl });
    process.stdout.write(`Garmin Connect MCP is listening on http://${options.host}:${options.port}\nMCP URL: ${publicUrl}/mcp\n`);
    if (created) process.stdout.write(`\nAccess code (shown once — you will need it to approve AI apps): ${created}\nShow or reset it later with: garmin-connect-mcp access-code [--reset]\n\n`);
    if (accessCodes.fromEnvironment()) process.stdout.write('Using the access code from GARMIN_MCP_ACCESS_CODE.\n');
  });
  const shutdown = (): void => { server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 10_000).unref(); };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

export async function showAccessCode(runtime: Runtime, reset: boolean): Promise<string> {
  const codes = new AccessCodes(runtime.paths);
  if (codes.fromEnvironment()) return 'The access code is set by the GARMIN_MCP_ACCESS_CODE environment variable.';
  if (reset) {
    const code = await codes.reset();
    const provider = new OwnerOAuthProvider(runtime.paths, codes, { mcpUrl: '', extraRedirectUris: [] });
    await provider.revokeAll();
    return `New access code: ${code}\nAll previously connected AI apps were signed out and must be approved again.`;
  }
  const created = await codes.ensure();
  return created
    ? `Access code: ${created}\nKeep it private; you need it to approve AI apps.`
    : 'An access code already exists. For security it is stored only as a hash; run `garmin-connect-mcp access-code --reset` to create a new one.';
}
