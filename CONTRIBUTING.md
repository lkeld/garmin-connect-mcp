# Contributing

```sh
npm ci
npm run check          # typecheck + tests + build
npm run dev -- status  # run the CLI from source
node scripts/fake-garmin.mjs --port 4567   # local fake Garmin for manual testing
```

Tests never contact Garmin: `scripts/fake-garmin.mjs` simulates sign-in (including two-step codes), tokens and the API. Use `GARMIN_MCP_HOME=<temp dir> GARMIN_MCP_SECRET_STORE=file GARMIN_MCP_TEST_MODE=1 GARMIN_MCP_TEST_ORIGIN=http://127.0.0.1:4567` to point the engine (and the desktop apps) at it.

## Adding or fixing a Garmin operation

1. Add or edit the definition in `src/garmin/catalog.ts` / `catalog-extended.ts`: id, method, path, parameters, body description, `write`/`destructive` flags and the source. Operations that permanently delete data belong in `DATA_DELETING_OPERATIONS`.
2. If the request needs several calls or a computed body, add a composite in `src/garmin/composites.ts` with friendly `arguments` docs and a test.
3. Run `npx tsx scripts/generate-coverage.ts` and `npm run check`.

## Ground rules

- Never commit real Garmin credentials, tokens, profile IDs, GPS tracks or health data; keep fixtures synthetic.
- Never log passwords, tokens, request bodies or Garmin responses.
- Desktop apps stay thin: put logic in the engine and expose it through `src/app/protocol.ts`.
- Report security issues privately (see SECURITY.md).
