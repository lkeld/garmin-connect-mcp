# Changelog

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
