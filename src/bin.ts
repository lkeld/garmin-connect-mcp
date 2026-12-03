#!/usr/bin/env node
import { main } from './cli.js';

main().then((code) => {
  if (code >= 0) process.exitCode = code;
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = 1;
});
