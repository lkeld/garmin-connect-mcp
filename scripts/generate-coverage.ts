// Regenerate docs/API_COVERAGE.md from the operation catalog: `npx tsx scripts/generate-coverage.ts`
import { writeFileSync } from 'node:fs';
import { CATEGORIES, ENDPOINTS } from '../src/garmin/catalog.js';
import { COMPOSITES } from '../src/garmin/composites.js';

const count = (filter: (e: (typeof ENDPOINTS)[number]) => boolean) => ENDPOINTS.filter(filter).length;
const lines = [
  '# Garmin Connect operation catalog',
  '',
  'Generated from `src/garmin/catalog.ts` by `scripts/generate-coverage.ts`. AI apps reach every operation through `garmin_find_operations`, `garmin_describe_operation` and `garmin_read` / `garmin_write` / `garmin_delete` / `garmin_download`; the most common tasks also have dedicated tools.',
  '',
  `**${ENDPOINTS.length} operations** — ${count((e) => e.effect === 'read')} read, ${count((e) => e.effect === 'write')} write, ${count((e) => e.effect === 'delete')} delete; ${Object.keys(COMPOSITES).length} with multi-request or body-shaping logic ("composite"). Verification: \`yes\` = observed working by the reference library, \`web-app\` = taken from Garmin's own Connect web app code, \`not-documented\`/\`no\` = implemented from source without a recorded live check. Garmin's private API can change, and some features need a compatible device or Garmin Connect+.`,
  '',
  'Sources: cyberjunky/python-garminconnect (MIT), bpauli/gccli, Taxuspt/garmin_mcp, DynamicsNinja/garminconnect-js and the Garmin Connect web app 5.31 (public JavaScript).',
  '',
];
for (const category of CATEGORIES) {
  const items = ENDPOINTS.filter((e) => e.category === category);
  if (!items.length) continue;
  lines.push(`## ${category} (${items.length})`, '', '| Operation | What it does | Effect | Method | Path | Verified |', '|---|---|---|---|---|---|');
  for (const e of items) lines.push(`| \`${e.id}\`${COMPOSITES[e.id] ? ' ★' : ''} | ${e.title} | ${e.effect} | ${e.method} | \`${e.path}\` | ${e.verified} |`);
  lines.push('');
}
lines.push('★ = composite operation (friendly arguments; see `garmin_describe_operation`).', '');
writeFileSync(new URL('../docs/API_COVERAGE.md', import.meta.url), lines.join('\n'));
console.log(`docs/API_COVERAGE.md: ${ENDPOINTS.length} operations`);
