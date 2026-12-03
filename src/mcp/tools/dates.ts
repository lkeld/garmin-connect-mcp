import { z } from 'zod';
import { shiftDate } from '../../garmin/operations.js';

export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export function daysBetween(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
}

/** Resolve an inclusive date range, defaulting to the last `defaultDays` days ending today. */
export async function resolveRange(today: () => Promise<string>, startDate?: string, endDate?: string, defaultDays = 7, maxDays = 366): Promise<{ start: string; end: string }> {
  const end = endDate ?? (startDate ? shiftDate(startDate, defaultDays - 1) : await today());
  const start = startDate ?? shiftDate(end, -(defaultDays - 1));
  shiftDate(start, 0);
  shiftDate(end, 0);
  const span = daysBetween(start, end);
  if (span < 0) throw new Error('startDate must be on or before endDate');
  if (span + 1 > maxDays) throw new Error(`Date ranges are limited to ${maxDays} days for this request; split it into smaller ranges`);
  return { start, end };
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function seriesStats(values: unknown[]): Record<string, unknown> {
  const numbers: number[] = [];
  for (const item of values) {
    if (isNumber(item)) numbers.push(item);
    else if (Array.isArray(item)) {
      const value = item.find((entry, index) => index > 0 && isNumber(entry) && Math.abs(entry) < 1e11);
      if (isNumber(value) && value >= 0) numbers.push(value);
    } else if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      const value = record.value ?? record.activityLevel ?? record.heartRate ?? record.bodyBatteryLevel;
      if (isNumber(value) && value >= 0) numbers.push(value);
    }
  }
  if (!numbers.length) return { samples: values.length };
  const sum = numbers.reduce((total, value) => total + value, 0);
  return { samples: values.length, min: Math.min(...numbers), max: Math.max(...numbers), avg: Math.round((sum / numbers.length) * 10) / 10 };
}

/**
 * Replace long time series (heart rate every 2 minutes, sleep movement, stress samples...)
 * with compact statistics. Lists of records such as activities are kept but capped.
 */
export function trimSeries(value: unknown, maxItems = 40, depth = 0): unknown {
  if (depth > 40) return value;
  if (Array.isArray(value)) {
    const looksLikeSeries = value.length > maxItems && value.every((item) => isNumber(item) || Array.isArray(item) || (item && typeof item === 'object' && Object.keys(item as object).length <= 4));
    if (looksLikeSeries) return { timeSeriesOmitted: true, ...seriesStats(value) };
    const capped = value.length > 400 ? value.slice(0, 400) : value;
    const mapped = capped.map((item) => trimSeries(item, maxItems, depth + 1));
    return value.length > 400 ? [...mapped, { truncated: `${value.length - 400} more items omitted` }] : mapped;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, trimSeries(entry, maxItems, depth + 1)]));
  }
  return value;
}
