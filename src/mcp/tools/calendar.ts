import { z } from 'zod';
import { runData, type ToolContext, type ToolRegistrar } from '../context.js';
import { dateSchema, resolveRange } from './dates.js';

type AnyRecord = Record<string, unknown>;
const record = (value: unknown): AnyRecord => (value && typeof value === 'object' && !Array.isArray(value) ? value as AnyRecord : {});

function itemDate(item: AnyRecord): string | undefined {
  const value = item.date ?? item.calendarDate ?? item.startTimestampLocal ?? item.startDate;
  return typeof value === 'string' ? value.slice(0, 10) : undefined;
}

export function registerCalendarTools(tool: ToolRegistrar, context: ToolContext): void {
  tool('garmin_get_calendar', {
    title: 'Training calendar',
    description: 'What is on the Garmin calendar between two dates: scheduled workouts (including Garmin Coach and training plan sessions), completed activities, races/events and notes. Defaults to the next 14 days. Use the scheduledWorkoutId/workoutId values with the workout tools.',
    effect: 'read',
    input: {
      startDate: dateSchema.optional(),
      endDate: dateSchema.optional(),
      types: z.array(z.enum(['workout', 'activity', 'event', 'note', 'race', 'other'])).optional().describe('Only these item types'),
    },
  }, async ({ startDate, endDate, types }) => {
    const today = await context.client.today();
    const { start, end } = await resolveRange(async () => today, startDate ?? (endDate ? undefined : today), endDate, 14, 186);
    const months: { year: number; month: number }[] = [];
    for (let year = Number(start.slice(0, 4)), month = Number(start.slice(5, 7)); year < Number(end.slice(0, 4)) || (year === Number(end.slice(0, 4)) && month <= Number(end.slice(5, 7)));) {
      months.push({ year, month });
      month += 1;
      if (month > 12) { month = 1; year += 1; }
    }
    const pages = await Promise.all(months.map(({ year, month }) => runData(context, 'get_scheduled_workouts', { params: { year, month } })));
    const seen = new Set<string>();
    const items: AnyRecord[] = [];
    for (const page of pages) {
      for (const raw of Array.isArray(record(page).calendarItems) ? record(page).calendarItems as unknown[] : []) {
        const item = record(raw);
        const date = itemDate(item);
        if (!date || date < start || date > end) continue;
        const kind = String(item.itemType ?? 'other').toLowerCase();
        const normalized = ['workout', 'activity', 'event', 'note', 'race'].includes(kind) ? kind : 'other';
        if (types && !types.includes(normalized as never)) continue;
        const key = `${kind}:${String(item.id ?? item.activityId ?? item.workoutId ?? JSON.stringify(item))}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ ...item, date, itemType: kind });
      }
    }
    items.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    return { startDate: start, endDate: end, count: items.length, items };
  });
}
