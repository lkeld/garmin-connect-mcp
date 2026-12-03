import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * AI apps that can launch a local MCP server, with the exact file each one reads
 * (researched December 2026; see docs/AI_APPS.md for sources and caveats).
 */
export type EngineCommand = { command: string; args: string[] };

export type ClientFormat =
  /** JSON or JSON-with-comments edited in place with jsonc-parser (comments and formatting preserved). */
  | { kind: 'json'; keyPath: string[] }
  /** Codex-style TOML `[mcp_servers.<name>]` table. */
  | { kind: 'toml'; table: string }
  /** Goose-style YAML mapping. */
  | { kind: 'yaml'; keyPath: string[] };

export type ClientEnvironment = {
  platform: NodeJS.Platform;
  home: string;
  appData: string;
  localAppData: string;
  xdgConfig: string;
  xdgData: string;
  env: NodeJS.ProcessEnv;
};

export type ClientDefinition = {
  id: string;
  name: string;
  /** 1 = shown with a Connect button when installed; 2 = developer tools, shown when installed. */
  tier: 1 | 2;
  /** Candidate config files, most specific first. See ClientManager.configPath for selection rules. */
  configPaths: (env: ClientEnvironment) => string[];
  /** Files/directories whose existence means the app is installed. */
  installMarkers: (env: ClientEnvironment) => string[];
  /** Executables that indicate the app is installed when found. */
  binaries?: string[];
  format: ClientFormat;
  entry: (engine: EngineCommand) => unknown;
  /** Prefer the client's own CLI when present (it coordinates with the running app). */
  cli?: { binary: string; add: (name: string, engine: EngineCommand) => string[]; remove: (name: string) => string[]; env?: Record<string, string>; required?: boolean };
  /** Cline-style lock directory (`<file>.lock`) that must be held while writing. */
  lockDirectory?: boolean;
  restart: 'required' | 'automatic' | 'session' | 'refresh';
  restartHint: string;
  platforms: NodeJS.Platform[];
};

export function clientEnvironment(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): ClientEnvironment {
  return {
    platform,
    home,
    env,
    appData: env.APPDATA || join(home, 'AppData', 'Roaming'),
    localAppData: env.LOCALAPPDATA || join(home, 'AppData', 'Local'),
    xdgConfig: env.XDG_CONFIG_HOME || join(home, '.config'),
    xdgData: env.XDG_DATA_HOME || join(home, '.local', 'share'),
  };
}

const ALL: NodeJS.Platform[] = ['darwin', 'win32', 'linux', 'freebsd', 'openbsd'];
const standard = (engine: EngineCommand) => ({ command: engine.command, args: engine.args });

function codeUserDir(env: ClientEnvironment, product: string): string {
  if (env.platform === 'darwin') return join(env.home, 'Library', 'Application Support', product, 'User');
  if (env.platform === 'win32') return join(env.appData, product, 'User');
  return join(env.xdgConfig, product, 'User');
}

/** Claude Desktop's config location, including the 2026 Windows MSIX / Claude-Data moves. */
function claudeDesktopPaths(env: ClientEnvironment): string[] {
  if (env.platform === 'darwin') return [join(env.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')];
  if (env.platform !== 'win32') return [join(env.xdgConfig, 'Claude', 'claude_desktop_config.json')];
  const paths: string[] = [];
  for (const family of ['Claude_pzs8sxrjxfjjc', 'AnthropicPBC.Claude_fnn82j28hfe8t']) {
    paths.push(join(env.localAppData, 'Claude-Data', family.toLowerCase(), 'claude_desktop_config.json'));
    paths.push(join(env.localAppData, 'Packages', family, 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json'));
  }
  paths.push(join(env.appData, 'Claude', 'claude_desktop_config.json'));
  return paths;
}

function janData(env: ClientEnvironment): string {
  if (env.env.JAN_DATA_FOLDER) return env.env.JAN_DATA_FOLDER;
  if (env.platform === 'darwin') return join(env.home, 'Library', 'Application Support', 'Jan', 'data');
  if (env.platform === 'win32') return join(env.appData, 'Jan', 'data');
  return join(env.xdgData, 'Jan', 'data');
}

function anythingLlmStorage(env: ClientEnvironment): string {
  if (env.platform === 'darwin') return join(env.home, 'Library', 'Application Support', 'anythingllm-desktop', 'storage');
  if (env.platform === 'win32') return join(env.appData, 'anythingllm-desktop', 'storage');
  return join(env.xdgConfig, 'anythingllm-desktop', 'storage');
}

export const CLIENTS: readonly ClientDefinition[] = [
  {
    id: 'claude-desktop', name: 'Claude Desktop', tier: 1, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: standard,
    configPaths: claudeDesktopPaths,
    installMarkers: (env) => [
      ...claudeDesktopPaths(env).map((path) => join(path, '..')),
      ...(env.platform === 'darwin' ? ['/Applications/Claude.app', join(env.home, 'Applications', 'Claude.app')] : []),
      ...(env.platform === 'win32' ? [join(env.localAppData, 'AnthropicClaude'), join(env.localAppData, 'Packages', 'Claude_pzs8sxrjxfjjc'), join(env.localAppData, 'Claude-Data')] : []),
      ...(env.platform === 'linux' ? ['/usr/bin/claude-desktop'] : []),
    ],
    restart: 'required', restartHint: 'Quit Claude completely (closing the window is not enough) and open it again.',
  },
  {
    id: 'chatgpt-codex', name: 'ChatGPT & Codex', tier: 1, platforms: ALL,
    format: { kind: 'toml', table: 'mcp_servers' }, entry: standard,
    configPaths: (env) => [join(env.env.CODEX_HOME || join(env.home, '.codex'), 'config.toml')],
    installMarkers: (env) => [env.env.CODEX_HOME || join(env.home, '.codex'), ...(env.platform === 'darwin' ? ['/Applications/ChatGPT.app', '/Applications/Codex.app'] : [])],
    binaries: ['codex'],
    cli: { binary: 'codex', add: (name, engine) => ['mcp', 'add', name, '--', engine.command, ...engine.args], remove: (name) => ['mcp', 'remove', name] },
    restart: 'required', restartHint: 'In ChatGPT open Settings → MCP servers and press Restart (or start a new Codex session). Use Codex or Work mode for local tools.',
  },
  {
    id: 'claude-code', name: 'Claude Code', tier: 1, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: (engine) => ({ type: 'stdio', ...standard(engine) }),
    configPaths: (env) => [join(env.env.CLAUDE_CONFIG_DIR || env.home, '.claude.json')],
    installMarkers: (env) => [join(env.home, '.claude.json'), join(env.home, '.claude')],
    binaries: ['claude'],
    cli: {
      binary: 'claude',
      add: (name, engine) => ['mcp', 'add', '--scope', 'user', '--transport', 'stdio', name, '--', engine.command, ...engine.args],
      remove: (name) => ['mcp', 'remove', name, '--scope', 'user'],
      env: { CLAUDE_CODE_CONFIG_LOCK_WAIT_MS: '60000' },
    },
    restart: 'session', restartHint: 'Start a new Claude Code session to load Garmin.',
  },
  {
    id: 'vscode', name: 'VS Code (GitHub Copilot)', tier: 1, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: (engine) => ({ type: 'stdio', ...standard(engine), tools: ['*'] }),
    configPaths: (env) => [join(env.env.COPILOT_HOME || join(env.home, '.copilot'), 'mcp-config.json')],
    installMarkers: (env) => [codeUserDir(env, 'Code'), codeUserDir(env, 'Code - Insiders'), join(env.home, '.copilot'), ...(env.platform === 'darwin' ? ['/Applications/Visual Studio Code.app'] : [])],
    binaries: ['code', 'code-insiders'],
    restart: 'automatic', restartHint: 'Start a new Copilot chat; Garmin starts automatically when needed.',
  },
  {
    id: 'cursor', name: 'Cursor', tier: 1, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: standard,
    configPaths: (env) => [join(env.home, '.cursor', 'mcp.json')],
    installMarkers: (env) => [join(env.home, '.cursor'), ...(env.platform === 'darwin' ? ['/Applications/Cursor.app'] : []), ...(env.platform === 'win32' ? [join(env.localAppData, 'Programs', 'cursor')] : [])],
    binaries: ['cursor'],
    restart: 'automatic', restartHint: 'Cursor picks up the change; check Settings → MCP if Garmin is switched off.',
  },
  {
    id: 'devin-desktop', name: 'Devin Desktop (Windsurf)', tier: 1, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: standard,
    configPaths: (env) => [env.platform === 'win32' ? join(env.appData, 'devin', 'mcp_config.json') : join(env.home, '.config', 'devin', 'mcp_config.json')],
    installMarkers: (env) => [env.platform === 'win32' ? join(env.appData, 'devin') : join(env.home, '.config', 'devin'), join(env.home, '.codeium', 'windsurf'), ...(env.platform === 'darwin' ? ['/Applications/Devin.app', '/Applications/Windsurf.app'] : [])],
    binaries: ['devin-desktop', 'windsurf'],
    restart: 'refresh', restartHint: 'Open the MCP servers list in Devin Desktop and refresh it.',
  },
  {
    id: 'zed', name: 'Zed', tier: 1, platforms: ALL,
    format: { kind: 'json', keyPath: ['context_servers'] }, entry: standard,
    configPaths: (env) => [env.platform === 'win32' ? join(env.appData, 'Zed', 'settings.json') : join(env.platform === 'darwin' ? join(env.home, '.config') : env.xdgConfig, 'zed', 'settings.json')],
    installMarkers: (env) => [env.platform === 'win32' ? join(env.appData, 'Zed') : join(env.platform === 'darwin' ? join(env.home, '.config') : env.xdgConfig, 'zed'), ...(env.platform === 'darwin' ? ['/Applications/Zed.app'] : [])],
    binaries: ['zed'],
    restart: 'automatic', restartHint: 'Zed reloads its settings automatically.',
  },
  {
    id: 'cline', name: 'Cline', tier: 1, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: (engine) => ({ type: 'stdio', ...standard(engine), disabled: false, autoApprove: [], timeout: 60 }),
    configPaths: (env) => [join(env.home, '.cline', 'data', 'settings', 'cline_mcp_settings.json')],
    installMarkers: (env) => [join(env.home, '.cline'), join(codeUserDir(env, 'Code'), 'globalStorage', 'saoudrizwan.claude-dev')],
    binaries: ['cline'],
    lockDirectory: true,
    restart: 'automatic', restartHint: 'Cline reloads its MCP settings automatically.',
  },
  {
    id: 'goose', name: 'Goose', tier: 1, platforms: ALL,
    format: { kind: 'yaml', keyPath: ['extensions'] },
    entry: (engine) => ({ enabled: true, type: 'stdio', name: 'garmin', description: 'Garmin Connect (local)', cmd: engine.command, args: engine.args, envs: {}, env_keys: [], timeout: 300 }),
    configPaths: (env) => [env.platform === 'win32' ? join(env.appData, 'Block', 'goose', 'config', 'config.yaml') : join(env.platform === 'darwin' ? join(env.home, '.config') : env.xdgConfig, 'goose', 'config.yaml')],
    installMarkers: (env) => [env.platform === 'win32' ? join(env.appData, 'Block', 'goose') : join(env.platform === 'darwin' ? join(env.home, '.config') : env.xdgConfig, 'goose'), ...(env.platform === 'darwin' ? ['/Applications/Goose.app'] : [])],
    binaries: ['goose'],
    restart: 'session', restartHint: 'Start a new Goose session to load Garmin.',
  },
  {
    id: 'lm-studio', name: 'LM Studio', tier: 1, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: standard,
    configPaths: (env) => [join(env.home, '.lmstudio', 'mcp.json')],
    installMarkers: (env) => [join(env.home, '.lmstudio'), ...(env.platform === 'darwin' ? ['/Applications/LM Studio.app'] : [])],
    binaries: ['lms'],
    restart: 'automatic', restartHint: 'LM Studio loads the change; enable Garmin under Program → Integrations if needed.',
  },
  {
    id: 'jan', name: 'Jan', tier: 1, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: (engine) => ({ ...standard(engine), env: {}, active: true }),
    configPaths: (env) => [join(janData(env), 'mcp_config.json')],
    installMarkers: (env) => [janData(env), ...(env.platform === 'darwin' ? ['/Applications/Jan.app'] : [])],
    binaries: ['jan'],
    restart: 'required', restartHint: 'Quit Jan and open it again, then use a model with tool support.',
  },
  {
    id: 'anythingllm', name: 'AnythingLLM', tier: 1, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: (engine) => ({ ...standard(engine), anythingllm: { autoStart: true, timeout: 120 } }),
    configPaths: (env) => [join(anythingLlmStorage(env), 'plugins', 'anythingllm_mcp_servers.json')],
    installMarkers: (env) => [anythingLlmStorage(env), ...(env.platform === 'darwin' ? ['/Applications/AnythingLLM.app'] : [])],
    restart: 'refresh', restartHint: 'In AnythingLLM open Agent Skills and press Refresh, then use agent mode.',
  },
  {
    id: 'kiro', name: 'Kiro', tier: 2, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: (engine) => ({ ...standard(engine), disabled: false }),
    configPaths: (env) => [join(env.home, '.kiro', 'settings', 'mcp.json')],
    installMarkers: (env) => [join(env.home, '.kiro')],
    binaries: ['kiro', 'kiro-cli'],
    restart: 'automatic', restartHint: 'Kiro reloads MCP settings when the file is saved.',
  },
  {
    id: 'kilo', name: 'Kilo Code', tier: 2, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcp'] }, entry: (engine) => ({ type: 'local', command: [engine.command, ...engine.args], enabled: true }),
    configPaths: (env) => [join(env.platform === 'win32' ? join(env.home, '.config') : env.xdgConfig, 'kilo', 'kilo.jsonc')],
    installMarkers: (env) => [join(env.platform === 'win32' ? join(env.home, '.config') : env.xdgConfig, 'kilo')],
    binaries: ['kilo'],
    restart: 'automatic', restartHint: 'Kilo Code reloads its settings on the next request.',
  },
  {
    id: 'opencode', name: 'opencode', tier: 2, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcp'] }, entry: (engine) => ({ type: 'local', command: [engine.command, ...engine.args], enabled: true }),
    configPaths: (env) => {
      const base = join(env.platform === 'win32' ? join(env.home, '.config') : env.xdgConfig, 'opencode');
      return [join(base, 'opencode.jsonc'), join(base, 'opencode.json')];
    },
    installMarkers: (env) => [join(env.platform === 'win32' ? join(env.home, '.config') : env.xdgConfig, 'opencode')],
    binaries: ['opencode'],
    restart: 'session', restartHint: 'Restart opencode (or run `opencode reload`).',
  },
  {
    id: 'warp', name: 'Warp', tier: 2, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: standard,
    configPaths: (env) => [join(env.home, '.warp', '.mcp.json')],
    installMarkers: (env) => [join(env.home, '.warp'), ...(env.platform === 'darwin' ? ['/Applications/Warp.app'] : [])],
    restart: 'automatic', restartHint: 'Warp starts Garmin automatically.',
  },
  {
    id: 'junie', name: 'JetBrains Junie', tier: 2, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: standard,
    configPaths: (env) => [join(env.home, '.junie', 'mcp', 'mcp.json')],
    installMarkers: (env) => [join(env.home, '.junie')],
    binaries: ['junie'],
    restart: 'session', restartHint: 'Start a new Junie session.',
  },
  {
    id: 'gemini-cli', name: 'Gemini CLI', tier: 2, platforms: ALL,
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: standard,
    configPaths: (env) => [join(env.env.GEMINI_CLI_HOME || join(env.home, '.gemini'), 'settings.json')],
    installMarkers: (env) => [env.env.GEMINI_CLI_HOME || join(env.home, '.gemini')],
    binaries: ['gemini'],
    restart: 'session', restartHint: 'Restart Gemini CLI in a trusted folder.',
  },
  {
    id: 'boltai', name: 'BoltAI', tier: 2, platforms: ['darwin'],
    format: { kind: 'json', keyPath: ['mcpServers'] }, entry: standard,
    configPaths: (env) => [join(env.home, '.boltai', 'mcp.json')],
    installMarkers: (env) => [join(env.home, '.boltai'), '/Applications/BoltAI.app'],
    restart: 'refresh', restartHint: 'In BoltAI choose ⋯ → Reload Configuration in the MCP settings.',
  },
];

export function clientById(id: string): ClientDefinition | undefined {
  return CLIENTS.find((client) => client.id === id);
}
