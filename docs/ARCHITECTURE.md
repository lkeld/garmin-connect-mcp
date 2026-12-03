# Architecture

```
AI app (Claude, ChatGPT, Cursor…) ──stdio MCP──▶ garmin-connect-mcp serve ──HTTPS──▶ Garmin Connect API
                                                        │
Desktop app (SwiftUI / WPF / GTK) ──JSON CLI──▶ garmin-connect-mcp app <action>
```

One engine, many shells. The **engine** (`src/`, TypeScript) does everything: Garmin sign-in and token refresh, the operation catalog and runtime, the MCP server, AI-app configuration and updates. It ships as a standalone executable compiled with Bun (no Node.js needed) and as an npm package. The **desktop apps** (`apps/macos`, `apps/windows`, `apps/linux`) are thin native shells that host Garmin's sign-in page and call the engine through a one-shot JSON protocol (`docs/DESKTOP_APPS.md`).

## Engine modules

| Path | Responsibility |
|---|---|
| `src/bin.ts`, `src/cli.ts` | Command line: `serve`, `login`, `connect`, `status`, `config`, `doctor`, `update`, `app <action>` |
| `src/runtime.ts` | Wires settings, vault, Garmin client, account service and operation runner |
| `src/platform/` | Per-OS data paths, atomic files, cross-process locks, OS credential stores (Keychain, DPAPI, Secret Service, file) |
| `src/settings.ts` | `settings.json` (permissions, region, limits) with environment overrides |
| `src/garmin/sso.ts` | Garmin SSO: native-window ticket, email/password + MFA, DI OAuth2 ticket exchange and refresh |
| `src/garmin/vault.ts` | AES-256-GCM account file; key in the OS credential store |
| `src/garmin/client.ts` | Authenticated requests, refresh under a cross-process lock, retry after 401, timezone-aware "today" |
| `src/garmin/catalog*.ts` | 772 operation definitions with read / write / delete classification |
| `src/garmin/operations.ts` | Runtime: parameter routing and validation, permissions, uploads/downloads, headers |
| `src/garmin/composites.ts` | 61 multi-request and body-shaping operations (ported faithfully from python-garminconnect) |
| `src/garmin/workouts.ts`, `exercises.ts` | Workout compiler (friendly spec ⇄ Garmin JSON) and Garmin's public exercise catalogs |
| `src/mcp/` | MCP server: 31 tools, resources, prompts, output compaction |
| `src/clients/` | Detects AI apps and edits their MCP settings (JSON/JSONC, TOML, YAML, CLIs, locks, backups) |
| `src/update/` | Signed release manifest, download verification (SHA-256 + Ed25519), self-update |
| `src/http/` | Optional remote server: Streamable HTTP + single-user OAuth 2.1 with an access code |
| `src/app/protocol.ts` | JSON protocol for the desktop apps |

## Data

Per-user data directory (`~/Library/Application Support/Garmin Connect MCP`, `%APPDATA%\Garmin Connect MCP`, `~/.config/garmin-connect-mcp`, or `GARMIN_MCP_HOME`): `settings.json`, `garmin-account.enc` (encrypted tokens), `profile.json`, `auth-state.json`, caches, logs, backups of edited AI-app configs. Several AI apps may run their own server process at once; token refreshes are serialized with a lock file and every process re-reads the vault.

## Sign-in

Garmin has no public OAuth for these endpoints. The desktop apps load Garmin's mobile sign-in page, which runs in "thick client" mode and posts `USER_AUTHENTICATED` with a service ticket to `GMNEventHandler` — the same bridge Garmin's own apps use — so CAPTCHA, every two-step method and password reset are handled by Garmin. The engine exchanges the ticket at `diauth.garmin.com` for DI OAuth2 tokens. The CLI and remote server can also sign in with email and password through the same SSO JSON API.

## Updates

GitHub Releases publish `appcast.xml` (Sparkle, macOS) and `latest.json` (engine manifest with per-platform assets, SHA-256 and Ed25519 signatures) at stable `releases/latest/download/…` URLs. The macOS app uses Sparkle; Windows and Linux apps ask the engine to check, download and verify, then run the installer or package manager. See `docs/RELEASING.md`.
