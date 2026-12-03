import { join } from 'node:path';
import { readJsonFile, writeJsonFile } from '../platform/files.js';
import type { AppPaths } from '../platform/paths.js';
import { upstreamFetchUrl } from './upstream.js';

/** Garmin publishes one exercise catalog per workout family (no sign-in needed). */
export type CatalogKind = 'Exercises' | 'Yoga' | 'Pilates' | 'Mobility';

export function catalogForSport(sport: string): CatalogKind {
  if (sport === 'yoga') return 'Yoga';
  if (sport === 'pilates') return 'Pilates';
  if (sport === 'mobility') return 'Mobility';
  return 'Exercises';
}

type CatalogFile = { categories?: Record<string, { exercises?: Record<string, { isBodyWeight?: boolean; counterpart?: string; primaryMuscles?: string[] }> }> };
type CacheEntry<T> = { fetchedAt: string; data: T };

export type ExerciseEntry = { category: string; exerciseName: string; displayName: string; isBodyWeight?: boolean; muscles?: string[] };

const TTL_MS = 7 * 24 * 60 * 60_000;
const normalizeKey = (value: string): string => value.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const words = (value: string): string[] => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

export class ExerciseCatalogError extends Error {
  constructor(message: string, readonly suggestions: ExerciseEntry[] = []) {
    super(message);
    this.name = 'ExerciseCatalogError';
  }
}

/** Loads Garmin's public exercise catalogs (cached for a week) to validate and resolve exercise names. */
export class ExerciseCatalog {
  private readonly memory = new Map<string, Promise<ExerciseEntry[]>>();
  private namesPromise: Promise<Record<string, string>> | null = null;

  constructor(private readonly paths: AppPaths, private readonly fetcher: typeof fetch = fetch) {}

  private async cached<T>(name: string, url: string, parse: (text: string) => T): Promise<T> {
    const file = join(this.paths.dataDir, 'cache', `${name}.json`);
    const cached = await readJsonFile<CacheEntry<T>>(file);
    if (cached && Date.now() - Date.parse(cached.fetchedAt) < TTL_MS) return cached.data;
    try {
      const response = await this.fetcher(upstreamFetchUrl(url), { headers: { Accept: 'application/json,text/plain,*/*' }, signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = parse(await response.text());
      await writeJsonFile(file, { fetchedAt: new Date().toISOString(), data } satisfies CacheEntry<T>, 0o644).catch(() => undefined);
      return data;
    } catch (error) {
      if (cached) return cached.data;
      throw new ExerciseCatalogError(`Could not load Garmin's exercise list (${error instanceof Error ? error.message : 'offline'}). Use exact keys like "BENCH_PRESS/BARBELL_BENCH_PRESS".`);
    }
  }

  private displayNames(): Promise<Record<string, string>> {
    this.namesPromise ??= this.cached('exercise-names', 'https://connect.garmin.com/web-translations/exercise_types/exercise_types.properties', (text) => {
      const names: Record<string, string> = {};
      for (const line of text.split(/\r?\n/)) {
        const index = line.indexOf('=');
        if (index > 0 && !line.startsWith('#')) names[line.slice(0, index).trim()] = line.slice(index + 1).trim();
      }
      return names;
    }).catch(() => ({}));
    return this.namesPromise;
  }

  async entries(kind: CatalogKind): Promise<ExerciseEntry[]> {
    let promise = this.memory.get(kind);
    if (!promise) {
      promise = (async () => {
        const [catalog, names] = await Promise.all([
          this.cached(`exercises-${kind}`, `https://connect.garmin.com/web-data/exercises/${kind}.json`, (text) => JSON.parse(text) as CatalogFile),
          this.displayNames(),
        ]);
        const entries: ExerciseEntry[] = [];
        for (const [category, value] of Object.entries(catalog.categories ?? {})) {
          for (const [exerciseName, details] of Object.entries(value.exercises ?? {})) {
            const displayName = names[`${category}_${exerciseName}`] ?? names[`exercise_type_${exerciseName}`] ?? exerciseName.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
            entries.push({ category, exerciseName, displayName, ...(details.isBodyWeight ? { isBodyWeight: true } : {}), ...(details.primaryMuscles?.length ? { muscles: details.primaryMuscles } : {}) });
          }
        }
        if (!entries.length) throw new ExerciseCatalogError('Garmin returned an empty exercise list');
        return entries;
      })();
      this.memory.set(kind, promise);
      promise.catch(() => this.memory.delete(kind));
    }
    return promise;
  }

  async categories(kind: CatalogKind): Promise<string[]> {
    return [...new Set((await this.entries(kind)).map((entry) => entry.category))].sort();
  }

  async search(query: string, kind: CatalogKind, limit = 15): Promise<ExerciseEntry[]> {
    const entries = await this.entries(kind);
    const terms = words(query);
    if (!terms.length) return entries.slice(0, limit);
    const scored = entries.map((entry) => {
      const haystack = `${entry.displayName} ${entry.exerciseName.replace(/_/g, ' ')} ${entry.category.replace(/_/g, ' ')}`.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (haystack.includes(term)) score += term.length > 3 ? 2 : 1;
        else if (term.endsWith('s') && haystack.includes(term.slice(0, -1))) score += 1;
      }
      if (entry.displayName.toLowerCase() === query.toLowerCase().trim()) score += 10;
      return { entry, score: score - entry.displayName.length / 200 };
    }).filter((item) => item.score >= Math.max(1, terms.length - 0.5));
    return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((item) => item.entry);
  }

  /**
   * Resolve "CATEGORY/EXERCISE", an exercise key, or a display name ("barbell bench press")
   * to Garmin's exact keys. Garmin silently stores unknown names as "", so we never guess blindly.
   */
  async resolve(input: string, kind: CatalogKind): Promise<ExerciseEntry> {
    const raw = input.trim();
    if (!raw) throw new ExerciseCatalogError('Exercise name is empty');
    let entries: ExerciseEntry[];
    try {
      entries = await this.entries(kind);
    } catch (error) {
      if (raw.includes('/')) {
        const [category, exerciseName] = raw.split('/').map(normalizeKey) as [string, string];
        return { category, exerciseName, displayName: raw };
      }
      throw error;
    }
    if (raw.includes('/')) {
      const [categoryPart, namePart] = raw.split('/', 2) as [string, string];
      const category = normalizeKey(categoryPart);
      const exerciseName = namePart ? normalizeKey(namePart) : '';
      const exact = entries.find((entry) => entry.category === category && (entry.exerciseName === exerciseName || entry.exerciseName === `_${exerciseName}`));
      if (exact) return exact;
      if (!exerciseName && entries.some((entry) => entry.category === category)) return { category, exerciseName: '', displayName: category };
      const suggestions = await this.search(`${categoryPart} ${namePart ?? ''}`, kind, 5);
      throw new ExerciseCatalogError(`"${raw}" is not in Garmin's ${kind === 'Exercises' ? 'exercise' : kind.toLowerCase()} list.`, suggestions);
    }
    const key = normalizeKey(raw);
    const byKey = entries.filter((entry) => entry.exerciseName === key || entry.exerciseName === `_${key}`);
    if (byKey.length === 1) return byKey[0] as ExerciseEntry;
    if (byKey.length > 1) return byKey.find((entry) => entry.category === key) ?? byKey[0] as ExerciseEntry;
    const byName = entries.filter((entry) => entry.displayName.toLowerCase() === raw.toLowerCase());
    if (byName.length) return byName[0] as ExerciseEntry;
    const suggestions = await this.search(raw, kind, 5);
    const best = suggestions[0];
    if (best && suggestions.length === 1) return best;
    throw new ExerciseCatalogError(`Couldn't match "${raw}" to a Garmin ${kind === 'Exercises' ? 'exercise' : kind.toLowerCase()} exactly.`, suggestions);
  }
}
