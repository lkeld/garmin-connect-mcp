import { z } from 'zod';
import { dateInZone } from '../../garmin/client.js';
import { gather, runData, type ToolContext, type ToolRegistrar } from '../context.js';
import { dateSchema } from './dates.js';

type AnyRecord = Record<string, unknown>;
const record = (value: unknown): AnyRecord => (value && typeof value === 'object' && !Array.isArray(value) ? value as AnyRecord : {});
const time = z.string().regex(/^\d{1,2}:\d{2}(:\d{2})?$/, 'Use HH:mm').optional().describe('Local time HH:mm (default now)');
const defined = (value: AnyRecord): AnyRecord => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'] as const;

function localClock(timeZone: string, date = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date).replace(/^24/, '00');
}

export function registerLoggingTools(tool: ToolRegistrar, context: ToolContext): void {
  const write = async (operation: string, body: AnyRecord) => (await context.runner.run(operation, { body: defined(body) }, 'write')).data;

  tool('garmin_log_weight', {
    title: 'Log weight',
    description: 'Record a weigh-in in Garmin Connect, optionally with body composition (body fat, muscle, bone, water…). Uses the user\'s Garmin timezone; defaults to now.',
    effect: 'write',
    additive: true,
    input: {
      weight: z.number().positive().max(700),
      unit: z.enum(['kg', 'lbs']).default('kg'),
      date: dateSchema.optional(),
      time,
      percentFat: z.number().min(1).max(80).optional(),
      muscleMass: z.number().positive().optional().describe('Skeletal muscle mass in the same unit as weight'),
      boneMass: z.number().positive().optional(),
      percentHydration: z.number().min(10).max(90).optional().describe('Body water %'),
      visceralFatRating: z.number().int().min(1).max(60).optional(),
      bmi: z.number().positive().max(100).optional(),
    },
  }, async ({ weight, unit, date, time: at, ...composition }) => {
    const hasComposition = Object.values(composition).some((value) => value !== undefined);
    const data = await write(hasComposition ? 'add_body_composition' : 'add_weigh_in', { weight, unit, date, time: at, ...composition });
    return { logged: true, weight: `${weight} ${unit}`, ...(hasComposition ? { bodyComposition: defined(composition) } : {}), result: data ?? null };
  });

  tool('garmin_log_blood_pressure', {
    title: 'Log blood pressure',
    description: 'Record a blood pressure reading (mmHg) with optional pulse and note. Defaults to now in the user\'s Garmin timezone.',
    effect: 'write',
    additive: true,
    input: {
      systolic: z.number().int().min(70).max(260),
      diastolic: z.number().int().min(40).max(150),
      pulse: z.number().int().min(20).max(250).optional(),
      notes: z.string().max(500).optional(),
      date: dateSchema.optional(),
      time,
    },
  }, async (args) => ({ logged: true, reading: `${args.systolic}/${args.diastolic} mmHg`, result: await write('set_blood_pressure', args) ?? null }));

  tool('garmin_log_hydration', {
    title: 'Log water',
    description: 'Add (or subtract, with a negative amount) water to today\'s hydration in Garmin Connect.',
    effect: 'write',
    additive: true,
    input: {
      amount: z.number().min(-10_000).max(10_000).refine((value) => value !== 0, 'amount cannot be 0'),
      unit: z.enum(['ml', 'l', 'oz', 'cup']).default('ml'),
      date: dateSchema.optional(),
      time,
    },
  }, async (args) => {
    const result = record(await write('add_hydration_data', args));
    return { logged: true, amount: `${args.amount} ${args.unit}`, ...(typeof result.valueInML === 'number' ? { totalTodayMl: result.valueInML } : {}), ...(typeof result.goalInML === 'number' ? { goalMl: result.goalInML } : {}) };
  });

  tool('garmin_log_activity', {
    title: 'Log a manual activity',
    description: 'Add an activity that was not recorded on a watch (for example a gym class or a treadmill run). Activity types: running, cycling, walking, hiking, swimming, strength_training, yoga, indoor_cycling, … (see garmin_read get_activity_types).',
    effect: 'write',
    additive: true,
    input: {
      activityType: z.string().min(2).max(60),
      name: z.string().min(1).max(200),
      date: dateSchema.optional(),
      time: z.string().regex(/^\d{1,2}:\d{2}(:\d{2})?$/, 'Use HH:mm').describe('Local start time HH:mm'),
      durationMinutes: z.number().positive().max(48 * 60),
      distanceKm: z.number().min(0).max(1000).optional(),
    },
  }, async (args) => {
    const result = record(await write('create_manual_activity', args));
    return { created: true, activityId: result.activityId ?? null, name: args.name };
  });

  tool('garmin_get_nutrition', {
    title: 'Food log and nutrition',
    description: 'What was eaten on a day: logged foods by meal, calories and macros against goals, and the day\'s meal setup. Food logging needs a Garmin Connect+ subscription.',
    effect: 'read',
    input: { date: dateSchema.optional() },
  }, async ({ date }) => {
    const day = date ?? await context.client.today();
    return { date: day, ...(await gather({
      foodLog: () => runData(context, 'get_nutrition_daily_food_log', { params: { date: day } }),
      meals: () => runData(context, 'get_nutrition_daily_meals', { params: { date: day } }),
    })) };
  });

  tool('garmin_search_foods', {
    title: 'Search foods',
    description: 'Search Garmin\'s food database (brands and generic foods). Returns foodId, source and serving options to use with garmin_log_food. Needs Garmin Connect+.',
    effect: 'read',
    input: {
      query: z.string().min(2).max(120),
      limit: z.number().int().min(1).max(30).default(10),
    },
  }, async ({ query, limit }) => {
    const data = record(await runData(context, 'search_foods', { params: { searchExpression: query, limit, start: 0 } }));
    const results = Array.isArray(data.results) ? data.results.map(record) : [];
    return {
      foods: results.slice(0, limit).map((item) => {
        const meta = record(item.foodMetaData);
        return {
          name: meta.foodName ?? meta.name ?? item.foodName,
          brand: meta.brandName ?? meta.brand,
          foodId: meta.foodId ?? item.foodId,
          source: meta.source,
          regionCode: meta.regionCode,
          languageCode: meta.languageCode,
          servings: (Array.isArray(item.nutritionContents) ? item.nutritionContents : []).map(record).slice(0, 6).map((serving) => defined({
            servingId: serving.servingId,
            serving: [serving.numberOfUnits, serving.servingUnit ?? serving.unit ?? serving.servingDescription].filter((part) => part !== undefined && part !== null).join(' ') || undefined,
            calories: serving.calories,
            protein: serving.protein,
            carbs: serving.carbs ?? serving.carbohydrates,
            fat: serving.fat,
          })),
        };
      }),
      ...(data.moreDataAvailable ? { more: true } : {}),
    };
  });

  /** Find the day's meal ID by name (breakfast/lunch/dinner/snack) or by the meal window that contains the time. */
  const mealFor = async (date: string, meal: string | number | undefined, clock: string): Promise<{ mealId: unknown; mealTime: string }> => {
    if (typeof meal === 'number') return { mealId: meal, mealTime: clock };
    const raw = await runData(context, 'get_nutrition_daily_meals', { params: { date } });
    const meals = (Array.isArray(raw) ? raw : Array.isArray(record(raw).meals) ? record(raw).meals as unknown[] : []).map(record).filter((entry) => entry.enabled !== false);
    if (!meals.length) throw new Error('No meals are set up for that day in Garmin Connect. Set up nutrition in the Garmin Connect app first.');
    const byName = meal ? meals.find((entry) => String(entry.mealName ?? '').toLowerCase().startsWith(meal.toLowerCase().replace(/s$/, ''))) : undefined;
    const byTime = meals.find((entry) => typeof entry.startTime === 'string' && typeof entry.endTime === 'string' && clock >= entry.startTime && clock <= entry.endTime);
    const chosen = byName ?? byTime ?? meals[0] as AnyRecord;
    const inWindow = typeof chosen.startTime === 'string' && typeof chosen.endTime === 'string' && clock >= chosen.startTime && clock <= chosen.endTime;
    return { mealId: chosen.mealId, mealTime: inWindow || !meal ? clock : String(chosen.startTime ?? clock) };
  };

  const when = async (date?: string, at?: string): Promise<{ date: string; clock: string }> => {
    const zone = await context.client.timeZone();
    return { date: date ?? dateInZone(new Date(), zone), clock: at ? `${at.padStart(5, '0')}${at.length <= 5 ? ':00' : ''}` : localClock(zone) };
  };

  tool('garmin_log_food', {
    title: 'Log a food',
    description: 'Log a food from garmin_search_foods (foodId, servingId, source) to a meal. Needs Garmin Connect+.',
    effect: 'write',
    additive: true,
    input: {
      foodId: z.union([z.string(), z.number()]).transform(String),
      servingId: z.union([z.string(), z.number()]).transform(String),
      source: z.string().max(40).default('GARMIN').describe('From the search result (GARMIN or FATSECRET)'),
      regionCode: z.string().max(8).optional(),
      languageCode: z.string().max(8).optional(),
      servings: z.number().positive().max(100).default(1).describe('How many of that serving'),
      meal: z.union([z.enum(MEALS), z.number().int()]).optional().describe('breakfast, lunch, dinner or snack (default: the meal for the time)'),
      date: dateSchema.optional(),
      time,
    },
  }, async ({ foodId, servingId, source, regionCode, languageCode, servings, meal, date, time: at }) => {
    const moment = await when(date, at);
    const { mealId, mealTime } = await mealFor(moment.date, meal, moment.clock);
    const result = await write('log_food', {
      mealDate: moment.date,
      foodLogItems: [defined({
        logId: null, logTimestamp: new Date().toISOString(), logSource: 'GCW', logCategory: 'REGULAR_LOG', mealTime, action: 'ADD',
        mealId, foodId, servingId, source, regionCode: regionCode ?? 'US', languageCode: languageCode ?? 'en', servingQty: servings, customMealId: null,
      })],
    });
    return { logged: true, date: moment.date, meal: meal ?? 'by time', result: result ?? null };
  });

  tool('garmin_quick_add_food', {
    title: 'Quick-add calories',
    description: 'Log calories (and optional protein, carbs and fat in grams) without choosing a specific food. Needs Garmin Connect+.',
    effect: 'write',
    additive: true,
    input: {
      name: z.string().min(1).max(100).default('Quick add'),
      calories: z.number().min(0).max(10_000),
      protein: z.number().min(0).max(1000).optional(),
      carbs: z.number().min(0).max(1000).optional(),
      fat: z.number().min(0).max(1000).optional(),
      meal: z.union([z.enum(MEALS), z.number().int()]).optional(),
      date: dateSchema.optional(),
      time,
    },
  }, async ({ name, calories, protein, carbs, fat, meal, date, time: at }) => {
    const moment = await when(date, at);
    const { mealId, mealTime } = await mealFor(moment.date, meal, moment.clock);
    const result = await write('quick_add_food', {
      mealDate: moment.date,
      quickAddItems: [{ name, logId: null, logTimestamp: new Date().toISOString(), logSource: 'GCW', logCategory: 'QUICK_ADD', mealTime, mealId, action: 'ADD', calories, carbs: carbs ?? null, protein: protein ?? null, fat: fat ?? null }],
    });
    return { logged: true, date: moment.date, calories, result: result ?? null };
  });
}
