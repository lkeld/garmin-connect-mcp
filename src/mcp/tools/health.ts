import { z } from 'zod';
import { shiftDate } from '../../garmin/operations.js';
import { gather, runData, type ToolContext, type ToolRegistrar } from '../context.js';
import { dateSchema, resolveRange, trimSeries } from './dates.js';

const detail = z.enum(['summary', 'full']).default('summary').describe('"summary" condenses long time series to min/max/avg; "full" returns everything');

export const HEALTH_METRICS = [
  'daily_summary', 'steps', 'heart_rate', 'resting_heart_rate', 'hrv', 'stress', 'body_battery', 'spo2', 'respiration',
  'intensity_minutes', 'floors', 'calories', 'hydration', 'weight', 'body_composition', 'blood_pressure', 'vo2max',
  'fitness_age', 'lifestyle_logging', 'naps',
] as const;

type Metric = (typeof HEALTH_METRICS)[number];

export function registerHealthTools(tool: ToolRegistrar, context: ToolContext): void {
  const today = () => context.client.today();
  const shape = (value: unknown, level: 'summary' | 'full') => (level === 'full' ? value : trimSeries(value));

  tool('garmin_daily_overview', {
    title: 'Daily health overview',
    description: 'One call for a day\'s key numbers: steps, calories, resting heart rate, stress, Body Battery, sleep and sleep score, HRV status, training readiness and training status. Sections the user\'s device does not support are reported as unavailable. Defaults to today in the user\'s Garmin timezone.',
    effect: 'read',
    input: { date: dateSchema.optional(), detail },
  }, async ({ date, detail: level }) => {
    const day = date ?? await today();
    const sections = await gather({
      summary: () => runData(context, 'get_user_summary', { params: { calendarDate: day } }),
      sleep: () => runData(context, 'get_daily_sleep', { params: { date: day } }),
      hrv: () => runData(context, 'get_hrv_data', { params: { date: day } }),
      bodyBattery: () => runData(context, 'get_body_battery', { params: { startDate: day, endDate: day } }),
      trainingReadiness: () => runData(context, 'get_training_readiness', { params: { date: day } }),
      trainingStatus: () => runData(context, 'get_daily_training_status', { params: { date: day } }),
    });
    return { date: day, ...(shape(sections, level) as Record<string, unknown>), note: 'Unavailable sections usually mean the device or account does not record that metric.' };
  });

  tool('garmin_get_sleep', {
    title: 'Sleep',
    description: 'Sleep for one night (stages, sleep score, timing, HRV/respiration during sleep) or daily sleep statistics for a date range. A "date" is the morning the sleep ended.',
    effect: 'read',
    input: {
      date: dateSchema.optional().describe('One night (the date you woke up). Defaults to today.'),
      startDate: dateSchema.optional().describe('Range start, for nightly statistics over several days'),
      endDate: dateSchema.optional(),
      detail,
    },
  }, async ({ date, startDate, endDate, detail: level }) => {
    if (startDate || endDate) {
      const { start, end } = await resolveRange(today, startDate, endDate, 7, 366);
      return { startDate: start, endDate: end, nights: shape(await runData(context, 'get_sleep_daily', { params: { start, end } }), level) };
    }
    const day = date ?? await today();
    return { date: day, sleep: shape(await runData(context, 'get_daily_sleep', { params: { date: day } }), level) };
  });

  tool('garmin_get_health_metrics', {
    title: 'Health metric over time',
    description: `Get one health metric for a day or a date range. Metrics: ${HEALTH_METRICS.join(', ')}. Ranges default to the last 7 days. For anything else use garmin_find_operations.`,
    effect: 'read',
    input: {
      metric: z.enum(HEALTH_METRICS),
      date: dateSchema.optional().describe('Single day (defaults to today when no range is given)'),
      startDate: dateSchema.optional(),
      endDate: dateSchema.optional(),
      detail,
    },
  }, async ({ metric, date, startDate, endDate, detail: level }) => {
    const ranged = Boolean(startDate || endDate);
    const day = date ?? (ranged ? undefined : await today());
    const range = ranged ? await resolveRange(today, startDate, endDate, 7, 366) : undefined;
    const data = await metricData(context, metric, day, range);
    return { metric, ...(day ? { date: day } : {}), ...(range ? { startDate: range.start, endDate: range.end } : {}), data: shape(data, level) };
  });

  tool('garmin_get_training_overview', {
    title: 'Training overview',
    description: 'Training readiness, training status and load (acute/chronic, load balance), VO2 max, race predictions, endurance score, hill score and fitness age, as of a date (default today).',
    effect: 'read',
    input: { date: dateSchema.optional(), detail },
  }, async ({ date, detail: level }) => {
    const day = date ?? await today();
    const sections = await gather({
      readiness: () => runData(context, 'get_morning_training_readiness', { params: { date: day } }),
      trainingStatus: () => runData(context, 'get_training_status', { params: { date: day } }),
      loadBalance: () => runData(context, 'get_training_four_week_load_balance', { params: { date: day } }),
      vo2max: () => runData(context, 'get_max_metrics', { params: { date: day } }),
      racePredictions: () => runData(context, 'get_race_predictions'),
      enduranceScore: () => runData(context, 'get_endurance_score', { params: { calendarDate: day } }),
      hillScore: () => runData(context, 'get_hill_score', { params: { calendarDate: day } }),
      fitnessAge: () => runData(context, 'get_fitnessage_data', { params: { date: day } }),
    });
    return { date: day, ...(shape(sections, level) as Record<string, unknown>) };
  });
}

async function metricData(context: ToolContext, metric: Metric, day: string | undefined, range: { start: string; end: string } | undefined): Promise<unknown> {
  const run = (operation: string, params: Record<string, unknown>) => runData(context, operation, { params });
  const start = range?.start ?? day as string;
  const end = range?.end ?? day as string;
  const eachDay = async (operation: string, key = 'date', maxDays = 31) => {
    if (!range) return run(operation, { [key]: day });
    const days: string[] = [];
    for (let current = range.start; current <= range.end; current = shiftDate(current, 1)) days.push(current);
    if (days.length > maxDays) throw new Error(`${metric} is fetched day by day; request at most ${maxDays} days at a time`);
    const results = await Promise.all(days.map(async (value) => {
      try { return { date: value, data: await run(operation, { [key]: value }) }; } catch (error) { return { date: value, unavailable: error instanceof Error ? error.message : 'Unavailable' }; }
    }));
    return results;
  };
  switch (metric) {
    case 'daily_summary': return range ? run('get_daily_summaries', { startDate: start, endDate: end }) : run('get_user_summary', { calendarDate: day });
    case 'steps': return range ? run('get_daily_steps', { start, end }) : run('get_steps_data', { date: day });
    case 'heart_rate': return eachDay('get_heart_rates');
    case 'resting_heart_rate': return run('get_rhr_daily', { fromDate: start, untilDate: end });
    case 'hrv': return range ? run('get_hrv_data_range', { start, end }) : run('get_hrv_data', { date: day });
    case 'stress': return eachDay('get_stress_data');
    case 'body_battery': return run('get_body_battery', { startDate: start, endDate: end });
    case 'spo2': return eachDay('get_spo2_data');
    case 'respiration': return eachDay('get_respiration_data');
    case 'intensity_minutes': return range ? run('get_weekly_intensity_minutes', { start, end }) : run('get_intensity_minutes_data', { date: day });
    case 'floors': return eachDay('get_floors');
    case 'calories': return run('get_calories_daily', { fromDate: start, untilDate: end });
    case 'hydration': return eachDay('get_hydration_data');
    case 'weight': return range ? run('get_weigh_ins', { start, end }) : run('get_daily_weigh_ins', { date: day });
    case 'body_composition': return run('get_body_composition', { startDate: start, endDate: end });
    case 'blood_pressure': return run('get_blood_pressure', { start, end });
    case 'vo2max': return range ? run('get_max_metrics_range', { aggregation: 'daily', start, end }) : run('get_max_metrics', { date: day });
    case 'fitness_age': return run('get_fitnessage_data', { date: end });
    case 'lifestyle_logging': return eachDay('get_lifestyle_logging_data');
    case 'naps': return eachDay('get_naps');
  }
}
