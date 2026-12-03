# Changelog

## 1.0.3 — 2026-12-03

- **Windows app** (Windows 10 and 11, x64 and Arm): one-click per-user installer (no admin), sign in on Garmin's own page, permissions, connect AI apps, and silent automatic updates that never interrupt a running AI chat. A background task keeps the Garmin sign-in fresh.
- **Linux app** (GNOME/libadwaita) as `.deb` and `.rpm` for Ubuntu, Debian, Fedora and openSUSE, with a background timer that keeps the Garmin sign-in fresh and one-click updates.
- Claude now hears once when an update has installed but the AI app still needs a restart, on every platform.
- Fixed (Windows command-line engine): it was treated as a development build, so `connect` wrote an AI-app setting that couldn't start and `update` didn't work. Re-download it from this release.
- Fixed (Windows): protecting the sign-in key with Windows Data Protection failed when the engine was started from PowerShell 7.

## 1.0.2 — 2026-12-03

- **Stays signed in to Garmin**: a small background helper starts quietly when you log in to your Mac and refreshes your Garmin sign-in every day, so Claude can always reach Garmin, including when you use Claude remotely and haven't asked about Garmin for weeks. Going offline or Garmin being down never signs you out. You'll see it as "Garmin Connect MCP" under System Settings → General → Login Items; switch it off there or in the app.
- **Updates you can see**: the app shows a "Version … is ready — Install Now" banner when an update is waiting, and Claude tells you once when the update has installed but Claude needs a restart to use it. Copies still on 1.0.0 show an Install Update window as soon as they're opened.
- **New look**: a new app icon and a branded installer window.
- Fixed: after signing out and back in from the app, an AI app that was already running could report the sign-in as unreadable until restarted.

## 1.0.1 — 2026-12-03

- **Silent updates on Mac, even if the app is never reopened**: the background helper your AI app runs checks for updates every few hours and installs new versions invisibly (no window, no prompt). AI apps use the new version the next time they start.
- Switching off "Install updates automatically" in the app also stops these background updates.

## 1.0.0 — 2026-12-03

A ground-up rework: self-hosted only, one-click desktop setup, and far broader Garmin coverage.

- **Mac app**: signed and notarized SwiftUI app. Sign in on Garmin's own page (two-step verification and CAPTCHA handled by Garmin), choose permissions, and connect AI apps with one click. Automatic updates with Sparkle.
- **No Docker, database or Python**: a single self-contained engine; tokens encrypted with the key in the macOS Keychain (DPAPI / Secret Service elsewhere). Several AI apps can use it at once safely.
- **772 Garmin operations** (was 353): nutrition logging and food search, social, challenges, segments, activity photos and privacy, sleep window edits, profile and device settings, training plans, race events, golf and more; 61 operations with friendly multi-step logic.
- **Workout builder**: run, bike, pool swim, strength, cardio, HIIT, yoga, pilates, mobility, rucking and multisport workouts with paces, zones, power, reps and weights, validated against Garmin's exercise catalog, then scheduled and sent to the watch in one step.
- **31 AI tools** with compact output, safety annotations and three permission levels (view only, view and make changes, full access).
- **AI app setup** for Claude Desktop, ChatGPT & Codex, Claude Code, VS Code, Cursor, Devin Desktop, Zed, Cline, Goose, LM Studio, Jan, AnythingLLM and more.
- **Remote server option** with single-user OAuth for claude.ai on the web; the hosted multi-user service and PostgreSQL deployment were removed.
