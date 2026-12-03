# Privacy

Garmin Connect MCP is software you run yourself — on your own computer, or on a server you control. There is no Garmin Connect MCP service, account, analytics or telemetry.

## What happens to your data

- **Signing in.** You sign in on Garmin's own sign-in page inside the app; the app receives only Garmin's one-time sign-in ticket, never your password. (The command line and self-hosted server can also sign in with email and password; the password is sent directly to Garmin and never stored.)
- **What is stored on your computer.**
  - Garmin's access and refresh tokens, encrypted with AES-256-GCM. The encryption key is kept in the macOS Keychain, Windows Data Protection (DPAPI) or the Linux system keyring (a private file on servers without a keyring).
  - Your Garmin display name, full name, profile ID and timezone (so dates are right), and your settings.
  - A small log of errors (never tokens, passwords, or Garmin data).
- **What is not stored.** Health data, activities, sleep, GPS tracks, food logs and files are fetched only when your AI app asks for them and are not saved — except files you explicitly download, which go to `Downloads/Garmin`.
- **Where your data goes.** Garmin data requested by your AI app is sent to that app (for example Claude or ChatGPT) and processed by its AI model under that provider's privacy terms and retention settings. Only connect AI apps you trust with your health data, and ask only for what you need.

## Removing everything

Choose **Sign Out** in the app (or run `garmin-connect-mcp logout`) to delete the stored tokens, key and profile. Disconnect AI apps from the app's list (or `garmin-connect-mcp disconnect all`). Uninstall the app afterwards if you like. Signing out here does not delete anything from your Garmin account; you can also change your Garmin password to end every session.

## Self-hosted servers

If you run the remote server (see docs/SELF_HOSTING.md), the server stores the same encrypted tokens plus the OAuth clients and hashed tokens of the AI apps you approved. Whoever controls the server can access your Garmin data, so only host it where you trust the operator (ideally yourself).

AI-generated health information can be wrong and is not medical advice.
