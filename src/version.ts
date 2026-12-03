import pkg from '../package.json' with { type: 'json' };

export const VERSION: string = pkg.version;
export const APP_NAME = 'Garmin Connect MCP';
export const SERVER_NAME = 'garmin-connect-mcp';
