# Supported AI apps

The desktop app (or `garmin-connect-mcp connect <id>`) adds Garmin to these apps by editing the file each one reads, preserving your other settings and comments and keeping a backup in the data folder's `backups/`. Paths were researched in December 2026.

| App | id | Settings file (macOS / Linux; Windows equivalent under your profile) | After connecting |
|---|---|---|---|
| Claude Desktop | `claude-desktop` | `~/Library/Application Support/Claude/claude_desktop_config.json` (Linux `~/.config/Claude/`; Windows `%APPDATA%\Claude\` or the MSIX/Claude-Data locations) | Quit and reopen Claude (the app offers to do it) |
| ChatGPT desktop & Codex | `chatgpt-codex` | `~/.codex/config.toml` (`$CODEX_HOME`) | ChatGPT: Settings → MCP servers → Restart; Codex: new session |
| Claude Code | `claude-code` | via `claude mcp add --scope user` (`~/.claude.json`) | New session |
| VS Code (GitHub Copilot) | `vscode` | `~/.copilot/mcp-config.json` | New chat |
| Cursor | `cursor` | `~/.cursor/mcp.json` | Automatic |
| Devin Desktop (Windsurf) | `devin-desktop` | `~/.config/devin/mcp_config.json` | Refresh the MCP list |
| Zed | `zed` | `~/.config/zed/settings.json` (`context_servers`) | Automatic |
| Cline | `cline` | `~/.cline/data/settings/cline_mcp_settings.json` | Automatic |
| Goose | `goose` | `~/.config/goose/config.yaml` (`extensions`) | New session |
| LM Studio | `lm-studio` | `~/.lmstudio/mcp.json` | Automatic |
| Jan | `jan` | Jan data folder `mcp_config.json` | Restart Jan |
| AnythingLLM | `anythingllm` | storage `plugins/anythingllm_mcp_servers.json` | Agent Skills → Refresh |
| Kiro, Kilo Code, opencode, Warp, JetBrains Junie, Gemini CLI, BoltAI | `kiro`, `kilo`, `opencode`, `warp`, `junie`, `gemini-cli`, `boltai` | their user MCP files | See the app |

Any other MCP app: add a stdio server named `garmin` with the command shown under **Other apps** (the absolute path of `garmin-connect-mcp`) and the argument `serve`. Perplexity's Mac app and the ChatGPT website support only remote servers; use the self-hosted server for those.
