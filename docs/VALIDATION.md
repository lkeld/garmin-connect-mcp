# Validation

## 2026-12-03 — version 1.0.0

Automated (`npm run check`, no network, against `scripts/fake-garmin.mjs`):

- TypeScript strict typecheck: passed. 168 tests in 13 files: passed.
- Sign-in: native-window ticket, email/password, two-step code with sealed pending state, rejected credentials/CAPTCHA/blocks, DI client fallback, refresh and revoked-session handling.
- Storage: encrypted vault, corrupted-vault recovery, three concurrent processes refreshing once under the lock.
- Runtime: parameter routing, permissions (including writes that remove data), uploads, downloads, headers; 61 composite operations with byte-exact FIT encoding.
- Workout compiler: run/bike/swim/strength/HIIT/multisport encoding, validation errors and readable round trip.
- MCP end to end (real MCP client): annotations, schema sizes (< 5 KB each), compact output, create → verify → schedule → send workout, logging, downloads.
- AI-app setup: JSON/JSONC/TOML/YAML edits that keep comments and other servers, Cline's lock, Claude Desktop's Windows paths, broken files left untouched.
- Remote server: full OAuth 2.1 flow with access code, PKCE, refresh rotation and revocation.
- Updates: manifest parsing, version ordering, checksum and Ed25519 verification, tamper rejection, self-update.

macOS app:

- Universal (arm64 + x86_64) app with universal engine, Developer ID signed with hardened runtime; Sparkle 2.10 embedded.
- Unattended end-to-end sign-in: the app opened Garmin's (fake) sign-in page in WKWebView, received `USER_AUTHENTICATED` through the `GMNEventHandler` bridge, exchanged the ticket and connected the account in about 3 seconds.
- Every screen rendered in light and dark mode with `--screenshot` and reviewed.

Live Garmin checks (no account used): the SSO page loads and the login and token endpoints answer requests from the engine's HTTP client with Garmin's normal JSON responses (not blocked), and Garmin's sign-in page runs in thick-client mode for the app's client ID.

Not yet verified with a real Garmin account: the full live sign-in and every individual API operation (the catalog's `verified` column records the evidence for each).
