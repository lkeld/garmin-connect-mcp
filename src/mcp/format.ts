import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ZodError } from 'zod';
import { GarminApiError, GarminNotConnectedError } from '../garmin/client.js';
import { GarminAuthError } from '../garmin/sso.js';
import { PermissionError } from '../garmin/operations.js';
import { VaultError } from '../garmin/vault.js';

/** Remove null/undefined values (Garmin responses are full of them) to save tokens. */
export function compact(value: unknown, depth = 0): unknown {
  if (depth > 60) return value;
  if (Array.isArray(value)) return value.map((item) => compact(item, depth + 1));
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === null || entry === undefined) continue;
      output[key] = compact(entry, depth + 1);
    }
    return output;
  }
  return value;
}

export function toText(value: unknown, maximum: number): string {
  let text = typeof value === 'string' ? value : JSON.stringify(compact(value));
  if (text === undefined) text = 'null';
  if (text.length > maximum) {
    const notice = `[Truncated: the full result was ${text.length.toLocaleString('en-US')} characters. Narrow the date range, request fewer items, or use "fields" to select top-level keys.]\n`;
    text = notice + text.slice(0, Math.max(0, maximum - notice.length));
  }
  return text;
}

export function textResult(value: unknown, maximum: number): CallToolResult {
  return { content: [{ type: 'text', text: toText(value, maximum) }] };
}

export function errorMessage(error: unknown): string {
  if (error instanceof GarminNotConnectedError || error instanceof PermissionError || error instanceof VaultError) return error.message;
  if (error instanceof GarminAuthError) {
    return error.code === 'reauth_required'
      ? 'Your Garmin sign-in has expired. Ask the user to open the Garmin Connect MCP app and sign in again.'
      : `Garmin sign-in problem: ${error.message}`;
  }
  if (error instanceof GarminApiError) {
    if (error.code === 'reauth_required') return 'Garmin rejected the saved sign-in. Ask the user to open the Garmin Connect MCP app and sign in again.';
    return error.message;
  }
  if (error instanceof ZodError) {
    return `Invalid input: ${error.issues.slice(0, 8).map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ')}`;
  }
  if (error instanceof Error) return error.message;
  return 'The Garmin request failed';
}

export function errorResult(error: unknown): CallToolResult {
  return { content: [{ type: 'text', text: `Error: ${errorMessage(error)}` }], isError: true };
}
