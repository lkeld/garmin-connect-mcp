# Releasing

Every release publishes signed installers plus two update feeds on GitHub Releases. Installed apps check `https://github.com/lkeld/garmin-connect-mcp/releases/latest/download/appcast.xml` (macOS, Sparkle) and `…/latest.json` (engine; Windows and Linux apps), so publishing a release is all it takes to update everyone.

1. Bump `version` in `package.json` and add notes to `CHANGELOG.md`.
2. `npm run check`.
3. `NOTARY_PROFILE=<notarytool profile> packaging/macos/build.sh` — universal, Developer ID signed, notarized and stapled DMG.
4. Build Windows and Linux packages (`packaging/windows/build.sh`, `packaging/linux/build.sh`) or let CI build them.
5. `node scripts/release/publish.mjs` — signs every artifact with the Ed25519 release key, writes `latest.json` and `appcast.xml`, and creates the GitHub release `v<version>` with all assets (pass `--draft` to review first).

## Release signing key

`node scripts/release/keys.mjs generate` creates the Ed25519 key once, stores it in the macOS Keychain and writes the public key to `src/update/public-key.ts` and `apps/macos/Info.plist` (`SUPublicEDKey`). Back it up with `node scripts/release/keys.mjs export` (store it in a password manager); CI can use it via the `GARMIN_MCP_SIGNING_KEY` secret. If the key is lost, installed apps cannot verify new updates and users must reinstall manually.
