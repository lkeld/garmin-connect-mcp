# Garmin Connect MCP

**Use your Garmin data in Claude, ChatGPT, Cursor and other AI apps — privately, on your own computer.**

Ask about your sleep, HRV, training load and activities, and let your AI build structured workouts, schedule them on your watch, and log weight, water, blood pressure and food for you.

[**Download for Mac**](https://github.com/lkeld/garmin-connect-mcp/releases/latest/download/Garmin-Connect-MCP-mac.dmg) · macOS 13 or later · Apple silicon and Intel · signed and notarized
[**Download for Windows**](https://github.com/lkeld/garmin-connect-mcp/releases/latest/download/Garmin-Connect-MCP-windows-x64-setup.exe) · Windows 10 and 11 · no admin rights needed ([Windows on Arm](https://github.com/lkeld/garmin-connect-mcp/releases/latest/download/Garmin-Connect-MCP-windows-arm64-setup.exe))
**Linux** · `.deb` (Ubuntu, Debian) and `.rpm` (Fedora, openSUSE) for x86-64 and Arm on the [latest release](https://github.com/lkeld/garmin-connect-mcp/releases/latest)

> Unofficial and open source. Not affiliated with, endorsed by, or approved by Garmin. It uses the same private web API as the Garmin Connect app, which Garmin can change at any time.

## Set up in two minutes

1. Download the app above. Mac: open the disk image and drag **Garmin Connect MCP** to Applications. Windows: run the installer (if SmartScreen warns, choose **More info → Run anyway**). Linux: open the package with your software installer.
2. Open it and choose **Sign in with Garmin**. You sign in on Garmin's own page — two-step verification works as usual, and your password goes only to Garmin.
3. Choose what your AI may do (view only, view and make changes, or full access).
4. Click **Connect** next to your AI apps (Claude Desktop, ChatGPT, Claude Code, Cursor, VS Code, LM Studio, …). The app edits their settings for you and restarts Claude if needed.
5. Ask your AI something like *"How did I sleep last night?"*

No terminal, Docker, database or configuration files needed. After setup you never need to open the app again: a tiny background helper starts when you log in, keeps you signed in to Garmin (so Claude can reach it even when you use Claude remotely) and installs updates silently (on Linux, updates need one click and your password). On a Mac it appears as "Garmin Connect MCP" in System Settings → General → Login Items.

## What your AI can do

| Area | Examples |
|---|---|
| Daily health | Sleep stages and score, HRV, resting heart rate, stress, Body Battery, SpO2, respiration, steps, intensity minutes |
| Training | Training readiness and status, acute/chronic load, VO2 max, race predictions, endurance and hill score, fitness age |
| Activities | Search, full details (splits, laps, zones, weather), rename/re-type/privacy/effort/feel, upload and download FIT/GPX/TCX |
| Workouts | Build run, bike, pool swim, strength, cardio, HIIT, yoga, pilates, mobility and multisport workouts with paces, zones, power, reps and weights; schedule them; send them to your watch |
| Logging | Weight and body composition, blood pressure, water, manual activities, food (search, log, quick-add — needs Garmin Connect+) |
| Everything else | 772 Garmin Connect operations: calendar and race events, training plans, gear, devices and settings, goals, badges, challenges, segments, social, courses, women's health, golf, reports and more |

The AI gets 31 focused tools plus a searchable catalog of every operation (`garmin_find_operations` → `garmin_describe_operation` → `garmin_read` / `garmin_write` / `garmin_delete`).

### Permissions

You decide how much access AI apps get, and can change it at any time:

- **View only** — read your data.
- **View and make changes** (default) — also create and schedule workouts, log data and edit activities.
- **Full access** — also delete things (activities, workouts, weigh-ins…). Changes that can remove or overwrite data in bulk also need this level.

Your AI app still asks you before it uses a Garmin tool, unless you tell it not to.

## Privacy and security

- Everything runs on your computer. There is no Garmin Connect MCP server or account.
- You sign in on Garmin's own page; your password is never seen or stored by this app.
- Garmin's sign-in tokens are encrypted (AES-256-GCM); the key lives in the macOS Keychain (Windows: DPAPI; Linux: the system keyring).
- Garmin data is fetched only when your AI asks for it and is not stored. It is sent to the AI app you use, whose own privacy terms apply. The background helper only renews the sign-in (about once a day) and checks for updates; it reads no health data.
- Updates are signed and verified before installing.

Details: [PRIVACY.md](PRIVACY.md) · [SECURITY.md](SECURITY.md)

## Supported AI apps

One-click setup: **Claude Desktop, ChatGPT desktop & Codex, Claude Code, VS Code (GitHub Copilot), Cursor, Devin Desktop (Windsurf), Zed, Cline, Goose, LM Studio, Jan, AnythingLLM**, plus Kiro, Kilo Code, opencode, Warp, JetBrains Junie, Gemini CLI and BoltAI. Any other MCP app works with the configuration shown under **Other apps**. See [docs/AI_APPS.md](docs/AI_APPS.md).

## Command line and servers

The same engine is a small command-line program (`garmin-connect-mcp`) for technical users, servers and other platforms:

```sh
npm install -g garmin-connect-mcp        # needs Node.js 22.18+ (or download a standalone binary from Releases)
garmin-connect-mcp login                 # email, password and verification code; nothing is stored but encrypted tokens
garmin-connect-mcp connect               # list AI apps; `connect claude-desktop`, `connect all`
garmin-connect-mcp status                # what is connected and allowed
garmin-connect-mcp doctor                # check for problems
garmin-connect-mcp config set permissions full
garmin-connect-mcp update                # update a standalone install
```

AI apps run `garmin-connect-mcp serve` (MCP over stdio). To use Garmin from claude.ai on the web or your phone, run your own remote server with Docker — see [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md).

## Troubleshooting

- **Garmin isn't showing in Claude:** quit Claude completely (closing the window is not enough) and open it again, or use **Restart Claude** in the app.
- **"Sign-in needed":** open the app and choose **Sign In Again**.
- **Something else:** the app's **Copy Diagnostics** button (or `garmin-connect-mcp doctor`) shows what's wrong without revealing any secrets.

## Development

```sh
npm ci
npm run check                 # typecheck, tests, build
npm run compile               # standalone engine binary for this platform (needs Bun)
packaging/macos/build.sh      # Mac app + DMG (Xcode 16+); set NOTARY_PROFILE to notarize
```

Project layout and design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · desktop apps: [docs/DESKTOP_APPS.md](docs/DESKTOP_APPS.md) · workout format: [docs/WORKOUTS.md](docs/WORKOUTS.md) · operation catalog: [docs/API_COVERAGE.md](docs/API_COVERAGE.md) · releasing: [docs/RELEASING.md](docs/RELEASING.md). Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

MIT licensed. Health information from AI is not medical advice.
