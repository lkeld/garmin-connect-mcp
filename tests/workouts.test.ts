import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExerciseCatalog } from '../src/garmin/exercises.js';
import { buildWorkout, describeWorkout, parseDistance, parseSeconds, verifyWorkout, WorkoutSpecError, type WorkoutSpec } from '../src/garmin/workouts.js';
import { fakeGarmin, testRuntime, useFakeOrigin, type FakeGarmin } from './helpers/runtime.js';

let fake: FakeGarmin;
let catalog: ExerciseCatalog;

type AnyRecord = Record<string, unknown>;
const segmentSteps = (body: AnyRecord, index = 0): AnyRecord[] => ((body.workoutSegments as AnyRecord[])[index]?.workoutSteps ?? []) as AnyRecord[];

beforeAll(async () => {
  fake = fakeGarmin();
  useFakeOrigin(await fake.listen());
  const { runtime } = await testRuntime();
  catalog = new ExerciseCatalog(runtime.paths);
});
afterAll(async () => { await fake.close(); });

describe('workout spec parsing', () => {
  it('reads durations and distances in the forms people write', () => {
    expect(parseSeconds('10:00')).toBe(600);
    expect(parseSeconds('1:05:30')).toBe(3930);
    expect(parseSeconds('90s')).toBe(90);
    expect(parseSeconds('2 min 30 sec')).toBe(150);
    expect(parseSeconds(45)).toBe(45);
    expect(() => parseSeconds('soon')).toThrow(WorkoutSpecError);
    expect(parseDistance('800m')).toEqual({ meters: 800, unit: 'meter' });
    expect(parseDistance('5km')).toEqual({ meters: 5000, unit: 'kilometer' });
    expect(parseDistance('1mi').meters).toBeCloseTo(1609.344);
    expect(parseDistance('100yd').meters).toBeCloseTo(91.44);
  });
});

describe('workout compiler', () => {
  it('builds running intervals exactly like the Garmin designer (global step order, fast pace first)', async () => {
    const { body, warnings } = await buildWorkout({
      name: '6 x 800 m', sport: 'run',
      steps: [
        { kind: 'warmup', duration: '10:00', target: { type: 'heart_rate_zone', zone: 2 } },
        { kind: 'repeat', times: 6, steps: [
          { kind: 'interval', distance: '800m', target: { type: 'pace', min: '4:10', max: '4:00', unit: 'km' } },
          { kind: 'recovery', duration: '90s' },
        ] },
        { kind: 'cooldown', lapButton: true },
      ],
    } as WorkoutSpec, { catalog });
    expect(warnings).toEqual([]);
    expect(body.sportType).toEqual({ sportTypeId: 1, sportTypeKey: 'running', displayOrder: 1 });
    const steps = segmentSteps(body);
    expect(steps.map((step) => step.stepOrder)).toEqual([1, 2, 5]);
    expect(steps[0]).toMatchObject({ type: 'ExecutableStepDTO', endConditionValue: 600, zoneNumber: 2, targetType: { workoutTargetTypeId: 4 } });
    const repeat = steps[1] as AnyRecord;
    expect(repeat).toMatchObject({ type: 'RepeatGroupDTO', childStepId: 1, numberOfIterations: 6, endConditionValue: 6, endCondition: { conditionTypeId: 7 }, smartRepeat: false });
    const [work, recovery] = repeat.workoutSteps as AnyRecord[];
    expect(work).toMatchObject({ stepOrder: 3, childStepId: 1, endCondition: { conditionTypeId: 3 }, endConditionValue: 800, preferredEndConditionUnit: { unitKey: 'meter' } });
    expect(work?.targetValueOne).toBeCloseTo(1000 / 240, 6);
    expect(work?.targetValueTwo).toBeCloseTo(1000 / 250, 6);
    expect(recovery).toMatchObject({ stepOrder: 4, stepType: { stepTypeId: 4 }, endConditionValue: 90 });
    expect(steps[2]).toMatchObject({ endCondition: { conditionTypeId: 1 }, endConditionValue: null });
  });

  it('expands strength sets, resolves exercise names and encodes kg weights (not grams)', async () => {
    const { body, exercises } = await buildWorkout({
      name: 'Push', sport: 'strength',
      steps: [
        { kind: 'warmup', duration: '5:00', exercise: 'CARDIO/JUMPING_JACKS' },
        { kind: 'interval', exercise: 'barbell bench press', reps: 8, weight: 60, sets: 3, restBetweenSets: '90s' },
        { kind: 'interval', exercise: 'CALF_RAISE/3_WAY_CALF_RAISE', reps: 12, weight: { value: 135, unit: 'lb' } },
      ],
    } as WorkoutSpec, { catalog });
    const steps = segmentSteps(body);
    expect(steps[1]).toMatchObject({ type: 'RepeatGroupDTO', numberOfIterations: 3 });
    const [lift, rest] = (steps[1] as AnyRecord).workoutSteps as AnyRecord[];
    expect(lift).toMatchObject({ category: 'BENCH_PRESS', exerciseName: 'BARBELL_BENCH_PRESS', endCondition: { conditionTypeId: 10 }, endConditionValue: 8, weightValue: 60, weightUnit: { unitId: 8, unitKey: 'kilogram' } });
    expect(rest).toMatchObject({ stepType: { stepTypeId: 5 }, endCondition: { conditionTypeId: 2 }, endConditionValue: 90 });
    expect(rest).not.toHaveProperty('category');
    expect(steps[2]).toMatchObject({ category: 'CALF_RAISE', exerciseName: '_3_WAY_CALF_RAISE', weightValue: 135, weightUnit: { unitKey: 'pound' } });
    expect(exercises.map((entry) => entry.displayName)).toContain('Barbell Bench Press');
  });

  it('refuses unknown exercises with suggestions instead of letting Garmin store ""', async () => {
    await expect(buildWorkout({ name: 'x', sport: 'strength_training', steps: [{ kind: 'interval', exercise: 'bench', reps: 5 }] } as WorkoutSpec, { catalog }))
      .rejects.toThrow(/Did you mean: BENCH_PRESS\/BARBELL_BENCH_PRESS/);
    await expect(buildWorkout({ name: 'x', sport: 'strength_training', steps: [{ kind: 'interval', reps: 5 }] } as WorkoutSpec, { catalog }))
      .rejects.toThrow(/need an exercise/);
  });

  it('builds pool swims with secondary intensity targets, swim rests and equipment', async () => {
    const { body, warnings } = await buildWorkout({
      name: 'Swim', sport: 'swimming', poolLength: '25m',
      steps: [
        { kind: 'warmup', distance: '400m', stroke: 'any' },
        { kind: 'repeat', times: 4, skipLastRest: true, steps: [
          { kind: 'drill', distance: '50m', drill: 'kick', equipment: 'kickboard' },
          { kind: 'rest', duration: '15s' },
        ] },
        { kind: 'repeat', times: 8, steps: [
          { kind: 'swim', distance: '100m', stroke: 'free', target: { type: 'swim_pace', value: '1:45' } },
          { kind: 'rest', sendOff: '2:00' },
        ] },
        { kind: 'swim', distance: '210m', target: { type: 'css_offset', value: 3 } },
      ],
    } as WorkoutSpec, { catalog });
    expect(body).toMatchObject({ sportType: { sportTypeId: 4 }, poolLength: 25, poolLengthUnit: { unitId: 1, unitKey: 'meter' } });
    const steps = segmentSteps(body);
    const kick = ((steps[1] as AnyRecord).workoutSteps as AnyRecord[])[0];
    expect(kick).toMatchObject({ stepType: { stepTypeId: 3 }, strokeType: { strokeTypeId: 4 }, drillType: { drillTypeId: 1 }, equipmentType: { equipmentTypeId: 2 } });
    expect(((steps[1] as AnyRecord).workoutSteps as AnyRecord[])[1]).toMatchObject({ endCondition: { conditionTypeId: 8 }, endConditionValue: 15 });
    expect(steps[1]).toMatchObject({ skipLastRestStep: true });
    const [main, sendOff] = (steps[2] as AnyRecord).workoutSteps as AnyRecord[];
    expect(main).toMatchObject({ stepType: { stepTypeId: 8 }, targetType: { workoutTargetTypeId: 1 }, secondaryTargetType: { workoutTargetTypeId: 6 }, strokeType: { strokeTypeId: 6 } });
    expect(main?.secondaryTargetValueOne).toBeCloseTo(100 / 105, 6);
    expect(sendOff).toMatchObject({ endCondition: { conditionTypeId: 9 }, endConditionValue: 120 });
    expect(steps[3]).toMatchObject({ secondaryTargetType: { workoutTargetTypeId: 17 }, secondaryTargetValueOne: 3, secondaryTargetValueTwo: 0 });
    expect(warnings.some((warning) => warning.includes('210'))).toBe(true);
  });

  it('supports HIIT AMRAP time-boxed repeats and enforces HIIT rules', async () => {
    const { body } = await buildWorkout({
      name: 'AMRAP', sport: 'hiit',
      steps: [{ kind: 'repeat', untilTime: '10:00', steps: [{ kind: 'interval', exercise: 'PUSH_UP/PUSH_UP', reps: 10 }, { kind: 'interval', exercise: 'SQUAT/SQUAT', reps: 15 }] }],
    } as WorkoutSpec, { catalog });
    expect(body.subSportType).toBe('GENERIC');
    expect(segmentSteps(body)[0]).toMatchObject({ numberOfIterations: null, endCondition: { conditionTypeId: 2 }, endConditionValue: 600 });
    await expect(buildWorkout({ name: 'x', sport: 'hiit', steps: [{ kind: 'repeat', untilTime: '5:00', steps: [{ kind: 'interval', exercise: 'PLANK/PLANK', duration: '30s' }] }] } as WorkoutSpec, { catalog }))
      .rejects.toThrow(/cannot have a time duration/);
  });

  it('numbers steps globally across multi-sport legs', async () => {
    const { body } = await buildWorkout({
      name: 'Brick', sport: 'triathlon',
      segments: [
        { sport: 'cycling', steps: [{ kind: 'interval', duration: '45:00', target: { type: 'power_percent_ftp', min: 75, max: 85 } }] },
        { sport: 'running', steps: [{ kind: 'interval', distance: '5km', target: { type: 'pace', value: '4:45-5:00/km' } }] },
      ],
    } as WorkoutSpec, { catalog });
    expect(body.sportType).toMatchObject({ sportTypeId: 10 });
    expect(segmentSteps(body, 0)[0]).toMatchObject({ stepOrder: 1, targetValueUnit: { unitKey: 'percent' }, targetValueOne: 75, targetValueTwo: 85 });
    expect(segmentSteps(body, 1)[0]).toMatchObject({ stepOrder: 2, preferredEndConditionUnit: { unitKey: 'kilometer' } });
  });

  it('rejects options that do not exist for a sport', async () => {
    const run = (step: Record<string, unknown>) => buildWorkout({ name: 'x', sport: 'running', steps: [step] } as WorkoutSpec, { catalog });
    await expect(run({ kind: 'interval', reps: 10 })).rejects.toThrow(/reps is not a valid duration for running/);
    await expect(run({ kind: 'interval', duration: '1:00', secondaryTarget: { type: 'cadence', min: 170, max: 180 } })).rejects.toThrow(/secondaryTarget/);
    await expect(run({ kind: 'interval', duration: '1:00', target: { type: 'swim_pace', value: '1:40' } })).rejects.toThrow(/not available for running/);
    await expect(buildWorkout({ name: 'x', sport: 'hiking', steps: [{ kind: 'interval', duration: '1:00' }] } as WorkoutSpec, { catalog })).rejects.toThrow(/no hiking/);
  });

  it('round-trips through the readable form', async () => {
    const spec = {
      name: 'Round trip', sport: 'cycling',
      steps: [
        { kind: 'warmup', duration: '10:00', target: { type: 'power_zone', zone: 2 } },
        { kind: 'repeat', times: 3, steps: [{ kind: 'interval', duration: '8:00', target: { type: 'power', min: 250, max: 270 }, secondaryTarget: { type: 'cadence', min: 85, max: 95 } }, { kind: 'recovery', duration: '4:00' }] },
        { kind: 'cooldown', untilHeartRate: { below: 110 } },
      ],
    } as WorkoutSpec;
    const first = await buildWorkout(spec, { catalog });
    const readable = describeWorkout({ ...first.body, workoutId: 1 });
    expect(readable.steps).toEqual([
      { kind: 'warmup', duration: '10:00', target: { type: 'power_zone', zone: 2 } },
      { kind: 'repeat', times: 3, steps: [{ kind: 'interval', duration: '8:00', target: { type: 'power', min: 250, max: 270 }, secondaryTarget: { type: 'cadence', min: 85, max: 95 } }, { kind: 'recovery', duration: '4:00' }] },
      { kind: 'cooldown', untilHeartRate: { below: 110 } },
    ]);
    const second = await buildWorkout({ ...(readable as unknown as WorkoutSpec), name: 'Round trip' }, { catalog });
    expect(second.body).toEqual(first.body);
  });

  it('detects exercise names Garmin silently dropped', () => {
    const sent = { sportType: { sportTypeId: 5 }, workoutSegments: [{ workoutSteps: [{ stepOrder: 1, category: 'SQUAT', exerciseName: 'BAD' }] }] };
    const stored = { sportType: { sportTypeId: 5 }, workoutSegments: [{ workoutSteps: [{ stepOrder: 1, category: 'SQUAT', exerciseName: '' }] }] };
    expect(verifyWorkout(sent, stored)).toEqual(['Step 1: Garmin did not accept exercise SQUAT/BAD.']);
  });
});
