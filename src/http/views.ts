import { APP_NAME, VERSION } from '../version.js';

const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character);

export const styles = `
:root{color-scheme:light dark;--bg:#f5f7f6;--panel:#fff;--line:#e2e8e5;--text:#0f1a15;--muted:#5d6b64;--accent:#0f9f6e;--accent-strong:#0b7a55;--accent-text:#fff;--danger:#c2413b;--soft:#eef6f2}
@media (prefers-color-scheme:dark){:root{--bg:#0c1210;--panel:#141c18;--line:#25312b;--text:#e8f0ec;--muted:#93a39b;--accent:#34d399;--accent-strong:#6ee7b7;--accent-text:#052e1f;--danger:#ff8f87;--soft:#16241e}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI Variable","Segoe UI",system-ui,Ubuntu,Cantarell,sans-serif}
main{width:min(100% - 32px,560px);margin:0 auto;padding:56px 0}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;margin-bottom:28px}.logo{width:34px;height:34px;border-radius:9px;background:linear-gradient(135deg,#10b981,#0e7490);display:grid;place-items:center;color:#fff;font-size:18px}
.tag{margin-left:auto;font-size:12px;font-weight:500;color:var(--muted);border:1px solid var(--line);border-radius:99px;padding:3px 10px}
section{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:28px}
h1{font-size:26px;line-height:1.25;letter-spacing:-.02em;margin:0 0 10px}p{margin:6px 0 18px}.muted,small{color:var(--muted)}
label{display:block;font-size:14px;font-weight:600;margin:16px 0 6px}input,select{width:100%;background:var(--bg);border:1px solid var(--line);color:var(--text);border-radius:10px;padding:12px;font:inherit}
input:focus,select:focus{outline:2px solid var(--accent);outline-offset:1px}
button,.button{display:flex;align-items:center;justify-content:center;width:100%;border:0;border-radius:10px;background:var(--accent);color:var(--accent-text);font:600 16px inherit;padding:13px 18px;margin-top:20px;cursor:pointer;text-decoration:none}
button:hover{filter:brightness(1.05)}.secondary{background:transparent;color:var(--text);border:1px solid var(--line);margin-top:10px}
.notice{border-radius:10px;padding:12px 14px;background:var(--soft);margin:18px 0}.error{border-radius:10px;padding:12px 14px;color:var(--danger);border:1px solid color-mix(in srgb,var(--danger) 35%,transparent);margin:18px 0}
.row{display:flex;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid var(--line)}.row:last-child{border:0}.row span:first-child{color:var(--muted)}
.ok{color:var(--accent);font-weight:600}.warn{color:var(--danger);font-weight:600}
code{background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:2px 6px;word-break:break-all}.url{display:block;padding:12px;margin:10px 0;user-select:all}
footer{color:var(--muted);font-size:13px;text-align:center;margin-top:22px}`;

const layout = (title: string, body: string): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)} · ${APP_NAME}</title><link rel="stylesheet" href="/assets/style.css"></head><body><main><div class="brand"><span class="logo">♥</span>${APP_NAME}<span class="tag">Self-hosted · v${esc(VERSION)}</span></div><section>${body}</section><footer>Unofficial · not affiliated with Garmin</footer></main></body></html>`;

export function homePage(options: { mcpUrl: string; connected: boolean; accountName: string | null; permissions: string }): string {
  return layout('Server', `<h1>Your Garmin MCP server</h1><p class="muted">Add this server to any AI app that supports remote MCP connectors, such as Claude (Settings → Connectors → Add custom connector).</p>
<code class="url">${esc(options.mcpUrl)}</code>
<div class="row"><span>Garmin account</span><span class="${options.connected ? 'ok' : 'warn'}">${options.connected ? `Connected${options.accountName ? ` · ${esc(options.accountName)}` : ''}` : 'Not signed in'}</span></div>
<div class="row"><span>Permissions</span><span>${esc(options.permissions)}</span></div>
${options.connected ? '' : '<a class="button" href="/setup">Sign in to Garmin</a>'}
<p><small>When an AI app connects, you will be asked for this server's access code. Find it in the server log on first start, or run <code>garmin-connect-mcp access-code</code>.</small></p>`);
}

export function consentPage(options: { clientName: string; redirectHost: string; request: string; signature: string; error?: string }): string {
  return layout('Approve access', `<h1>Allow ${esc(options.clientName)} to use your Garmin data?</h1>
<p class="muted">It will return to <strong>${esc(options.redirectHost)}</strong>. Requested Garmin data is sent to that AI app and processed under its privacy terms.</p>
${options.error ? `<div class="error">${esc(options.error)}</div>` : ''}
<form method="post" action="/oauth/approve"><input type="hidden" name="request" value="${esc(options.request)}"><input type="hidden" name="signature" value="${esc(options.signature)}">
<label for="code">Access code</label><input id="code" name="access_code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX" required autofocus>
<button type="submit" name="decision" value="approve">Allow access</button><button class="secondary" type="submit" name="decision" value="deny" formnovalidate>Deny</button></form>`);
}

export function setupPage(options: { error?: string; email?: string; needsCode: boolean }): string {
  return layout('Sign in to Garmin', `<h1>Sign in to Garmin</h1><p class="muted">Your password is sent only to Garmin's sign-in service and is never saved. Only encrypted sign-in tokens are kept on this server.</p>
${options.error ? `<div class="error">${esc(options.error)}</div>` : ''}
<form method="post" action="/setup">${options.needsCode ? '<label for="code">Server access code</label><input id="code" name="access_code" autocomplete="off" spellcheck="false" required>' : ''}
<label for="email">Garmin email</label><input id="email" name="email" type="email" autocomplete="username" required value="${esc(options.email)}">
<label for="password">Garmin password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<label for="region">Account region</label><select id="region" name="region"><option value="global">International (garmin.com)</option><option value="china">China (garmin.cn)</option></select>
<button type="submit">Sign in</button></form>`);
}

export function mfaPage(options: { challenge: string; token: string; method: string; error?: string }): string {
  return layout('Verification code', `<h1>Enter your verification code</h1><p class="muted">Garmin sent a code (${esc(options.method)}). It expires after a few minutes.</p>
${options.error ? `<div class="error">${esc(options.error)}</div>` : ''}
<form method="post" action="/setup/mfa"><input type="hidden" name="challenge" value="${esc(options.challenge)}"><input type="hidden" name="token" value="${esc(options.token)}">
<label for="code">Code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required autofocus><button type="submit">Verify</button></form>`);
}

export function donePage(name: string | null): string {
  return layout('Connected', `<h1>You're connected${name ? `, ${esc(name)}` : ''}</h1><p class="muted">Garmin is ready. Add this server's MCP URL to your AI app and approve it with your access code.</p><a class="button" href="/">Back to server status</a>`);
}

export function errorPage(message: string): string {
  return layout('Something went wrong', `<h1>Something went wrong</h1><div class="error">${esc(message)}</div><a class="button" href="/">Back</a>`);
}
