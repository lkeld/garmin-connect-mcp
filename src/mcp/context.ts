import type { McpServer, ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ShapeOutput, ZodRawShapeCompat } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { AccountService } from '../account.js';
import type { Effect } from '../garmin/catalog.js';
import { GarminNotConnectedError, type GarminClient } from '../garmin/client.js';
import type { OperationInput, OperationRunner, RunnerMode } from '../garmin/operations.js';
import type { AccountVault } from '../garmin/vault.js';
import type { AppPaths } from '../platform/paths.js';
import type { SettingsStore } from '../settings.js';
import { installedNewerVersion } from '../update/background.js';
import { VERSION } from '../version.js';
import { errorResult, textResult } from './format.js';

let restartNoticeShown = false;
let restartCheckedAt = 0;

/**
 * Once per server process: when the app updated itself in the background, this process is still the old
 * version until the AI app restarts it. Ask the assistant to tell the user (they may be using Claude remotely).
 */
export function restartNotice(now = Date.now()): string | null {
  if (restartNoticeShown || now - restartCheckedAt < 10 * 60_000) return null;
  restartCheckedAt = now;
  const installed = installedNewerVersion();
  if (!installed) return null;
  restartNoticeShown = true;
  return `Note for the user (mention it once, briefly): Garmin Connect MCP has updated itself to ${installed}, but this session still runs ${VERSION}. To finish the update, quit and reopen Claude (or the AI app) when convenient.`;
}

export type ToolContext = {
  runner: OperationRunner;
  client: GarminClient;
  settings: SettingsStore;
  account: AccountService;
  vault: AccountVault;
  paths: AppPaths;
  mode: RunnerMode;
};

export type ToolDefinition<Shape extends ZodRawShapeCompat> = {
  title: string;
  description: string;
  effect: Effect;
  input: Shape;
  /** Write tools that only add data (no overwrite) are not "destructive" for MCP clients. */
  additive?: boolean;
  idempotent?: boolean;
  /** Fail fast with sign-in instructions when no Garmin account is connected (default true). */
  requiresAccount?: boolean;
};

export type ToolRegistrar = <Shape extends ZodRawShapeCompat>(
  name: string,
  definition: ToolDefinition<Shape>,
  handler: (args: ShapeOutput<Shape>) => Promise<unknown>,
) => void;

/** Registers tools with consistent annotations, permission checks and output limits. */
export function toolRegistrar(server: McpServer, context: ToolContext): ToolRegistrar {
  return (name, definition, handler) => {
    const callback = async (args: unknown): Promise<CallToolResult> => {
      try {
        if (definition.requiresAccount !== false && !(await context.vault.hasAccount())) throw new GarminNotConnectedError();
        if (definition.effect !== 'read') await context.runner.assertAllowed(definition.effect);
        const result = await handler(args as never);
        const { maxResponseChars } = await context.settings.load();
        const output = textResult(result, maxResponseChars);
        const notice = restartNotice();
        if (notice) output.content.push({ type: 'text', text: notice });
        return output;
      } catch (error) {
        return errorResult(error);
      }
    };
    server.registerTool(name, {
      title: definition.title,
      description: definition.description,
      inputSchema: definition.input,
      annotations: {
        title: definition.title,
        readOnlyHint: definition.effect === 'read',
        destructiveHint: definition.effect === 'delete' || (definition.effect === 'write' && !definition.additive),
        idempotentHint: definition.effect === 'read' || Boolean(definition.idempotent),
        openWorldHint: true,
      },
    }, callback as unknown as ToolCallback<typeof definition.input>);
  };
}

/** Run a catalog operation and return just its data (or download info). */
export async function runData(context: ToolContext, operation: string, input: OperationInput = {}): Promise<unknown> {
  const result = await context.runner.run(operation, input);
  return result.download ?? result.data;
}

/** Run several independent reads, keeping partial results when some sections are unsupported. */
export async function gather(entries: Record<string, () => Promise<unknown>>): Promise<Record<string, unknown>> {
  const results = await Promise.all(Object.entries(entries).map(async ([key, load]) => {
    try {
      return [key, await load()] as const;
    } catch (error) {
      return [key, { unavailable: error instanceof Error ? error.message : 'Unavailable' }] as const;
    }
  }));
  return Object.fromEntries(results);
}
