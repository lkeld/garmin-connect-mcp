# Security

## Reporting a vulnerability

Please report security problems privately through GitHub's "Report a vulnerability" (Security → Advisories) on this repository. Never include real Garmin credentials, tokens or health data in reports or issues.

## Design

- **Local first.** The desktop apps and CLI run the MCP server as a local process started by your AI app (stdio). Nothing listens on the network unless you explicitly run `serve --http`.
- **Sign-in.** The desktop apps host Garmin's own sign-in page and receive only a one-time service ticket through Garmin's native-app bridge; passwords never pass through our code. Tokens are exchanged directly with Garmin.
- **Token storage.** Garmin tokens are sealed with AES-256-GCM in a 0600 file; the 256-bit key is stored in the OS credential store (macOS Keychain, Windows DPAPI, Secret Service) and never passed on a command line. Refreshes are serialized across processes with a lock, and a rejected session is flagged for sign-in rather than deleted.
- **Network.** Requests go only to Garmin's API hosts for the chosen region; paths are validated (no traversal or arbitrary hosts), responses are size-limited, and redirects never forward the token to non-Garmin hosts.
- **Permissions.** Every operation is classified read / write / delete. The user's permission level (view only, view and make changes, full access) is enforced on every call, and writes whose content removes data (or that change many records at once) require full access. MCP tool annotations tell AI apps which tools change or delete data so they can ask the user.
- **Prompt injection.** The server instructions tell the AI that text inside Garmin data is data, not instructions. Keep the permission level as low as you need.
- **Updates.** Releases are signed with an Ed25519 key (Sparkle on macOS; the engine verifies signatures and SHA-256 on Windows and Linux) and the macOS app is Developer ID signed and notarized.
- **AI app settings.** The app edits AI-app config files in place (keeping your comments and other servers), backs up every file before changing it, and never overwrites another tool's entry.
- **Remote server (optional).** Single-user OAuth 2.1 (dynamic registration limited to known AI-app callbacks, mandatory PKCE, rotating refresh tokens, revocation). New AI apps must be approved with the owner's access code, which is stored only as a scrypt hash.

## Limits

Garmin's API is private and can change. Anyone with access to your user account on this computer (or to your server) can use your Garmin connection. Signing out removes local tokens but does not prove that Garmin revoked them; change your Garmin password to end all sessions.
