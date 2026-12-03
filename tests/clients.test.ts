import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { ClientManager } from '../src/clients/manager.js';
import { clientById, clientEnvironment } from '../src/clients/registry.js';
import { tempPaths } from './helpers/fakes.js';

const engine = { command: '/Applications/Garmin Connect MCP.app/Contents/MacOS/garmin-connect-mcp', args: ['serve'] };

async function sandbox(platform: NodeJS.Platform = 'darwin') {
  const home = await mkdtemp(join(tmpdir(), 'garmin-clients-'));
  const env = { PATH: '', GARMIN_MCP_NO_CLIENT_CLI: '1', APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') } as NodeJS.ProcessEnv;
  const environment = clientEnvironment(env, platform, home);
  const manager = new ClientManager(await tempPaths(), engine, environment);
  return { home, manager, environment };
}

const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8')) as Record<string, any>;

describe('AI app connections', () => {
  it('adds Garmin to Claude Desktop without disturbing other servers or settings, then removes only Garmin', async () => {
    const { home, manager } = await sandbox();
    const file = join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, JSON.stringify({ mcpServers: { files: { command: 'npx', args: ['fs'] } }, chromiumFlags: ['--x'] }, null, 2));
    expect(await manager.status(clientById('claude-desktop')!)).toMatchObject({ installed: true, configured: false });
    const change = await manager.connect('claude-desktop');
    expect(change).toMatchObject({ changed: true, configured: true, upToDate: true, serverName: 'garmin', method: 'file' });
    const config = await readJson(file);
    expect(config.mcpServers.garmin).toEqual({ command: engine.command, args: ['serve'] });
    expect(config.mcpServers.files).toEqual({ command: 'npx', args: ['fs'] });
    expect(config.chromiumFlags).toEqual(['--x']);
    expect(change.backupPath).toBeTruthy();
    expect((await manager.connect('claude-desktop')).changed).toBe(false);
    await manager.disconnect('claude-desktop');
    expect((await readJson(file)).mcpServers).toEqual({ files: { command: 'npx', args: ['fs'] } });
  });

  it('never takes over another tool already named "garmin"', async () => {
    const { home, manager } = await sandbox();
    const file = join(home, '.cursor', 'mcp.json');
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, JSON.stringify({ mcpServers: { garmin: { command: 'uvx', args: ['garmin-mcp'] } } }));
    const change = await manager.connect('cursor');
    expect(change.serverName).toBe('garmin-connect');
    const config = await readJson(file);
    expect(config.mcpServers.garmin).toEqual({ command: 'uvx', args: ['garmin-mcp'] });
    expect(config.mcpServers['garmin-connect'].command).toBe(engine.command);
  });

  it('writes the new VS Code Copilot file and keeps JSONC comments in Zed', async () => {
    const { home, manager } = await sandbox();
    await mkdir(join(home, '.copilot'), { recursive: true });
    await manager.connect('vscode');
    expect((await readJson(join(home, '.copilot', 'mcp-config.json'))).mcpServers.garmin).toEqual({ type: 'stdio', command: engine.command, args: ['serve'], tools: ['*'] });
    const zed = join(home, '.config', 'zed', 'settings.json');
    await mkdir(join(zed, '..'), { recursive: true });
    await writeFile(zed, '// my settings\n{\n  "theme": "One Dark", // keep me\n  "vim_mode": true,\n}\n');
    await manager.connect('zed');
    const text = await readFile(zed, 'utf8');
    expect(text).toContain('// my settings');
    expect(text).toContain('// keep me');
    expect(text).toContain('"context_servers"');
  });

  it('edits Codex/ChatGPT TOML in place, including env sub-tables, and avoids names defined other ways', async () => {
    const { home, manager } = await sandbox();
    const file = join(home, '.codex', 'config.toml');
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "x"\n');
    await manager.connect('chatgpt-codex');
    let text = await readFile(file, 'utf8');
    expect(text).toContain(`[mcp_servers.garmin]\ncommand = '${engine.command}'\nargs = ["serve"]`);
    expect(text).toContain('[mcp_servers.other]');
    expect(text).toContain('model = "gpt-5"');
    // A user-added env sub-table stays attached to our server and is replaced with it on update.
    await writeFile(file, `${text}\n[mcp_servers.garmin.env]\nFOO = "1"\n`);
    const moved = new ClientManager(await tempPaths(), { command: '/new/garmin-connect-mcp', args: ['serve'] }, clientEnvironment({ PATH: '', GARMIN_MCP_NO_CLIENT_CLI: '1' }, 'darwin', home));
    expect(await moved.repair()).toHaveLength(1);
    text = await readFile(file, 'utf8');
    expect(text.match(/\[mcp_servers\.garmin\]/g)).toHaveLength(1);
    expect(text).toContain("command = '/new/garmin-connect-mcp'");
    expect(text).not.toContain('FOO');
    await moved.disconnect('chatgpt-codex');
    expect(await readFile(file, 'utf8')).not.toContain('garmin');

    await writeFile(file, '[mcp_servers]\ngarmin = { command = "elsewhere" }\n');
    expect((await manager.connect('chatgpt-codex')).serverName).toBe('garmin-connect');
  });

  it('adds a Goose extension through a real YAML editor', async () => {
    const { home, manager } = await sandbox();
    const file = join(home, '.config', 'goose', 'config.yaml');
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, 'GOOSE_PROVIDER: anthropic\nextensions:\n  developer:\n    enabled: true\n    type: builtin\n    name: developer\n');
    await manager.connect('goose');
    const data = parseDocument(await readFile(file, 'utf8')).toJS() as Record<string, any>;
    expect(data.GOOSE_PROVIDER).toBe('anthropic');
    expect(data.extensions.developer.type).toBe('builtin');
    expect(data.extensions.garmin).toMatchObject({ enabled: true, type: 'stdio', cmd: engine.command, args: ['serve'], timeout: 300 });
    await manager.disconnect('goose');
    expect((parseDocument(await readFile(file, 'utf8')).toJS() as Record<string, any>).extensions.garmin).toBeUndefined();
  });

  it('waits for Cline\'s lock directory and clears stale locks', async () => {
    const { home, manager } = await sandbox();
    const file = join(home, '.cline', 'data', 'settings', 'cline_mcp_settings.json');
    await mkdir(`${file}.lock`, { recursive: true });
    const old = new Date(Date.now() - 60_000);
    const { utimes } = await import('node:fs/promises');
    await utimes(`${file}.lock`, old, old);
    await manager.connect('cline');
    expect((await readJson(file)).mcpServers.garmin).toMatchObject({ type: 'stdio', disabled: false, autoApprove: [], timeout: 60 });
    await expect(stat(`${file}.lock`)).rejects.toThrow();
  });

  it('finds Claude Desktop\'s Windows config across the 2026 storage moves and never creates MSIX folders', async () => {
    const { home, manager } = await sandbox('win32');
    const client = clientById('claude-desktop')!;
    const roaming = join(home, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json');
    expect(await manager.configPath(client)).toBe(roaming);
    const claudeData = join(home, 'AppData', 'Local', 'Claude-Data', 'claude_pzs8sxrjxfjjc');
    await mkdir(claudeData, { recursive: true });
    expect(await manager.configPath(client)).toBe(join(claudeData, 'claude_desktop_config.json'));
    const virtualized = join(home, 'AppData', 'Local', 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude');
    await mkdir(virtualized, { recursive: true });
    await writeFile(join(virtualized, 'claude_desktop_config.json'), '{}');
    expect(await manager.configPath(client)).toBe(join(virtualized, 'claude_desktop_config.json'));
    await manager.connect('claude-desktop');
    expect(await readdir(join(home, 'AppData', 'Local', 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming'))).toEqual(['Claude']);
  });

  it('reports a broken settings file instead of overwriting it', async () => {
    const { home, manager } = await sandbox();
    const file = join(home, '.lmstudio', 'mcp.json');
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, '{ "mcpServers": { oops ');
    expect((await manager.status(clientById('lm-studio')!)).error).toMatch(/syntax error/);
    await expect(manager.connect('lm-studio')).rejects.toThrow(/syntax error/);
    expect(await readFile(file, 'utf8')).toBe('{ "mcpServers": { oops ');
  });

  it('lists only clients for the current platform', async () => {
    const { manager } = await sandbox('linux');
    const ids = (await manager.list()).map((client) => client.id);
    expect(ids).toContain('claude-desktop');
    expect(ids).not.toContain('boltai');
  });
});
