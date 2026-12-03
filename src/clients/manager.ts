import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, copyFile, mkdir, readdir, readFile, rm, rmdir, stat } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { applyEdits, modify, parse, printParseErrorCode, type ParseError } from 'jsonc-parser';
import { parseDocument } from 'yaml';
import { writeFileAtomic } from '../platform/files.js';
import type { AppPaths } from '../platform/paths.js';
import { CLIENTS, clientById, clientEnvironment, type ClientDefinition, type ClientEnvironment, type EngineCommand } from './registry.js';

export type { EngineCommand } from './registry.js';

export type ClientStatus = {
  id: string;
  name: string;
  tier: 1 | 2;
  installed: boolean;
  configured: boolean;
  /** Configured and pointing at this exact engine binary. */
  upToDate: boolean;
  serverName: string | null;
  configPath: string;
  restart: ClientDefinition['restart'];
  restartHint: string;
  error: string | null;
};

export type ClientChange = ClientStatus & { changed: boolean; backupPath: string | null; method: 'file' | 'cli' };

const PREFERRED_NAMES = ['garmin', 'garmin-connect', 'garmin-connect-mcp'];
const OWN_MARKER = /garmin-connect-mcp/i;
const FORMATTING = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' } };

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

async function findBinary(name: string, env: ClientEnvironment): Promise<string | null> {
  const extra = env.platform === 'win32'
    ? [join(env.home, '.local', 'bin'), join(env.appData, 'npm'), join(env.localAppData, 'Programs')]
    : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', join(env.home, '.local', 'bin'), join(env.home, '.claude', 'local'), join(env.home, '.npm-global', 'bin'), join(env.home, '.bun', 'bin'), join(env.home, '.volta', 'bin'), join(env.home, '.cargo', 'bin')];
  const extensions = env.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const directory of [...(env.env.PATH ?? '').split(delimiter), ...extra]) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension}`);
      try {
        await access(candidate, env.platform === 'win32' ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch { /* continue */ }
    }
  }
  return null;
}

function isOurs(entry: unknown): boolean {
  return OWN_MARKER.test(JSON.stringify(entry ?? ''));
}

function sameEntry(actual: unknown, expected: unknown): boolean {
  if (!actual || typeof actual !== 'object' || !expected || typeof expected !== 'object') return false;
  const a = actual as Record<string, unknown>;
  const e = expected as Record<string, unknown>;
  const pick = (value: Record<string, unknown>) => JSON.stringify([value.command ?? value.cmd, value.args ?? null]);
  return pick(a) === pick(e);
}

type Parsed = { text: string; data: Record<string, unknown>; error: string | null };

function parseJson(text: string): Parsed {
  if (!text.trim()) return { text, data: {}, error: null };
  const errors: ParseError[] = [];
  const data = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length || !data || typeof data !== 'object' || Array.isArray(data)) {
    const first = errors[0];
    return { text, data: {}, error: `The settings file has a syntax error${first ? ` (${printParseErrorCode(first.error)} at offset ${first.offset})` : ''}; fix it in the app first` };
  }
  return { text, data: data as Record<string, unknown>, error: null };
}

function parseYaml(text: string): Parsed {
  if (!text.trim()) return { text, data: {}, error: null };
  const document = parseDocument(text);
  if (document.errors.length) return { text, data: {}, error: 'The settings file has a YAML syntax error; fix it in the app first' };
  const data = document.toJS() as unknown;
  return { text, data: data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}, error: null };
}

function at(data: Record<string, unknown>, keyPath: string[]): Record<string, unknown> {
  let node: unknown = data;
  for (const key of keyPath) node = node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined;
  return node && typeof node === 'object' && !Array.isArray(node) ? node as Record<string, unknown> : {};
}

// --- TOML (Codex) ---------------------------------------------------------------------------

type TomlSection = { name: string; start: number; end: number; body: string };

function tomlSections(text: string, table: string): TomlSection[] {
  const lines = text.split(/\r?\n/);
  const sections: TomlSection[] = [];
  const header = new RegExp(`^\\s*\\[\\s*${table}\\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\\s*\\]\\s*(?:#.*)?$`);
  for (let index = 0; index < lines.length; index += 1) {
    const match = header.exec(lines[index] ?? '');
    if (!match) continue;
    let end = index + 1;
    // A sub-table such as [mcp_servers.garmin.env] belongs to the same server.
    const name = (match[1] ?? match[2] ?? match[3]) as string;
    while (end < lines.length && (!/^\s*\[/.test(lines[end] ?? '') || new RegExp(`^\\s*\\[\\s*${table}\\.(?:"${name}"|'${name}'|${name})\\.`).test(lines[end] ?? ''))) end += 1;
    sections.push({ name, start: index, end, body: lines.slice(index + 1, end).join('\n') });
  }
  return sections;
}

/** Names defined through other TOML forms ([mcp_servers] inline tables or dotted keys); never redefine them. */
function tomlOtherNames(text: string, table: string): Set<string> {
  const names = new Set<string>();
  for (const match of text.matchAll(new RegExp(`^\\s*${table}\\.([A-Za-z0-9_-]+)\\.`, 'gm'))) names.add(match[1] as string);
  const block = new RegExp(`^\\s*\\[\\s*${table}\\s*\\]\\s*$([\\s\\S]*?)(?=^\\s*\\[|(?![\\s\\S]))`, 'm').exec(text);
  if (block) for (const match of (block[1] ?? '').matchAll(/^\s*([A-Za-z0-9_-]+)\s*=/gm)) names.add(match[1] as string);
  return names;
}

const tomlString = (value: string): string => (/['\n\r]/.test(value) ? JSON.stringify(value) : `'${value}'`);

function tomlBlock(table: string, name: string, engine: EngineCommand): string {
  return [`[${table}.${name}]`, `command = ${tomlString(engine.command)}`, `args = [${engine.args.map((arg) => JSON.stringify(arg)).join(', ')}]`].join('\n');
}

// --- Locks and backups ------------------------------------------------------------------------

/** Cline's protocol: mkdir `<file>.lock`, stale after 10 s, poll every 25 ms. */
async function withLockDirectory<T>(file: string, task: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  const deadline = Date.now() + 8_000;
  await mkdir(dirname(file), { recursive: true });
  while (true) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === 'EEXIST')) throw error;
      const info = await stat(lock).catch(() => null);
      if (info && Date.now() - info.mtimeMs > 10_000) { await rmdir(lock).catch(() => undefined); continue; }
      if (Date.now() > deadline) throw new Error('The app is busy updating its settings; try again in a moment');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  try {
    return await task();
  } finally {
    await rmdir(lock).catch(() => undefined);
  }
}

async function backup(paths: AppPaths, client: ClientDefinition, path: string): Promise<string | null> {
  if (!(await exists(path))) return null;
  await mkdir(paths.backupsDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = join(paths.backupsDir, `${client.id}-${stamp}-${path.split(/[\\/]/).pop() ?? 'config'}`);
  await copyFile(path, target);
  const old = (await readdir(paths.backupsDir)).filter((file) => file.startsWith(`${client.id}-`)).sort();
  for (const file of old.slice(0, Math.max(0, old.length - 10))) await rm(join(paths.backupsDir, file), { force: true });
  return target;
}

async function fileMode(path: string): Promise<number> {
  try { return (await stat(path)).mode & 0o777; } catch { return 0o600; }
}

function runCli(binary: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    let output = '';
    let child;
    try {
      child = spawn(binary, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve({ code: 127, output: '' });
      return;
    }
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.on('error', () => { clearTimeout(timer); resolve({ code: 127, output }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, output: output.slice(-2000) }); });
  });
}

export class ClientManager {
  private readonly env: ClientEnvironment;

  constructor(private readonly paths: AppPaths, private readonly engine: EngineCommand, environment: Partial<ClientEnvironment> = {}) {
    this.env = { ...clientEnvironment(), ...environment };
  }

  definitions(): ClientDefinition[] {
    return CLIENTS.filter((client) => client.platforms.includes(this.env.platform));
  }

  async list(): Promise<ClientStatus[]> {
    return Promise.all(this.definitions().map((client) => this.status(client)));
  }

  /** The file a client reads: an existing file wins, then an existing folder (never create MSIX folders), then the default. */
  async configPath(client: ClientDefinition): Promise<string> {
    const candidates = client.configPaths(this.env);
    for (const candidate of candidates) if (await exists(candidate)) return candidate;
    for (const candidate of candidates) if (await exists(dirname(candidate))) return candidate;
    return candidates[candidates.length - 1] as string;
  }

  private async read(client: ClientDefinition, path: string): Promise<Parsed> {
    let text = '';
    try { text = await readFile(path, 'utf8'); } catch { return { text: '', data: {}, error: null }; }
    if (client.format.kind === 'yaml') return parseYaml(text);
    if (client.format.kind === 'json') return parseJson(text);
    return { text, data: {}, error: null };
  }

  async status(client: ClientDefinition): Promise<ClientStatus> {
    const configPath = await this.configPath(client);
    let installed = false;
    for (const marker of client.installMarkers(this.env)) if (await exists(marker)) { installed = true; break; }
    if (!installed) for (const binary of client.binaries ?? []) if (await findBinary(binary, this.env)) { installed = true; break; }
    const base = { id: client.id, name: client.name, tier: client.tier, installed, configPath, restart: client.restart, restartHint: client.restartHint };
    const expected = client.entry(this.engine);
    if (client.format.kind === 'toml') {
      let text = '';
      try { text = await readFile(configPath, 'utf8'); } catch { /* not configured */ }
      const ours = tomlSections(text, client.format.table).find((section) => OWN_MARKER.test(section.body));
      const current = ours ? ours.body.includes(tomlString(this.engine.command)) || ours.body.includes(JSON.stringify(this.engine.command)) : false;
      return { ...base, configured: Boolean(ours), upToDate: current, serverName: ours?.name ?? null, error: null };
    }
    const parsed = await this.read(client, configPath);
    if (parsed.error) return { ...base, configured: false, upToDate: false, serverName: null, error: parsed.error };
    const entries = at(parsed.data, client.format.keyPath);
    const name = Object.keys(entries).find((key) => isOurs(entries[key])) ?? null;
    return { ...base, configured: Boolean(name), upToDate: Boolean(name && sameEntry(entries[name], expected)), serverName: name, error: null };
  }

  async connect(id: string): Promise<ClientChange> {
    const client = this.require(id);
    const before = await this.status(client);
    if (before.error) throw new Error(`${client.name}: ${before.error} (${before.configPath})`);
    if (before.upToDate) return { ...before, changed: false, backupPath: null, method: 'file' };
    const name = before.serverName ?? await this.freeName(client, before.configPath);
    if (client.cli && this.env.env.GARMIN_MCP_NO_CLIENT_CLI !== '1') {
      const binary = await findBinary(client.cli.binary, this.env);
      // npm's Windows .cmd shims would need cmd.exe quoting; use the file instead.
      if (binary && !(this.env.platform === 'win32' && /\.(cmd|bat)$/i.test(binary))) {
        const env = { ...this.env.env, ...(client.cli.env ?? {}) };
        await runCli(binary, client.cli.remove(name), env);
        const result = await runCli(binary, client.cli.add(name, this.engine), env);
        const after = await this.status(client);
        if (result.code === 0 && after.configured) return { ...after, changed: true, backupPath: null, method: 'cli' };
      }
    }
    const backupPath = await backup(this.paths, client, before.configPath);
    const write = async () => this.writeEntry(client, before.configPath, name, client.entry(this.engine));
    if (client.lockDirectory) await withLockDirectory(before.configPath, write); else await write();
    const after = await this.status(client);
    if (!after.configured) throw new Error(`${client.name}: the settings were written but could not be read back from ${before.configPath}`);
    return { ...after, changed: true, backupPath, method: 'file' };
  }

  async disconnect(id: string): Promise<ClientChange> {
    const client = this.require(id);
    const before = await this.status(client);
    if (!before.configured || !before.serverName) return { ...before, changed: false, backupPath: null, method: 'file' };
    const name = before.serverName;
    if (client.cli && this.env.env.GARMIN_MCP_NO_CLIENT_CLI !== '1') {
      const binary = await findBinary(client.cli.binary, this.env);
      if (binary && !(this.env.platform === 'win32' && /\.(cmd|bat)$/i.test(binary))) {
        await runCli(binary, client.cli.remove(name), { ...this.env.env, ...(client.cli.env ?? {}) });
        const after = await this.status(client);
        if (!after.configured) return { ...after, changed: true, backupPath: null, method: 'cli' };
      }
    }
    const backupPath = await backup(this.paths, client, before.configPath);
    const write = async () => this.writeEntry(client, before.configPath, name, undefined);
    if (client.lockDirectory) await withLockDirectory(before.configPath, write); else await write();
    return { ...(await this.status(client)), changed: true, backupPath, method: 'file' };
  }

  /** Re-point existing Garmin entries at this engine (after the app moved or updated). */
  async repair(): Promise<ClientChange[]> {
    const changes: ClientChange[] = [];
    for (const status of await this.list()) {
      if (status.configured && !status.upToDate && !status.error) {
        try { changes.push(await this.connect(status.id)); } catch { /* report on the next explicit connect */ }
      }
    }
    return changes;
  }

  /** Copy-paste configuration for apps without automatic setup. */
  manualConfig(): Record<string, unknown> {
    return { mcpServers: { garmin: { command: this.engine.command, args: this.engine.args } } };
  }

  private async freeName(client: ClientDefinition, path: string): Promise<string> {
    let taken = new Set<string>();
    if (client.format.kind === 'toml') {
      let text = '';
      try { text = await readFile(path, 'utf8'); } catch { /* empty */ }
      taken = new Set([...tomlSections(text, client.format.table).map((section) => section.name), ...tomlOtherNames(text, client.format.table)]);
    } else {
      taken = new Set(Object.keys(at((await this.read(client, path)).data, client.format.keyPath)));
    }
    return PREFERRED_NAMES.find((candidate) => !taken.has(candidate)) ?? `garmin-${Date.now()}`;
  }

  private async writeEntry(client: ClientDefinition, path: string, name: string, entry: unknown): Promise<void> {
    const mode = await fileMode(path);
    let text = '';
    try { text = await readFile(path, 'utf8'); } catch { /* new file */ }
    let next: string;
    if (client.format.kind === 'toml') {
      const lines = text.split(/\r?\n/);
      const section = tomlSections(text, client.format.table).find((candidate) => candidate.name === name);
      if (entry === undefined) {
        if (!section) return;
        lines.splice(section.start, section.end - section.start);
        next = lines.join('\n');
      } else if (section) {
        lines.splice(section.start, section.end - section.start, ...tomlBlock(client.format.table, name, this.engine).split('\n'), '');
        next = lines.join('\n');
      } else {
        next = `${text.replace(/\s*$/, '')}${text.trim() ? '\n\n' : ''}${tomlBlock(client.format.table, name, this.engine)}\n`;
      }
      next = `${next.replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '')}\n`;
    } else if (client.format.kind === 'yaml') {
      const document = parseDocument(text.trim() ? text : '{}');
      if (entry === undefined) document.deleteIn([...client.format.keyPath, name]);
      else document.setIn([...client.format.keyPath, name], entry);
      next = String(document);
    } else {
      const source = text.trim() ? text : '{}';
      next = `${applyEdits(source, modify(source, [...client.format.keyPath, name], entry, FORMATTING)).replace(/\s*$/, '')}\n`;
    }
    await writeFileAtomic(path, next, mode);
  }

  private require(id: string): ClientDefinition {
    const client = clientById(id);
    if (!client || !client.platforms.includes(this.env.platform)) throw new Error(`Unknown AI app "${id}". Known: ${this.definitions().map((entry) => entry.id).join(', ')}`);
    return client;
  }
}
