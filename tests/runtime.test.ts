import { describe, expect, it } from 'vitest';
import { isCompiledBinary } from '../src/runtime.js';

describe('compiled binary detection', () => {
  it('recognises Bun standalone executables on every platform', () => {
    expect(isCompiledBinary('/$bunfs/root/garmin-connect-mcp')).toBe(true);
    expect(isCompiledBinary('B:/~BUN/root/garmin-connect-mcp.exe')).toBe(true);
    expect(isCompiledBinary('B:\\~BUN\\root\\garmin-connect-mcp.exe')).toBe(true);
  });

  it('does not mistake source or npm installs for compiled binaries', () => {
    expect(isCompiledBinary('/Users/me/garmin-connect-mcp/src/bin.ts')).toBe(false);
    expect(isCompiledBinary('C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\garmin-connect-mcp\\dist\\src\\bin.js')).toBe(false);
    expect(isCompiledBinary('')).toBe(false);
  });
});

describe('Windows DPAPI helper environment', () => {
  it('drops an inherited PowerShell 7 module path and passes the value', async () => {
    const { dpapiEnv } = await import('../src/platform/secrets.js');
    const env = dpapiEnv('secret-value', { PATH: 'C:\\Windows', PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules', psmodulepath: 'x' });
    expect(env.PATH).toBe('C:\\Windows');
    expect(Object.keys(env).some((name) => name.toLowerCase() === 'psmodulepath')).toBe(false);
    expect(env.GARMIN_MCP_DPAPI_IN).toBe('secret-value');
  });
});
