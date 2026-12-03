# Desktop apps specification

Garmin Connect MCP ships a small native setup app for each desktop OS. Each app is a thin shell
over the same engine binary (`garmin-connect-mcp`), which does all Garmin, storage, AI-app and
update work. The apps never talk to Garmin's API themselves, except for hosting Garmin's own
sign-in page in a web view.

| OS | Toolkit | Sign-in web view | Updates | Package |
|---|---|---|---|---|
| macOS 13+ | SwiftUI | WKWebView | Sparkle 2 (appcast) | Notarized `.dmg` |
| Windows 10/11 | WPF (.NET 10, Fluent theme) | WebView2 | Engine check/download + silent installer | NSIS `-setup.exe` (per-user, no admin) |
| Linux | GTK 4 + libadwaita (Python, PyGObject) | WebKitGTK 6 | Engine check/download + `pkexec` apt/dnf | `.deb`, `.rpm` |

Design principles: the person installing may never have used a terminal. Every screen has one
obvious next step, plain language, no jargon ("MCP" appears only in small print), native controls
and platform conventions (accent colour, typography, dialogs, keyboard shortcuts, dark mode).
Inspired by Craft's MCP connection flow, Midday's connected-apps list, Apollo's
connected/available sections and Acorns/YNAB success screens (Mobbin research).

## 1. Information architecture

### First run (onboarding wizard)
Shown when the engine reports `settings.onboardingCompleted == false` or no Garmin account.
A small step indicator (4 dots) sits above the content. Back is always available except on Welcome.

1. **Welcome**
   - App icon (96 pt), title **"Bring your Garmin data to your AI"**
   - Body: "Ask Claude and other AI apps about your sleep, training and health — and let them build workouts and log data for you."
   - Three rows (icon + bold title + one line):
     - *Answers from your real data* — "Sleep, HRV, training load, activities and more."
     - *Plans that land on your watch* — "Create and schedule workouts in Garmin Connect."
     - *Private by design* — "Runs on this computer. Your password goes only to Garmin."
   - Primary button: **Get Started**. Footnote: "Unofficial app · not affiliated with Garmin".
2. **Sign in to Garmin**
   - Title **"Sign in to Garmin Connect"**; body "You'll sign in on Garmin's own page. Two-step verification works as usual."
   - Primary: **Sign in with Garmin** → opens the sign-in window (section 3).
   - Below, small: "Account region" picker: *International* (default) / *China*.
   - Link: "Sign in with email and password instead" → inline form: Email, Password, **Sign In**; if the engine answers `mfa`, show "Enter the code Garmin sent you (email/SMS/app)" + code field + **Verify**.
   - While the engine works: disable controls, spinner + "Finishing sign-in…".
   - Errors: inline banner with the engine's `error.message` and **Try Again**.
   - Success: card with initials avatar, full name and a check: "Signed in as {fullName}". Auto-advance after ~1 s (or Continue).
3. **What can your AI do?** (permissions) — three selectable cards, middle one preselected:
   - **View only** — "Read your activities, sleep, health and training data."
   - **View and make changes** · *Recommended* — "Also create and schedule workouts, log weight, water and food, and edit activities."
   - **Full access** — "Also delete things like activities, workouts and weigh-ins."
   - Note: "You can change this any time. Your AI app will still ask before it uses Garmin."
   - Button **Continue** → `set-settings {"permissions":"read"|"write"|"full"}`.
4. **Connect your AI apps**
   - Title **"Connect your AI apps"**; body "Choose where you want to use Garmin. You can add more later."
   - List of `clients` where `installed == true` (rank order): app name, status line, trailing action.
     - Not connected → **Connect** button. Connected → check mark + "Connected" (+ restart hint).
     - If `restart == "required"` after connecting: show "Restart {name} to finish" and, where the OS allows, a **Restart {name}** button (macOS/Windows: quit and relaunch the app).
   - Collapsed row **"Other apps"** → shows the JSON from `manual-config` with a **Copy** button and the text "Paste this into your app's MCP settings."
   - If no supported app is installed: friendly empty state "No AI apps found yet. Install Claude Desktop, then come back here." + link button **Get Claude** (https://claude.ai/download) + the "Other apps" row.
   - Buttons: **Continue** (always enabled; label "Skip for now" if nothing is connected).
5. **You're all set** (success)
   - Large check symbol, title **"You're all set"**, body "Garmin is ready in {connected app names}."
   - "Try asking:" with 4 tappable chips that copy the prompt: "How did I sleep last night?", "How's my training load this week?", "Create a 5 × 1 km interval run for Thursday", "Log 500 ml of water".
   - Primary **Done** (calls `complete-onboarding`, opens the main window).

### Main window (after onboarding)
A single window with native grouped sections (macOS grouped `Form`, Windows 11 settings cards,
libadwaita `PreferencesPage`). Minimum ~560×640.
- **Account card** (top): initials avatar, full name, "Garmin Connect · International", status:
  - Connected → green "Connected".
  - `needsReauth` → orange "Sign-in needed" + **Sign In Again** (runs the sign-in window, region preserved).
- **Update banner** (when available; see section 5).
- **AI apps** section: every *installed* client, plus an "Other apps" row. Row actions: Connect / Disconnect / Repair (when `configured && !upToDate`). Show `error` text in red if a config file is invalid. App launch also calls `repair-clients` silently (handles moved/updated apps).
- **Permissions** section: the same three choices (segmented control or radio rows).
- **Account** section: **Test Connection** → runs `test`; show "Garmin responded in {latencyMs} ms · Last activity: {name}, {distanceKm} km" or the error. **Sign Out** (destructive, confirmation dialog: "Sign out of Garmin? Your AI apps will lose access until you sign in again.") → `logout` → back to onboarding step 2.
- **Footer/About**: version, **Check for Updates…**, **Open Data Folder**, **Copy Diagnostics** (JSON from `diagnostics`), **Help** (opens https://github.com/lkeld/garmin-connect-mcp#readme).
- macOS menu bar: app menu has "Check for Updates…" (Sparkle) and standard items.

## 2. Engine protocol (JSON over stdin/stdout)

Run `garmin-connect-mcp app <action>`; write one JSON object to stdin (or nothing); read one line
of JSON from stdout: `{"ok":true,"result":…}` or `{"ok":false,"error":{"code":"…","message":"…"}}`.
Exit code 0 in both cases (non-zero means the engine crashed — show a generic error). Messages
are user-presentable. Calls are fast (<150 ms) except sign-in/test/update (seconds): always run
them off the UI thread and show progress. Never log stdin (it may contain a password).

| Action | Input | Result |
|---|---|---|
| `status` | – | `{version, platform, dataDir, engine:{command,args}, account:{connected, needsReauth, reauthReason, account:{fullName, displayName, profileImageUrl, region} \| null, secretStore}, settings:{permissions, region, onboardingCompleted, …}}` |
| `sso-config` | `{region}` | `{signInUrl, serviceUrl, messageHandlerName:"GMNEventHandler", webView2BridgeScript, allowedHosts[], ticketQueryParameter:"ticket"}` |
| `login-ticket` | `{ticket, region, serviceUrl?}` | `{account:{fullName, displayName, region, …}}` |
| `login-password` | `{email, password, region}` | `{status:"success", account}` or `{status:"mfa", method, challenge}` |
| `login-mfa` | `{challenge, code}` | `{account}` (error code `invalid_mfa` → let the user retry) |
| `logout` | – | `{signedOut:true}` |
| `settings` / `set-settings` | – / partial settings | full settings |
| `complete-onboarding` | – | settings |
| `clients` | – | `{clients:[{id, name, tier, installed, configured, upToDate, serverName, configPath, restart:"required"\|"automatic"\|"session"\|"refresh", restartHint, error}]}` (`tier` 1 = main list, 2 = "Developer tools", shown only when installed; always show `restartHint`) |
| `connect-client` / `disconnect-client` | `{id}` | client status + `{changed, backupPath}` |
| `repair-clients` | – | `{repaired:[…]}` |
| `manual-config` | – | `{config:{mcpServers:{garmin:{command,args}}}}` |
| `test` | – | `{ok, latencyMs, name, today:{steps,…}, lastActivity:{name, type, distanceKm, start}}` |
| `diagnostics` | – | JSON for support (no secrets) |
| `check-update` | `{force?}` | `{currentVersion, latestVersion, available, notes, installKind, asset, howToUpdate, error?}` |
| `download-update` | – | `{path, version, asset, verified:true}` (checksum and Ed25519 signature already verified) |

Error codes worth special handling: `invalid_credentials`, `invalid_mfa`, `mfa_expired`,
`captcha_required` (suggest "Sign in with Garmin" instead), `rate_limited`, `network`,
`invalid_ticket` (restart sign-in), `account_action_required`.

Locating the engine: macOS `Bundle.main.url(forAuxiliaryExecutable: "garmin-connect-mcp")`
(Contents/MacOS); Windows: next to the app exe; Linux: `/usr/lib/garmin-connect-mcp/garmin-connect-mcp`.
All honour `GARMIN_MCP_ENGINE` (absolute path) for development and tests.

## 3. Garmin sign-in window

1. Call `sso-config {region}`. Open a modal window/sheet (~460×700, resizable) with a native toolbar/
   header: title "Sign in to Garmin", a Cancel button, and a determinate/indeterminate progress bar
   while loading. Load `signInUrl` in a fresh web view with a persistent, app-private data store
   (remembers Garmin's "trust this browser"); **Sign Out** clears it.
2. Bridge — Garmin's mobile sign-in page runs in "thick client" mode for this client ID and posts
   events to a native handler named `GMNEventHandler`:
   - **WKWebView / WebKitGTK**: register a script message handler named `GMNEventHandler`
     (`window.webkit.messageHandlers.GMNEventHandler.postMessage(obj)`).
   - **WebView2**: inject `webView2BridgeScript` with `AddScriptToExecuteOnDocumentCreatedAsync`
     before navigating; messages arrive via `WebMessageReceived` as JSON strings.
   Event object: `{eventType, flowName, logMessage, data}`.
   - `USER_AUTHENTICATED` → `data.serviceTicket` (`ST-…`) and `data.serviceUrl`. Close the window and
     call `login-ticket {ticket, region, serviceUrl}`.
   - `COMMUNICATION` → `data.communication.{type, message, confirmationText}`: the page does NOT show
     these itself in this mode; show a native alert/banner with `message` (button `confirmationText`).
   - `USER_EXIT` → treat as Cancel. `SESSION_EXPIRED` → reload `signInUrl`. `PAGE_LOAD` → ignore.
3. Fallback: if navigation to `serviceUrl` with a `ticket` query parameter is attempted, cancel that
   navigation and use the ticket.
4. Navigation policy: allow `https` hosts in `allowedHosts` (and their subresources); open any
   other top-level link (help, privacy, "create account") in the system browser.
5. Timeouts: if nothing loads in 30 s, show "Couldn't reach Garmin. Check your connection." + Retry.

Test mode: when the engine runs with `GARMIN_MCP_TEST_MODE=1 GARMIN_MCP_TEST_ORIGIN=http://127.0.0.1:4567`
(start `node scripts/fake-garmin.mjs --port 4567`), `sso-config` returns a local fake page that posts
the same events (password "wrong" triggers a COMMUNICATION error). Use it for automated UI tests.

## 4. Visual design

- Use the platform's native accent colour and controls; the brand appears in the app icon
  (`assets/icons`: `AppIcon.icns`, `app.ico`, `icon-*.png`, `icon.svg`) and the welcome hero.
- Brand colours (only for illustrations/hero accents): emerald `#10B981`, deep teal `#0B6E63`,
  light `#34D399`. Status: success green, warning orange, error red from the platform palette.
- Typography: system font (SF Pro / Segoe UI Variable / Cantarell or system). Titles 22–28 pt
  semibold; body 13–15 pt; secondary text in the platform's secondary label colour.
- Spacing: 8-pt grid; 24–32 pt content margins; one primary button per screen, bottom-right
  (Windows/Linux) or bottom-trailing (macOS).
- Dark mode and high contrast must work. All interactive elements reachable by keyboard and
  labelled for screen readers.
- App name in UI: "Garmin Connect MCP". Window title on onboarding: "Welcome".

## 5. Updates

Releases are GitHub Releases on `lkeld/garmin-connect-mcp`. Each contains `latest.json` (engine
manifest: version, notes, assets with url/size/sha256/Ed25519 signature) and `appcast.xml`
(Sparkle). Stable URLs: `https://github.com/lkeld/garmin-connect-mcp/releases/latest/download/<file>`.
All downloads are verified against the Ed25519 public key in `src/update/public-key.ts`.

- **macOS**: Sparkle 2 with `SUFeedURL` = `…/latest/download/appcast.xml`, `SUPublicEDKey` = the
  same key, automatic checks (daily) and automatic background download; the update installs on
  quit/relaunch. "Check for Updates…" in the app menu and the About section.
- **Windows**: silent. On launch and every 6 h the app calls `check-update`; when available it
  downloads with `download-update` (checksum + Ed25519 verified) and runs `…-setup.exe /S /UPDATE`
  when the computer is idle, the app is minimised and idle, or it closes; the only UI is a small
  notice with an optional **Install now**. The installer renames running engine processes out of the
  way (`*.old`, cleaned up later) instead of killing them, so a live AI chat keeps working, installs
  in place and relaunches the app only if it was open.
- **Linux**: on launch and every 6 h the app calls `check-update` and downloads silently; one click on
  **Install Update** runs `pkexec apt-get install -y <path.deb>` / `pkexec dnf install -y <path.rpm>`
  (`zypper --non-interactive install` on openSUSE), which needs the user's password, then offers
  **Restart App**.
- **Background updates** (for people who never reopen the app): the engine's `serve` command — the
  helper AI apps run every day — checks every 6 h (first check 2 min after start). When an update is
  available for a `macos-app` or `windows-setup` install, it starts the app invisibly with
  `--background-update` (macOS: `open -n -g -j -a <bundle> --args --background-update`; Windows:
  `Garmin Connect MCP.exe --background-update` next to the engine). In that mode the app shows no
  window, no Dock/taskbar icon and no prompts: it exits at once if another copy is open (that copy
  updates itself), otherwise installs the signed update in place and exits without relaunching.
  One attempt per version per 12 h (`background-update.json` in the data folder). The running engine
  keeps working; AI apps load the new version the next time they start it. Off with
  `GARMIN_MCP_AUTO_UPDATE=0`, or (macOS) the app's "Install updates automatically" switch.
  Linux packages need an administrator password, so Linux keeps the one-click banner.
- **Background agent (keeps Garmin signed in)**: Garmin's refresh token is single-use and lapses ~30 days
  after it was issued, and AI apps only refresh it when they use Garmin. So each desktop install runs
  `garmin-connect-mcp keepalive` at login and hourly: it refreshes the session about once a day (and
  long before the refresh token could lapse), then runs the background update check above. Transient
  failures never sign anyone out. macOS: a LaunchAgent bundled at
  `Contents/Library/LaunchAgents/io.github.lkeld.GarminConnectMCP.keepalive.plist`, registered with
  `SMAppService.agent` when onboarding finishes and on every app launch (shown in System Settings →
  Login Items; the main window has a "Keep Garmin connected in the background" switch). Installs that
  updated in the background never reopen the app, so the engine's `serve` starts the app invisibly with
  `--register-background-agent` when the agent isn't loaded (once per version, so turning it off sticks).
  `--unregister-background-agent` removes it. Windows/Linux: a per-user scheduled task / systemd user
  timer running the same command (no console window).
- **Visible updates**: the main window shows "Version X is ready" + **Install Now** (Sparkle's UI) when
  `check-update` reports one; when the app updated while an AI app kept the old engine running, the
  engine adds a one-time note to its next tool result asking the assistant to tell the user to restart
  the AI app (`garmin_status` also reports `restartNeeded`). The appcast marks each release
  `sparkle:criticalUpdate` for builds below 1.0.1, so 1.0.0 copies show Sparkle's install window at once.
- After any update, the app's first launch runs `repair-clients` so AI app configs point at the new engine.
- Tell the user AI apps need a restart to pick up a new engine ("Restart Claude to use the new version").

## 6. Packaging layout

- macOS: `Garmin Connect MCP.app/Contents/{MacOS/Garmin Connect MCP, MacOS/garmin-connect-mcp, Frameworks/Sparkle.framework, Resources/AppIcon.icns, Info.plist}`; bundle id `io.github.lkeld.GarminConnectMCP`; universal (arm64 + x86_64); hardened runtime; engine needs `com.apple.security.cs.allow-jit` and `allow-unsigned-executable-memory` entitlements.
- Windows: per-user install (no admin) to the space-free `%LOCALAPPDATA%\Programs\GarminConnectMCP\` containing `Garmin Connect MCP.exe`, `garmin-connect-mcp.exe`, `install.json` (`{"kind":"windows-setup"}`); Start menu shortcut; per-user keep-alive scheduled task (re-registered by every install/update); uninstaller registered under HKCU, which runs `garmin-connect-mcp.exe disconnect all`, removes the scheduled task, then the files, shortcuts and registry entries (the engine's settings and encrypted sign-in in `%APPDATA%\Garmin Connect MCP` are kept); WebView2 Evergreen bootstrapper when the runtime is missing.
- Linux: engine at `/usr/lib/garmin-connect-mcp/garmin-connect-mcp` with `install.json` (`{"kind":"deb"}` or `{"kind":"rpm"}`), symlink `/usr/bin/garmin-connect-mcp`; app at `/usr/lib/garmin-connect-mcp/app/` with launcher `/usr/bin/garmin-connect-mcp-app`; desktop entry `io.github.lkeld.GarminConnectMCP.desktop`; icons in `/usr/share/icons/hicolor/{48x48,128x128,256x256,512x512,scalable}/apps/io.github.lkeld.GarminConnectMCP.*`; AppStream metainfo in `/usr/share/metainfo/`.

## 7. Testing hooks

- `GARMIN_MCP_HOME=<temp dir>` isolates all engine data; `GARMIN_MCP_SECRET_STORE=file` avoids the real keychain.
- `GARMIN_MCP_TEST_MODE=1` + `GARMIN_MCP_TEST_ORIGIN` + `scripts/fake-garmin.mjs` simulate Garmin end to end (ticket sign-in, password + MFA with code `123456`, API).
- `GARMIN_MCP_UPDATE_URL` points update checks at a local `latest.json`; `GARMIN_MCP_APPCAST_URL` points the
  macOS background updater at a local appcast; `GARMIN_MCP_AUTO_UPDATE_DELAY_MS` shortens the first background check.
- Apps accept `--screenshot <dir>` (or env `GARMIN_MCP_UI_SCREENSHOT_DIR`) to render each screen with sample data and save PNGs, then exit — used by CI to review every screen on every OS.
