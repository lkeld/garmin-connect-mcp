# Command line and self-hosting

## Command line on your computer

```sh
npm install -g garmin-connect-mcp      # Node.js 22.18+; or download a standalone binary from Releases
garmin-connect-mcp login               # Garmin email, password, verification code
garmin-connect-mcp connect all         # add Garmin to every detected AI app
garmin-connect-mcp status
```

Scripts can sign in without a terminal prompt: `echo "$PASSWORD" | garmin-connect-mcp login --email you@example.com --password-stdin`. If Garmin asks for a code, the command prints a `challenge`; finish with `garmin-connect-mcp login --challenge <challenge> --code 123456`.

Useful settings: `garmin-connect-mcp config set permissions read|write|full`, `region global|china`, `downloadsDir <folder>`, `maxResponseChars <n>`.

Environment variables (optional): `GARMIN_MCP_HOME` (data folder), `GARMIN_MCP_PERMISSIONS`, `GARMIN_MCP_REGION`, `GARMIN_MCP_SECRET_STORE` (`keychain`, `secret-service`, `dpapi`, `file`), `GARMIN_MCP_MAX_RESPONSE_CHARS`, `GARMIN_MCP_DOWNLOADS`.

## Remote server (claude.ai on the web and phone)

AI apps on the web connect to MCP servers over HTTPS, so they need a server reachable from the internet. Run it on a machine you control:

```sh
docker compose up -d                   # see compose.yaml; data persists in the garmin-data volume
docker compose logs garmin             # shows the one-time access code on first start
docker compose exec garmin garmin-connect-mcp login   # or open https://your-host/setup
```

Put it behind HTTPS (a reverse proxy, Cloudflare Tunnel, Tailscale Funnel…) and set `PUBLIC_URL` to the public origin, e.g. `https://garmin.example.com`. In Claude choose **Settings → Connectors → Add custom connector** and enter `https://garmin.example.com/mcp`. Claude opens an approval page; enter your access code to allow it.

- `garmin-connect-mcp access-code --reset` creates a new code and signs out every connected AI app.
- `GARMIN_MCP_ACCESS_CODE` sets the code yourself instead.
- `GARMIN_MCP_REDIRECT_URIS` allows extra OAuth callback URLs (comma-separated) for other web MCP clients.
- Without Docker: `garmin-connect-mcp serve --http --host 0.0.0.0 --port 8765 --public-url https://garmin.example.com`.

Only your own Garmin account is supported per server. Anyone who can reach the server still needs your access code, but keep it private and the server patched.
