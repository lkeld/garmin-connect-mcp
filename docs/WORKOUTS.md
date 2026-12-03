# Garmin structured workouts: JSON format reference (research notes, December 2026)

Researched 2026-12-03 for an AI-friendly "create workout" tool in the TypeScript MCP server.
All paths below are relative to `https://connectapi.garmin.com` (OAuth2 bearer, the base the MCP's
`src/garmin/catalog.ts` already uses) unless stated otherwise. No Garmin login or credentialed request
was made for this research.

## Evidence legend

| Tag | Meaning |
|---|---|
| **[WEB]** | Read directly from Garmin's own Connect web app JS (public static bundle `web-react` v5.31.2.4, fetched without login). Strongest evidence of what the official designer sends. |
| **[LIVE]** | A library reports a live round trip (POST then GET readback) against a real account. |
| **[CASSETTE]** | Recorded real HTTP traffic in a test cassette (keys sanitised to `"TEST"`, but ids, numbers and shapes intact). |
| **[CODE]** | Library code / docs only, no live proof found. |
| **UNCERTAIN** | Single weak source or conflicting sources. Verify with one live round trip before relying on it. |

---

## 0. TL;DR rules for the create-workout tool

1. **POST `/workout-service/workout`** with one workout object; response 200 = the stored workout incl. `workoutId`. **PUT `/workout-service/workout/{id}`** = full replace, response **204 (no body)**. [CASSETTE][WEB]
2. Every enum is an object. Send `{id, key, displayOrder}` (the web app resolves keys to the full object from `GET /workout-service/workout/types` before saving [WEB]). **The numeric id is authoritative**; the key is ignored or silently reinterpreted [LIVE, Taxuspt probe]. `displayOrder` is cosmetic and server-normalised [LIVE].
3. `type` discriminator on every step: `"ExecutableStepDTO"` or `"RepeatGroupDTO"`.
4. **`stepOrder` = one global depth-first counter** over the whole workout (all segments, through repeat children; a repeat group takes its number before its children). Duplicates → `400 "The workout steps need to have unique step orders, or all be unset and rely on submission structure order."` [WEB][LIVE]
5. Repeat group = `stepType repeat(6)` + `numberOfIterations` + `endCondition iterations(7)` + `endConditionValue` = iterations. Always include `conditionTypeId: 7` (omitting it silently corrupts the repeat [LIVE, Taxuspt]). HIIT time-boxed repeat: `endCondition time(2)`, seconds in `endConditionValue`, `numberOfIterations: null` [WEB][LIVE].
6. Units: time **seconds**, distance **metres**, calories **kcal**, HR **bpm**, power **watts**, cadence **rpm/spm**, speed and pace **m/s**.
7. **Pace (`pace.zone`) = speeds in m/s with the FASTER bound in `targetValueOne`** (larger number first). Speed/HR/power/cadence ranges are low→high. [WEB][LIVE]
8. Zone targets: `zoneNumber`. Custom ranges: `targetValueOne/Two` and no `zoneNumber` (a present `zoneNumber` wins and the range is discarded) [WEB][LIVE].
9. **Rest outside swimming = `time`(2) or `lap.button`(1)**. `fixed.rest`(8) / `fixed.repetition`(9) are swim-only rest types in the designer [WEB].
10. **Swim intensity targets live in the `secondaryTarget*` fields** (primary stays `no.target`) [WEB][LIVE].
11. Strength/cardio/HIIT/yoga/pilates/mobility steps name an exercise with `category` + `exerciseName` (SCREAMING_SNAKE keys from the public catalogs in section 7). Bad `category` → **400 for the whole workout**; bad `exerciseName` → **silently stored as `""`** [LIVE].
12. **`weightValue` is in the unit of `weightUnit`** (kg with `{"unitId":8,"unitKey":"kilogram","factor":1000.0}`), not grams [WEB][LIVE]; python-garminconnect's ×1000 grams encoding is very likely a bug.
13. Workout names longer than 256 UTF-16 code units are **silently truncated** [LIVE, Taxuspt PR #391].
14. There is no hiking or e-bike workout sport. `walking` (id 12) exists but is hidden behind a "walk coach" role in the web app (section 4.2).

---

## 1. Sources

| # | Source | What it contributed |
|---|---|---|
| S1 | **Garmin Connect web app bundle v5.31.2.4** (public static JS). Copies saved to `(local research cache) webapp-chunks/`. URLs `https://connect.garmin.com/web-react/static/js/async/<chunk>.chunk__5.31.2.4.js` | Enum id↔key tables, per-sport designer options, the **save serializer**, target encoding, weight encoding, catalog loader, send-to-device payload. Offsets cited as `chunk@charOffset` (single-line minified files). |
| S2 | cyberjunky/python-garminconnect master (`b31b1b4d48`, 2026-12-02): `garminconnect/workout.py`, `garminconnect/api/workouts.py`, `garminconnect/api/devices.py`, `test_data/*`, `tests/test_workout_*.py`, `tests/test_strength_workout.py`, `docs/API_ENDPOINTS.md`, `CHANGELOG.md`, `demo.py` | Typed models, enum ids, live-tested strength/CSS/skip-rest features, endpoint list. https://github.com/cyberjunky/python-garminconnect |
| S3 | DynamicsNinja/garminconnect-js (TS client + MCP server, pushed 2026-11-24): `src/types/workouts.ts`, `src/workout-builder.ts`, `src/services/workouts.ts`, `WORKOUTS.md`, `docs/webapp-validation-2026-09-23.md` | Extensive live verification (2026-09-23/24), designer-captured payloads, category acceptance tests, push-to-device response. https://github.com/DynamicsNinja/garminconnect-js |
| S4 | barnes-c/go-garminconnect: `garminconnect/tests/testdata/cassettes/TestWorkoutTypes.yaml`, `TestWorkoutLifecycle.yaml`, `TestDeviceMessages.yaml`, `garminconnect/workouts.go` | **[CASSETTE]** of `GET /workout-service/workout/types` (recorded 2026-11-06) and the full create/get/put/copy/schedule/reschedule/delete lifecycle. https://github.com/barnes-c/go-garminconnect |
| S5 | Taxuspt/garmin_mcp (most-starred Garmin MCP, 1.5k★): `src/garmin_mcp/workout_builders.py`, `workouts.py`, `workout_templates.py`; commit `c7d22e7` (sport id probe 1–25), PR #391 (length limits), issue #369 (% FTP), PR #434 | Live probes of sport ids, repeat-group corruption, name truncation. https://github.com/Taxuspt/garmin_mcp |
| S6 | gabrieldonadel/swim2garmin `src/constants.ts`, `src/parser.ts` | Captured swim workout GET shape (2025-07), swim step encoding, FR245-emulator notes. |
| S7 | goosegit97/garmin-mcp `internal/garmin/workout.go`, `swim.go` | "Harvested 2026-07-09 from a real pool-swim save". |
| S8 | mkuthan/garmin-workouts `garminworkouts/models/workout.py` | Cycling power targets in watts, `childStepId` numbering. |
| S9 | sydspost/Garmin-Connect-Workout-and-Schedule-creator `workouts.py` | Older hand-built payloads (kg weights, `fixed.rest`, `preferredEndConditionUnit`). |
| S10 | Garmin static data (no login): `https://connect.garmin.com/web-data/exercises/*.json`, `https://connect.garmin.com/web-translations/exercise_types/exercise_types.properties`, `.../web-translations/workout/workout.properties`, `.../units/units.properties` | Exercise catalogs, display names, UI strings. Saved under `(local research cache) exercises/` and `(local research cache) translations/`. |
| S11 | garmin/fit-javascript-sdk `src/profile.js` | FIT `exercise_category`, `sub_sport` (amrap/emom/tabata) enums. |

---

## 2. Endpoints

| Purpose | Method + path | Body | Response | Evidence |
|---|---|---|---|---|
| Create | `POST /workout-service/workout` | workout object (section 3) | 200, full stored workout incl. `workoutId`, `ownerId`, `stepId`s | [CASSETTE] S4 lifecycle L14-22; [WEB] `lo.5d4e18d3@3321`; S2 `api/workouts.py` L103-121 |
| Update | `PUT /workout-service/workout/{workoutId}` | **complete** workout, `workoutId` = path id | **204 No Content** | [CASSETTE] S4 L51-57; [WEB] `lo.5d4e18d3@3669`; S2 L123-150 |
| Read | `GET /workout-service/workout/{workoutId}` (web adds `?includeAudioNotes=true`) | – | workout (section 11) | [WEB] `lo.5d4e18d3` hook `CB` |
| Delete | `DELETE /workout-service/workout/{workoutId}` | – | 204 | [CASSETTE] |
| List | `GET /workout-service/workouts?start&limit&myWorkoutsOnly&sharedWorkoutsOnly&workoutProvider&includeAtp&orderBy&orderSeq&sportTypeKey…` (`orderBy`: `WORKOUT_NAME`, `WORKOUT_SPORT_PK`, `CREATED_DATE`, `UPDATE_DATE`, `WORKOUT_PROVIDER`; `orderSeq` `ASC`/`DESC`; `sportTypeKey` repeatable) | – | array of summaries | [WEB] `lo.5d4e18d3` hook `oF`; S2 L26-80 |
| Enum dictionary | `GET /workout-service/workout/types` | – | 9 enum arrays (section 4.1) | [CASSETTE] S4 TestWorkoutTypes.yaml |
| Sport types (newer) | `GET /workout-service/workout/types/sport` | – | UNCERTAIN shape (web hook `AP`, not observed) | [WEB] `lo.5d4e18d3@4531` |
| Copy | `POST /workout-service/workout/copy/{workoutId}`, `Content-Type: text/plain`, body = new name | text | 200 new workout | [WEB][CASSETTE] |
| FIT export | `GET /workout-service/workout/FIT/{workoutId}` | – | FIT bytes | S2 |
| Counts | `GET /workout-service/workouts/count?includeAtp=false` → `{totalCount, runningCount, cyclingCount, otherCount,…}`; `GET /workout-service/workouts/sport-types[/count]` | – | | [CASSETTE][WEB] |
| Schedule | `POST /workout-service/schedule/{workoutId}` | `{"date":"YYYY-MM-DD"}` | 200 schedule record (section 9) | [WEB] `lo.5d4e18d3@4719`; [CASSETTE] |
| Scheduled item | `GET/PUT/DELETE /workout-service/schedule/{workoutScheduleId}` | PUT: full record (section 9) | GET 200 / PUT 204 / DELETE 204 | [CASSETTE] |
| Schedule range | `GET /workout-service/schedule/workoutScheduleByPeriod?startDate&endDate` | – | array of schedule records | [CASSETTE] |
| Send to device | `POST /device-service/devicemessage/messages` (legacy, live) or `POST /devicemessage-service/devicemessage/messages` (current web) | array of message objects (section 10) | array of queued messages | [LIVE] S3; [WEB] `ihk.bc053ba5@9855` |
| Send all scheduled | `PUT /workout-service/schedule/sendtodevices` | none | UNCERTAIN (unverified) | S2 `api/devices.py` L245-251 |
| Strength benchmarks | `GET /workout-service/benchmarks`, `PUT /workout-service/benchmarks/{id}` | | | S2; [WEB] `lk` chunk |
| Garmin Coach adaptive workout | `GET /workout-service/fbt-adaptive/{uuid}` | | | [WEB] |

---

## 3. Request body

### 3.1 Minimal body Garmin accepts [CASSETTE]

S4 `TestWorkoutLifecycle.yaml` interaction 0 posted only this (keys sanitised to `TEST` in the cassette, so the real
values were keys like `"running"`), and Garmin answered 200. It filled `displayOrder`s itself and computed
`estimatedDurationInSecs`:

```json
{
  "sportType": {"sportTypeId": 1, "sportTypeKey": "running"},
  "workoutName": "Easy",
  "workoutSegments": [
    {
      "segmentOrder": 1,
      "sportType": {"sportTypeId": 1, "sportTypeKey": "running"},
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 1,
          "stepType": {"stepTypeId": 3, "stepTypeKey": "interval"},
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time"},
          "endConditionValue": 1,
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target"}
        }
      ]
    }
  ]
}
```

### 3.2 Workout-level fields to send on create

| Field | Req. | Notes |
|---|---|---|
| `workoutName` | yes | ≤256 UTF-16 units, longer is silently truncated [LIVE S5 PR #391]. |
| `description` | no | Workout notes. Length limit UNCERTAIN. |
| `sportType` | yes | `{sportTypeId, sportTypeKey, displayOrder}`, section 4.2. Must equal the segment sport for single-sport workouts. Multi-sport = `multi_sport`. |
| `subSportType` | HIIT only | String: `"GENERIC"`, `"AMRAP"`, `"EMOM"`, `"TABATA"` [WEB `r0.1cf26918@1040435` HiitSubSportTypes]. The designer forces `GENERIC` whenever it saves an edited HIIT workout (`ei.fbd38fcd@212867`). `null` for everything else. |
| `workoutSegments` | yes | ≥1; multi-sport ≥2 (section 6.13). |
| `estimatedDurationInSecs` | no | Server recomputes (cassette: sent none, got 1 for a 1 s step). python-garminconnect's model requires it client-side only. |
| `estimatedDistanceInMeters`, `estimateType` (`TIME_ESTIMATED`/`DISTANCE_ESTIMATED`/`TIME_AND_DISTANCE_ESTIMATED`), `estimatedDistanceUnit` `{unitKey}`, `avgTrainingSpeed` | no | Designer sends its own estimates [WEB `ei.fbd38fcd` fn `tk`]; safe to omit. |
| `poolLength` | swim | Number in the pool unit (e.g. `25`). `null` = "Unspecified" pool (can be swum in any pool) [WEB translations `unspecified.pool.size`]. |
| `poolLengthUnit` | swim | `{"unitId":1,"unitKey":"meter","factor":100}` or `{"unitId":230,"unitKey":"yard","factor":91.44}` [WEB `za.0fb80397@14466`]. garminconnect-js sends yard `unitId: 2` (UNCERTAIN, probably resolved by key). |
| `isSessionTransitionEnabled` | multi-sport | Designer's "Transitions" toggle (adds transition step between legs). |
| `author` | no | python-garminconnect sends `{}`; server fills it. |
| `isWheelchair` | no | Seen `false` in a captured GET (S6 `constants.ts` L57). Wheelchair-mode accounts get push-run/handcycling labels and `*WithWheelchair.json` catalogs. |

Do **not** send `workoutId`, `ownerId`, `createdDate`, `updatedDate`, `stepId` on create (python-garminconnect
`demo.py` strips them recursively before re-uploading a GET body).

### 3.3 Segment

| Field | Notes |
|---|---|
| `segmentOrder` | 1-based; designer sets index+1 [WEB `ei.fbd38fcd@211007`]. |
| `sportType` | Full sport object; per leg for multi-sport. |
| `workoutSteps` | Array of ExecutableStepDTO / RepeatGroupDTO. |
| `poolLength`, `poolLengthUnit` | Set per swim leg in multi-sport [WEB `ei.fbd38fcd@164188`]; null on single-sport GETs (pool is top-level). |
| `description`, `estimated*`, `avgTrainingSpeed`, `estimateType` | Returned on GET; optional. |

### 3.4 ExecutableStepDTO fields

| Field | Type | Notes |
|---|---|---|
| `type` | `"ExecutableStepDTO"` | required |
| `stepOrder` | int | global depth-first (3.6) |
| `stepId` | int/null | server id; omit/null on create; keep on update |
| `childStepId` | int/null | null for top-level steps; inside a repeat = the group's `childStepId` (3.6). Optional. |
| `stepType` | object | section 4.3 |
| `description` | string | step notes shown on the watch [LIVE S2 #466] |
| `endCondition` | object | section 4.4 |
| `endConditionValue` | number/null | unit by condition; null for `lap.button` |
| `preferredEndConditionUnit` | `{unitKey}` | display unit for distance (`meter`, `kilometer`, `mile`, `yard`); designer sends key only [WEB][S7 L74] |
| `endConditionCompare` | `"gt"`/`"lt"` | "Above"/"Below" for `power` (and probably `heart.rate`, UNCERTAIN) end conditions [WEB `za.0fb80397@12702`] |
| `endConditionZone` | ? | always null in observed GETs |
| `targetType` | object | section 4.5; designer always sends `no.target` when empty [WEB] |
| `targetValueOne`, `targetValueTwo` | number/null | range bounds (section 5) |
| `targetValueUnit` | `{unitKey}`/null | `{"unitKey":"percent"}` for % FTP power and VBT-loss targets [WEB `za.0fb80397@46022`] |
| `zoneNumber` | int/null | user zone (HR 1-5, power 1-7) |
| `secondaryTargetType`, `secondaryTargetValueOne/Two`, `secondaryTargetValueUnit`, `secondaryZoneNumber` | | second simultaneous target; for swimming this is where the intensity target goes |
| `strokeType` | object | swim (4.7). GET returns `{"strokeTypeId":0,"strokeTypeKey":null,"displayOrder":0}` on non-swim steps |
| `drillType` | object | swim only, present only when set (4.7) |
| `equipmentType` | object | swim (4.7); GET shows id 0 for none; omit when none |
| `category`, `exerciseName` | string/null | exercise keys (section 7) |
| `weightValue`, `weightUnit` | number, object | section 6.4 |
| `isMinReps` | bool | "Reps+" (shows `10+ reps`) [WEB `ei.fbd38fcd@131221`] |
| `benchmarkKey`, `benchmarkPercentage` | | % of 1RM benchmark weight [WEB] |
| `relativeWeight` | `"LIGHT"`,`"MODERATE"`,`"HEAVY"`,`"VERY_HEAVY"` | "Load category" weight [WEB `za.0fb80397@15090`] |
| `powerCurveRange` (10), `powerCurveDuration`, `powerCurveScale` (+ `secondaryTargetPowerCurve*`) | | `power.curve` target only [WEB `za.0fb80397@48609`] |
| `workoutProvider`, `providerExerciseSourceId`, `stepAudioNote` | | provider and audio-note metadata; leave out |

### 3.5 RepeatGroupDTO fields

| Field | Notes |
|---|---|
| `type` | `"RepeatGroupDTO"` |
| `stepOrder` | takes its number **before** its children |
| `stepType` | `{"stepTypeId":6,"stepTypeKey":"repeat","displayOrder":6}` |
| `childStepId` | group id; designer sets 1 for new groups [WEB `za.0fb80397` fn `L`]; real GET numbers groups 1, 2, … with children copying it (S2 `test_data/sample_workout.json` L54-220) |
| `numberOfIterations` | int; `null` for time-based repeats |
| `endCondition` | `iterations` `{"conditionTypeId":7,"conditionTypeKey":"iterations","displayOrder":7,"displayable":false}`; or `time` (2) for "Repeat Until Time Is" |
| `endConditionValue` | iterations as float, or seconds for time-based |
| `smartRepeat` | legacy flag, send `false` |
| `skipLastRestStep` | `true` = skip the final rest/recovery on the last pass (designer "Skip Last Rest/Recover"; works on newer watches, roughly FR955+ [S2 CHANGELOG #452]; honoured on an FR245 emulator [S6 parser.ts L189]) |
| `workoutSteps` | children; nesting max **2 levels** [WEB translation `workout.error.nested.threshold`] |

### 3.6 Ordering and id rules

* **stepOrder**: the designer's save function renumbers every step with one counter, depth-first, the group before its children, continuing across segments [WEB `ei.fbd38fcd@211007`: `o.stepOrder=e++` then recurse]. Example: warmup=1, repeat=2, children=3,4, cooldown=5.
* Duplicates → 400 (above) [LIVE S3 `services/workouts.ts` L88-92]. Taxuspt reports restarting at 1 inside a group "uploads cleanly but leaves duplicate step orders" (S5 builders L320-325), so behaviour may differ by position (UNCERTAIN). Always number uniquely.
* All-unset is allowed by the 400 message ("…or all be unset and rely on submission structure order"), UNCERTAIN in practice.
* `childStepId` is optional (python-garminconnect and garminconnect-js omit it and pass live tests).
* `segmentOrder` 1..n.

---

## 4. Enumerations

### 4.1 Shape of `GET /workout-service/workout/types` [CASSETTE S4]

```json
{
  "workoutStepTypes":            [{"stepTypeId": 1, "stepTypeKey": "warmup", "displayOrder": 1}],
  "workoutSportTypes":           [{"sportTypeId": 1, "sportTypeKey": "running", "displayOrder": 1}],
  "workoutConditionTypes":       [{"conditionTypeId": 1, "conditionTypeKey": "lap.button", "displayOrder": 1, "displayable": true}],
  "workoutIntensityTypes":       [{"intensityTypeId": 1, "intensityTypeKey": "active", "displayOrder": 1}],
  "workoutTargetTypes":          [{"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1}],
  "workoutEquipmentTypes":       [{"equipmentTypeId": 1, "equipmentTypeKey": "fins", "displayOrder": 1}],
  "workoutStrokeTypes":          [{"strokeTypeId": 1, "strokeTypeKey": "any_stroke", "displayOrder": 1}],
  "workoutSwimInstructionTypes": [{"instructionTypeId": 1, "instructionTypeKey": "recovery", "displayOrder": 1}],
  "workoutDrillTypes":           [{"drillTypeId": 1, "drillTypeKey": "kick", "displayOrder": 1}]
}
```

(One element shown per array. Keys were sanitised in the cassette; the keys shown come from the web enums
[WEB], except `instructionTypeKey`, which is UNCERTAIN.) Recommended: call this once and cache it, as the
web app does; the save serializer copies these exact objects into steps.

### 4.2 Sport types

| id | key | displayOrder (cassette 2026-11) | other observed displayOrder | Designer label | Notes |
|---|---|---|---|---|---|
| 1 | `running` | 1 | 1 | Run (wheelchair mode: "Push-Run Speed") | |
| 2 | `cycling` | 2 | 2 | Bike (wheelchair mode: "Hand cycling") | |
| 3 | `other` | 13 | 13 [S3] | "Custom" (interval step label "Go") | catch-all |
| 4 | `swimming` | 4 | **3** (S6 capture 2025-07, S7 harvest 2026-07, S2, S3) | "Pool Swim" / "Lap Swimming" | pool only |
| 5 | `strength_training` | 3 | 4 (S3: "what its own client sends"), 5 (S2) | Strength Training | |
| 6 | `cardio_training` | 6 | 6 | Cardio | |
| 7 | `yoga` | 8 | 8 | Yoga | |
| 8 | `pilates` | 9 | 9 | Pilates | |
| 9 | `hiit` | 7 | 7 | HIIT | `subSportType` |
| 10 | `multi_sport` | 5 | 5 [S3], 10 [S2] | Multisport | ≥2 segments; single segment → 400 [S5 c7d22e7] |
| 11 | `mobility` | 10 | 10 | Mobility | |
| 12 | `walking` | **not listed** | – | "Walk" | In the web enum, but the designer only offers it to users with a walk-coach role (`es.R$(isWheelchairMode, userHasWalkCoachRole)`, `ei.fbd38fcd@171669`; capability `walkWorkoutCapable`, `za.0fb80397@81517`). Uploading id 12 is stored as `walking` [LIVE S5 commit c7d22e7]. UNCERTAIN on-device support; prefer `running`/`other` unless the account is walk-capable. |
| 13 | `rucking` | 12 | 12 | Rucking | |

* `displayOrder` disagreements are harmless: Garmin accepts any value and rewrites it [LIVE S3 webapp-validation L244].
* **No hiking or e-bike sport.** Ids 17/18 (activity-type ids that python-garminconnect used for walking/hiking) are accepted but stored as `{"sportTypeId":0,"sportTypeKey":null}` [LIVE S3 webapp-validation L220-232]. Ids 14-25 upload but come back with no sport [LIVE S5 c7d22e7]. python-garminconnect now raises for walking/hiking (`api/workouts.py` L250-278).
* Garmin canonicalises the sport by **id** and ignores the key sent [LIVE S5 c7d22e7].
* Device capability flags behind each sport [WEB `za.0fb80397@81517`]: `workoutCapable`, `runningWorkoutCapable`, `cyclingWorkoutCapable`, `swimWorkoutCapable`, `customWorkoutCapable`, `strengthWorkoutCapable`, `cardioWorkoutCapable`, `yogaWorkoutCapable`, `pilatesWorkoutCapable`, `hiitWorkoutCapable`, `multisportWorkoutCapable`, `mobilityWorkoutCapable`, `walkWorkoutCapable`, `ruckingWorkoutsCapable`.

### 4.3 Step types [WEB `za.0fb80397@85397`, CASSETTE ids]

| id | key | displayOrder | Use |
|---|---|---|---|
| 1 | `warmup` | 1 | |
| 2 | `cooldown` | 2 | |
| 3 | `interval` | 3 | the work step. Designer labels it Run / Bike / Go / **Exercise** (strength, cardio, HIIT, yoga, pilates, mobility) / Drill (swim) |
| 4 | `recovery` | 4 | also used for running "Walk" steps (6.1) |
| 5 | `rest` | 5 | |
| 6 | `repeat` | 6 | RepeatGroupDTO only |
| 7 | `other` | 7 | |
| 8 | `main` | 8 | swim working sets ("Swim") |

The web enum also has `interval_walk`, a UI-only type that is serialised as `recovery` + `RUN/WALK` (6.1).

### 4.4 End condition types (`endCondition`) [WEB `za.0fb80397@85397` + `r0.1cf26918@1040435`; displayable from CASSETTE]

| id | key | displayable | `endConditionValue` | Notes |
|---|---|---|---|---|
| 1 | `lap.button` | true | null | until Lap pressed |
| 2 | `time` | true | seconds | also time-based repeat groups |
| 3 | `distance` | true | **metres** | `preferredEndConditionUnit` = display unit |
| 4 | `calories` | true | kcal | |
| 5 | `power` | true | watts | `endConditionCompare` `"gt"`/`"lt"` |
| 6 | `heart.rate` | true | bpm | compare likely `gt`/`lt` (UNCERTAIN) |
| 7 | `iterations` | **false** | count | repeat groups only |
| 8 | `fixed.rest` | true | seconds | swim "Rest Time" countdown (designer default 30) |
| 9 | `fixed.repetition` | true | seconds | swim "Send-Off Time" / "Fixed Repetition Time" (designer default 120) on rest steps. garminconnect-js describes it as "pool lengths"; the web app contradicts that. |
| 10 | `reps` | true | count | strength/cardio/HIIT/pilates/mobility |
| 11 | `training.peaks.tss` | false | TSS | imports only |
| 12 | `repetition.time` | false | seconds (UNCERTAIN) | |
| 13 | `time.at.valid.cda` | false | seconds (UNCERTAIN) | |
| 14 | `power.last.lap` | false | watts (UNCERTAIN) | |
| 15 | `max.power.last.lap` | false | watts (UNCERTAIN) | |
| 16 | `repetition.swim.css.offset` | true | seconds offset (UNCERTAIN) | swim "CSS-Based Send-Off Time" |
| 17 | `velocity.loss` | true | % | velocity-based training (VBT) |
| 18 | `custom.velocity` | true | m/s range | VBT |
| 19 | `vbt.velocity.zone` | true | zone 1-5 | VBT |
| 20 | `velocity.min` | true | m/s | VBT |
| 21 | `peak.velocity.min` | true | m/s | VBT |
| 22 | `peak.velocity.loss` | true | % | VBT |
| 23 | `custom.peak.velocity` | true | m/s range | VBT |
| 24 | `power.loss` | true | % | VBT |

The VBT conditions only appear in the strength designer for exercises listed in `vbtConfig.json` (7.6).
Do not expose them in the tool.

### 4.5 Target types (`targetType` / `secondaryTargetType`) [WEB `za.0fb80397@85397`, CASSETTE ids]

| id | key | `targetValueOne` / `targetValueTwo` | Designer offers it for |
|---|---|---|---|
| 1 | `no.target` | – | all |
| 2 | `power.zone` | `zoneNumber` 1-7, **or** watts low/high, **or** % FTP low/high + `targetValueUnit {"unitKey":"percent"}` | run (running-power devices), bike, rucking |
| 3 | `cadence` | rpm (bike) / spm (run) low/high | run, bike, other, rucking |
| 4 | `heart.rate.zone` | `zoneNumber` 1-5, **or** bpm low/high | run, bike, other, rucking, HIIT (zone only) |
| 5 | `speed.zone` | m/s low/high | bike, other |
| 6 | `pace.zone` | m/s, **One = faster (bigger), Two = slower** | run, other, rucking; swim (secondary, single value) |
| 7 | `grade` | % low/high | not in designer; primary works [LIVE S3], secondary stores value×10 (bug) |
| 8 | `heart.rate.lap` | bpm (UNCERTAIN) | not offered |
| 9 | `power.lap` | watts (UNCERTAIN) | not offered |
| 10 | `power.3s` | watts (UNCERTAIN) | not offered |
| 11 | `power.10s` | watts (UNCERTAIN) | not offered |
| 12 | `power.30s` | watts (UNCERTAIN) | not offered |
| 13 | `speed.lap` | m/s (UNCERTAIN) | not offered |
| 14 | `swim.stroke` | ? | not offered |
| 15 | `resistance` | trainer level low/high | not offered; stored fine [LIVE S3] |
| 16 | `power.curve` | % of power-curve value + `powerCurveRange` 10, `powerCurveDuration` (1,2,5,10,20,30,60,120,300,600,1200,1800,3600,7200 s), `powerCurveScale` (UNCERTAIN) | bike |
| 17 | `swim.css.offset` | secondary only: offset seconds −60…+60 (per 100), Two = 0 | swim [LIVE S2 #456] |
| 18 | `swim.instruction` | secondary (swim): instruction id (4.7), Two = 0 | swim ("Effort-Based") |
| 19 | `instruction` | walk effort id (4.8), Two = 0 | running "Walk" steps, walking |
| 20 | `velocity.loss` | % + percent unit | strength VBT |
| 21 | `custom.velocity` | m/s range (default 0.75-1.0) | strength VBT |
| 22 | `vbt.velocity.zone` | zone 1-5 (0.1-0.49 / 0.5-0.74 / 0.75-0.99 / 1-1.3 / 1.31-1.75 m/s) | strength VBT |
| 23 | `power.loss` | % + percent unit | strength VBT |
| 24 | `velocity.min` | m/s | strength VBT |
| 25 | `peak.velocity.min` | m/s | strength VBT |
| 26 | `peak.velocity.loss` | % + percent unit | strength VBT |
| 27 | `custom.peak.velocity` | m/s range | strength VBT |

`power.between` and `heart.rate.between` (used in S5's docs and issue #155) are **not Garmin keys**. S5's
advice to send absolute watts as id 6 + `power.between` would be canonicalised by id to `pace.zone`
(watts read as m/s). Use id 2 `power.zone` with watt bounds (S2 `CustomPowerTarget`; S3 live).

### 4.6 Intensity types

`workoutIntensityTypes`: 1 `active`, 2 `rest`, 3 `warmup`, 4 `cooldown` (ids from S3 `types/workouts.ts`
L172-177, keys from [WEB] `IntensityTypes`). No observed step field carries intensity; the FIT export
derives it from `stepType`. Not needed in the payload.

### 4.7 Swim enums (ids from S3 live read of `/workout/types`; keys from [WEB] `za.0fb80397` module `BNv`)

**Stroke (`strokeType` → `{strokeTypeId, strokeTypeKey, displayOrder}`)**

| id | key | Label |
|---|---|---|
| 0 | `null` | none (GET default on non-swim steps) |
| 1 | `any_stroke` | Any Stroke / Choice |
| 2 | `backstroke` | Backstroke |
| 3 | `breaststroke` | Breaststroke |
| 4 | `drill` | Drill |
| 5 | `fly` | Fly / Butterfly |
| 6 | `free` | Free / Freestyle |
| 7 | `individual_medley` | IM |
| 8 | `mixed` | Mixed |
| 9 | `individual_medley_by_round` | IM by Round |
| 10 | `reverse_individual_medley_by_round` | Reverse IM Order (RIMO) |

**Drill (`drillType` → `{drillTypeId, drillTypeKey, displayOrder}`)**: 1 `kick`, 2 `pull`, 3 `drill`.

**Equipment (`equipmentType` → `{equipmentTypeId, equipmentTypeKey, displayOrder}`)**: 1 `fins`,
2 `kickboard`, 3 `paddles`, 4 `pull_buoy`, 5 `snorkel`. "None" can be sent as omitted (S2/S3), `{}`
(what the web serializer produces from key `no.equipment`), all-null (S7 harvest), or id 0 (GET).
There is one equipment object per step, so pull buoy and paddles cannot be combined.

**Swim instruction (`swim.instruction` target value)**: 1 recovery, 2 very easy, 3 easy, 4 moderate,
5 hard, 6 very hard, 7 all out, 8 fast, 9 ascend, 10 descend (ids from S3 L68-79). The designer offers
1, 3, 4, 5, 6, 7, 9, 10 (`za.0fb80397@41973`). String keys are UNCERTAIN; only the numeric value is sent
in `secondaryTargetValueOne`.

### 4.8 Walk effort (`instruction` target value) [WEB `za.0fb80397@54306`]

`3` = Easy, `11` = Brisk, `12` = Speed. Defaults: a walking warm-up uses 3, an interval uses 11
(`za.0fb80397` default-steps builder).

### 4.9 Units

| Use | Object |
|---|---|
| Pool, metres | `{"unitId":1,"unitKey":"meter","factor":100}` [WEB] |
| Pool, yards | `{"unitId":230,"unitKey":"yard","factor":91.44}` [WEB] |
| Weight, kg | `{"unitId":8,"unitKey":"kilogram","factor":1000.0}` [S2, S5, S7, S9; LIVE readback S3] |
| Weight, lb | web sends `{"unitKey":"pound"}` only; readback shows `unitKey:"pound"` [LIVE S3]; pound `unitId` UNCERTAIN |
| Distance display (`preferredEndConditionUnit`) | `{"unitKey":"meter"|"kilometer"|"mile"|"yard"}`; key-only is what the designer sends; `meter` full form `{"unitId":1,"unitKey":"meter","factor":100.0}` (S9) |
| Percent (% FTP, VBT) | send `{"unitKey":"percent"}`; stored as `{"unitId":253,"unitKey":"percent","factor":1.0}` (S5 issue #369, single source, UNCERTAIN) |
| `estimatedDistanceUnit` | `{"unitKey":"kilometer"|"mile"|null}` |

`factor` converts Garmin's base unit (cm, g) to the named unit. Values are expressed in the named unit.

### 4.10 Other string enums [WEB `r0.1cf26918@1040435`]

* `subSportType` (HIIT): `TABATA`, `EMOM`, `AMRAP`, `GENERIC`. The FIT SDK has matching `sub_sport` values amrap 73, emom 74, tabata 75, hiit 70.
* `endConditionCompare`: `gt` (Above), `lt` (Below).
* `relativeWeight` (load category): `LIGHT`, `MODERATE`, `HEAVY`, `VERY_HEAVY`.
* Weight modes (UI): `not_set`, `manual` (`weightValue`), `benchmark_scaled` (`benchmarkKey` + `benchmarkPercentage`), `load_category` (`relativeWeight`).
* `estimateType`: `TIME_ESTIMATED`, `DISTANCE_ESTIMATED`, `TIME_AND_DISTANCE_ESTIMATED`.

---

## 5. Target encoding rules

1. **Zone vs custom.** Zone: `targetType` heart.rate.zone/power.zone + `zoneNumber`. When the user picks a zone, the designer *also* fills `targetValueOne/Two` with that zone's bpm/W bounds (`za.0fb80397@43135` fn `L`, `@46022`). On load it treats a step as a zone whenever `zoneNumber > -1` (`za.0fb80397` fn `F`). Sending only `zoneNumber` works [LIVE S2, S3, S5]. Custom: bounds and no `zoneNumber`; if both are present the zone wins and the range is dropped [LIVE S5 workouts.py L977-978].
2. **Pace (`pace.zone`, id 6)**: speeds in m/s. `targetValueOne` = faster pace = larger speed, `targetValueTwo` = slower.
   * The designer's default for a new pace target is One = 5:30/km (or 8:30/mi), Two = 6:00/km (or 9:30/mi) (`za.0fb80397@44247`). It converts typed paces with `convertPaceToMetersPerSecond` (`@46022`) and swaps the pair whenever the displayed "from" pace exceeds "to" (`ei.fbd38fcd@106465`).
   * S3 captured 8:30-9:30/mi as `targetValueOne 3.1556`, `targetValueTwo 2.8234` [LIVE].
   * min/km → m/s: `1000 / seconds`. min/mi: `1609.344 / seconds`.
   * python-garminconnect puts the slower speed first (`workout.py` L409-417, sample `test_data/sample_running_workout.py` L40-43). Garmin stores it, but it is the reverse of the designer. Follow the designer.
3. **Speed (`speed.zone`)**: m/s, low then high (km/h ÷ 3.6, mph × 0.44704).
4. **HR / power / cadence / grade / resistance**: low then high, plain units.
5. **% FTP power**: `power.zone` + bounds in percent + `targetValueUnit {"unitKey":"percent"}` (`za.0fb80397@46022`: `targetValueUnit = isPercentFTP ? {unitKey:"percent"} : …`). Without the unit Garmin reads the numbers as watts (S5 #369).
6. **Secondary target**: same encoding in `secondaryTargetType`, `secondaryTargetValueOne/Two`, `secondaryZoneNumber`, `secondaryTargetValueUnit`. Bike designer exposes it [LIVE S3]; for swimming the *only* intensity target goes there (`za.0fb80397@18129`: label "intensity target" when sport is swimming). Grade as secondary comes back with value One ×10 [LIVE S3 WORKOUTS.md L123-126]; avoid.
7. **Swim pace**: secondary `pace.zone`, single value `secondaryTargetValueOne = 100 / sec_per_100m` (yards: `91.44 / sec_per_100yd`), `secondaryTargetValueTwo = null` (`za.0fb80397@46022`).
8. **CSS offset**: secondary `swim.css.offset` (17), `secondaryTargetValueOne = ±seconds`, `secondaryTargetValueTwo = 0` [LIVE S2 `workout.py` L420-438, CHANGELOG #456].

---

## 6. Per-sport reference (designer options from `za.0fb80397` configs; sport→config map at `@70531`)

The designer's limits are UI limits. The server may accept more (UNCERTAIN), but staying inside them
keeps workouts editable in Connect and loadable on watches.

### 6.1 Running (1)
* Steps: warmup, interval ("Run"), recovery, rest, cooldown, other, **Walk**. Max 100 steps; repeat 2-40 (default 2) (config `K@61442`).
* Durations: time, distance, lap.button, calories, heart.rate.
* Targets: no.target, pace.zone, cadence, HR zone or custom bpm, `instruction` walk effort (Walk steps only), power zone or custom watts (running-power devices).
* **Walk step** (run/walk workouts): serialised as `stepType recovery(4)` + `"category":"RUN","exerciseName":"WALK"` (save serializer `ei.fbd38fcd@211007`; loader turns it back into "Walk", `za.0fb80397@83899`). `RUN` catalog keys: `JOG`, `RUN`, `RUN_OR_WALK`, `SPRINT`, `WALK`.

### 6.2 Cycling (2)
* Steps as running minus Walk; durations add **power** (with `endConditionCompare`) (config `b@63474`).
* Targets: no.target, speed.zone, cadence, power.curve, HR zone/custom, power zone/custom watts/% FTP. Secondary target supported.
* Designer defaults: cadence 80-90, custom power FTP±10 W.

### 6.3 Swimming (4), pool only (config `A@4940` area)
* Workout-level `poolLength` + `poolLengthUnit`; designer allows 14-150 m/yd (or "Unspecified" = null). Distance steps should be multiples of the pool length (designer error `workout_step_duration_pool_length_multiplier`). Max step distance 10 000.
* Steps: warmup, **main** ("Swim"), cooldown, rest, interval (drill steps per S7 harvest `swim.go` L127). The designer auto-adds rests after swim steps.
* Swim step durations: distance (metres), time, lap.button. Rest durations: lap.button, fixed.rest (s), fixed.repetition (send-off, s), repetition.swim.css.offset (CSS send-off).
* Per step: `strokeType`, optional `drillType`, optional `equipmentType`, `preferredEndConditionUnit {unitKey: pool unit}` on distance steps (`ei.fbd38fcd@216149`). A new swim step defaults to `strokeType any_stroke` and `equipmentType {0,null}` (`za.0fb80397@32543`).
* Intensity target in **secondary** fields: no.target, swim.instruction, pace.zone (single value), swim.css.offset.
* Rest steps carry no stroke, equipment or targets: converting a step to Rest nulls them and sets lap.button (`za.0fb80397@35883`).
* Kick sets: S6 uses `strokeType drill(4)` + `drillType kick(1)`, because a kick length has no arm strokes and a `free` step "never reaches its distance" (S6 `parser.ts` L24-33). Newer "pool swim 2" devices expose a separate Drill field next to the stroke (`za.0fb80397@33657`).
* Repeats work [LIVE S3; S6 uses `skipLastRestStep: true`]. S7 reports repeats "collapse silently on the watch" and expands them instead (`swim.go` L9-11): anecdotal, device-specific (UNCERTAIN).
* **Open water: no workout type.** Use `swimming` with `poolLength: null` only if the watch supports it (UNCERTAIN), or `other`.

### 6.4 Strength training (5) (config `A@7388`)
* Steps: warmup, interval ("Exercise"), cooldown, rest, other (no recovery offered). Max 100; repeat = "Sets" 2-40, default 3.
* Exercise durations: reps, time, calories, lap.button, heart.rate (+ VBT conditions for VBT exercises). Rest durations: time, lap.button, heart.rate.
* Fields: `category` + `exerciseName` from `Exercises.json`. A new warm-up step defaults to `category "CARDIO", exerciseName "CARDIO"` (`za.0fb80397@32543`). Rest steps drop category and exercise (`za.0fb80397` fn `Q`).
* **Weight**: `weightValue` in the user's unit + `weightUnit` [WEB `ei.fbd38fcd@118299`: `r({weightValue: M.parse(input), weightUnit: {unitKey: S}})`, S = `kilogram`/`pound`]. Garmin stores whole grams internally: 9.0718474 kg reads back 9.071; "20 lbs" reads back 19.998 lb [LIVE S3 L116-120]. Designer bounds 0.1-453.5 kg / 0.1-999.9 lb (`za.0fb80397@85270`). python-garminconnect sends kg×1000 with the kilogram unit (`workout.py` L100-102, L723-725), which would display as 1000× the weight. Treat as a bug (UNCERTAIN until checked in the Connect UI).
* Adding a weight to a bodyweight exercise can switch it to its weighted counterpart (`PUSH_UP` → `WEIGHTED_PUSH_UP`) [LIVE S3]; `Exercises.json` `counterpart` gives the mapping.
* "Sets" = RepeatGroupDTO of [exercise, rest] (designer "Add Sets"; S2 `create_strength_set` L839-868; S5 builders L504-532). Supersets = several exercises in one group.
* Optional: `isMinReps: true` (Reps+), `relativeWeight`, `benchmarkKey`/`benchmarkPercentage`, `description` (form cue) [LIVE S2 #466].

### 6.5 Cardio (6) (config `v@59880`)
* Steps: warmup, interval ("Exercise"), cooldown, recovery, rest, other; repeat label "Circuits" 2-40.
* Exercise durations: reps, time, calories, lap.button, heart.rate; rest: time, lap.button, heart.rate.
* Fields: exercise (Exercises.json), duration, weight. No intensity target.

### 6.6 HIIT (9) (config at `za.0fb80397@534`)
* `subSportType: "GENERIC"` for custom HIIT. Garmin-made AMRAP/EMOM/TABATA workouts become GENERIC once edited in the web designer ("Editing this workout will change the HIIT type from {0} to Custom").
* Steps: warmup, interval ("Exercise"), cooldown, rest, recovery, other; max 100.
* Exercise durations: reps, time, lap.button, calories, heart.rate. **Time is removed inside a time-based repeat** ("Time-based steps are not allowed within repeats"). Rest: time, lap.button, heart.rate.
* Targets: no.target, HR zone. Weight allowed.
* Repeats: iterations ("Rounds" 2-40) or **time** ("Repeat Until Time Is", 1-86399 s, default 600 → `numberOfIterations: null`, `endCondition time`, `endConditionValue` seconds) [WEB][LIVE S3].
* The designer requires an exercise on every non-rest step (`isExerciseRequiredBasedOnStepType: () => true`). Server enforcement UNCERTAIN.

### 6.7 Yoga (7) (config `S@56756`)
* **Max 250 steps**; repeat "Rounds" 2-40.
* Exercise durations: time, calories, heart.rate, lap.button (**no reps**); rest: time, heart.rate, lap.button.
* Fields: exercise from **`Yoga.json`** (categories `POSE`, `MOVE`, `CORE`, `PLANK`, …); no weight, no target.
* POSE/MOVE are accepted by the API and stored intact [LIVE S3 types/workouts.ts L155-159]. S3's own yoga example puts pose names in `notes` instead; that is not what the designer does.

### 6.8 Pilates (8) (config `m@58245`)
* Max 100; "Rounds". Exercise durations: reps, time, calories, heart.rate, lap.button. Catalog **`Pilates.json`** (same 202 keys as Yoga.json, with muscle data). E.g. `CORE/THE_HUNDRED`, `CORE/ROLL_UP`, `CORE/TEASER`, `MOVE/SAW`.

### 6.9 Mobility (11) (config `h@65451`)
* As Pilates; catalog **`Mobility.json`** (`WARM_UP`, `POSE`, `MOVE`, `HIP_STABILITY`, …).

### 6.10 Walking (12) (config `A@10382`, gated, see 4.2)
* Durations: time, distance, lap.button, calories, heart.rate. Targets include `instruction` walk effort (3/11/12).

### 6.11 Rucking (13) (config `x@67086`)
* Durations: time, distance, lap.button, calories, heart.rate. Targets: pace, cadence, HR zone/custom, power zone/custom.
* Fields: duration, **weight (labelled "Pack Weight")**, intensity target (`za.0fb80397` fn `U`; `ei.fbd38fcd` label `units:label_pack_weight`). S3 states there is no load field; the web code shows otherwise.

### 6.12 Other / "Custom" (3) (config `w@55011`)
* Durations: time, distance, lap.button, calories, heart.rate. Targets: pace, speed, cadence, HR zone/custom.

### 6.13 Multi-sport (10)
* One segment per leg, each with its own `sportType` (any of the above); **≥2 legs** (single segment → 400 [S5 probe]), ≤25 legs, ≤250 steps total (translations `workout.multi.sport.alert.*`).
* `stepOrder` continues across segments [LIVE S3]. `isSessionTransitionEnabled` toggles transition steps. Swim legs share one pool size.
* "Triathlon" or "brick" are just multi_sport workouts.

---

## 7. Exercise catalogs (public, no login)

### 7.1 Files and sport mapping [WEB `ei.fbd38fcd@238973`]

```
GET https://connect.garmin.com/web-data/exercises/{Exercises|Yoga|Pilates|Mobility}{WithWheelchair?}.json
  Pilates → Pilates.json, Yoga → Yoga.json, Mobility → Mobility.json,
  strength_training / cardio_training / hiit / default → Exercises.json
  wheelchair mode → *WithWheelchair.json
also: /web-data/exercises/vbtConfig.json, /ExercisePriorityList.json, /exerciseToEquipments.json
display names: https://connect.garmin.com/web-translations/exercise_types/exercise_types.properties (.json variant too)
```

All returned HTTP 200 `application/json` (or `text/plain`) without cookies on 2026-12-03.
`Exercises.json`: 297 371 bytes, `last-modified: Thu, 19 Nov 2026 21:15:09 GMT`, etag `"4899b-660a79f54dfe8"`.
Raw files are saved in `(local research cache) exercises/`.

### 7.2 Structure

```json
{
  "categories": {
    "BENCH_PRESS": {
      "primaryMuscles": ["CHEST"],
      "secondaryMuscles": ["SHOULDERS", "TRICEPS"],
      "exercises": {
        "BARBELL_BENCH_PRESS": {"primaryMuscles": ["CHEST"], "secondaryMuscles": ["SHOULDERS", "TRICEPS"]},
        "PUSH_UP_EXAMPLE_KEY": {"isBodyWeight": true, "counterpart": "WEIGHTED_…", "primaryMuscles": [], "secondaryMuscles": []}
      }
    }
  }
}
```

(The second exercise is illustrative.) Per exercise: `primaryMuscles`, `secondaryMuscles`, and optionally
`isBodyWeight` (379 entries in Exercises.json) and `counterpart` (716, bodyweight↔weighted pairs).
Category-level muscle arrays are present on 37 of 47 categories. Yoga.json entries are mostly `{}` with no
muscle data.

Muscle keys (17): ABDUCTORS, ABS, ADDUCTORS, BICEPS, CALVES, CHEST, FOREARM, GLUTES, HAMSTRINGS, HIPS,
LATS, LOWER_BACK, OBLIQUES, QUADS, SHOULDERS, TRAPS, TRICEPS. Display names are `muscle_type_*` in the
properties file.

### 7.3 Counts (2026-12-03)

| File | Categories | Exercises |
|---|---|---|
| Exercises.json | 47 | 1536 |
| ExercisesWithWheelchair.json | 48 (+MOVE) | 1576 |
| Yoga.json | 11 (POSE 85, MOVE 65, CORE 32, PLANK 7, HIP_RAISE 4, FLYE 2, LATERAL_RAISE 2, SQUAT 2, TRICEPS_EXTENSION 1, PUSH_UP 1, HYPEREXTENSION 1) | 202 |
| YogaWithWheelchair.json | 13 (+SHRUG, WARM_UP) | 250 |
| Pilates.json | 11 (**identical key set to Yoga.json**) | 202 |
| PilatesWithWheelchair.json | 13 | 249 |
| Mobility.json | 15 (WARM_UP 83, POSE 43, MOVE 24, BANDED_EXERCISES 21, HIP_STABILITY 19, LUNGE 18, CALF_RAISE 15, HIP_RAISE 14, HYPEREXTENSION 13, SQUAT 13, CORE 11, SUSPENSION 5, FLYE 2, LATERAL_RAISE 2, HIP_SWING 1) | 284 |
| MobilityWithWheelchair.json | 16 (+CARDIO) | 310 |
| **Union of all eight** | **49** | **1853** distinct (category, exercise) pairs |
| exerciseToEquipments.json | 49 | 1813 (+ `equipmentKeys`; 12 pairs not in the catalogs) |

Exercises.json per-category counts: BANDED_EXERCISES 44, BATTLE_ROPE 29, BENCH_PRESS 29, BIKE_OUTDOOR 1,
CALF_RAISE 22, CARDIO 23, CARRY 10, CHOP 24, CORE 56, CRUNCH 87, CURL 48, DEADLIFT 27, ELLIPTICAL 1,
FLOOR_CLIMB 1, FLYE 9, HIP_RAISE 44, HIP_STABILITY 36, HIP_SWING 5, HYPEREXTENSION 39, INDOOR_BIKE 3,
LADDER 2, LATERAL_RAISE 35, LEG_CURL 14, LEG_RAISE 23, LUNGE 93, OLYMPIC_LIFT 33, PLANK 131, PLYO 40,
PULL_UP 46, PUSH_UP 89, ROW 53, RUN 5, RUN_INDOOR 2, SANDBAG 20, SHOULDER_PRESS 31,
SHOULDER_STABILITY 37, SHRUG 21, SIT_UP 41, SLED 7, SLEDGE_HAMMER 3, SQUAT 104, STAIR_STEPPER 1,
SUSPENSION 33, TIRE 2, TOTAL_BODY 19, TRICEPS_EXTENSION 43, WARM_UP 70.

python-garminconnect's `garminconnect/exercises.py` (1527 rows, 47 categories) was scraped from the
picker HTML (`scripts/generate_exercises.py`) and has the same category set. garminconnect-js's
`src/exercises.ts` holds "1830 verified names across 51 categories" (translations + live upload checks).

### 7.4 Mapping to workout JSON

* `step.category` = category key, `step.exerciseName` = exercise key, both verbatim (SCREAMING_SNAKE). Some genuine keys start with `_` (`CALF_RAISE/_3_WAY_CALF_RAISE`); the form without the underscore is rejected [S3 WORKOUTS.md L284-286].
* Category-only steps are valid. On GET the designer shows `exerciseName || category` (`za.0fb80397` fn `ea`/`O7`), and 30 categories contain an exercise whose key equals the category (e.g. `PUSH_UP/PUSH_UP`, `SQUAT/SQUAT`), the "generic" entry.
* Use the catalog for the workout's sport (7.1). Yoga/pilates/mobility steps use `POSE`/`MOVE` etc. from their own files.
* **Categories the API accepts** [LIVE S3 `types/workouts.ts` L98-160, 53 values]: the 47 Exercises.json categories plus `POSE`, `MOVE`, `INDOOR_ROW`, `BIKE`, `STRETCH`, `UNKNOWN` (the last three have no exercise names).
* **Rejected** with `400 "Invalid category"` for the whole upload, e.g. `COOL_DOWN`, `YOGA`, `PILATES`, `MOBILITY`, `BURPEE`, `KETTLEBELL`, `MOUNTAIN_CLIMBER`, `CHEST`, `LEGS`, `CLEAN`, `SNATCH` [LIVE S3], and `UNASSIGNED`, `OTHER` [LIVE S5 builders L459-463].
* An unknown or mismatched `exerciseName` (e.g. `SQUAT/BARBELL_BENCH_PRESS`) is stored as `""` with no error [LIVE S3 WORKOUTS.md L219-228; S5 L455-457]. **Validate client-side**, then read back and check `exerciseName` is non-empty.
* FIT SDK `exercise_category` codes (for FIT tooling): 0 bench_press, 1 calf_raise, 2 cardio, 3 carry, 4 chop, 5 core, 6 crunch, 7 curl, 8 deadlift, 9 flye, 10 hip_raise, 11 hip_stability, 12 hip_swing, 13 hyperextension, 14 lateral_raise, 15 leg_curl, 16 leg_raise, 17 lunge, 18 olympic_lift, 19 plank, 20 plyo, 21 pull_up, 22 push_up, 23 row, 24 shoulder_press, 25 shoulder_stability, 26 shrug, 27 sit_up, 28 squat, 29 total_body, 30 triceps_extension, 31 warm_up, 32 run, 33 bike, 34 cardio_sensors, 35 move, 36 pose, 37 banded_exercises, 38 battle_rope, 39 elliptical, 40 floor_climb, 41 indoor_bike, 42 indoor_row, 43 ladder, 44 sandbag, 45 sled, 46 sledge_hammer, 47 stair_stepper, 49 suspension, 50 tire, 52 run_indoor, 53 bike_outdoor, 65534 unknown (S11 `src/profile.js`).

### 7.5 Display names

`exercise_types.properties` has 3553 entries: 1954 `{CATEGORY}_{EXERCISE}=Name` (the most specific
form), 1534 legacy `exercise_type_{EXERCISE}`, 48 `category_type_{CATEGORY}`, 17 `muscle_type_*`.

* Look up `{CAT}_{EX}` first, then `exercise_type_{EX}`. The legacy keys collide across categories: `exercise_type_PLANK` = "Plank Pose" (yoga) while `PLANK_PLANK` = "Plank".
* Coverage: 1533/1536 strength exercises have `{CAT}_{EX}`. Three have no name at all: `CARDIO/CROSS_COUNTRY_SKI_MACHINE`, `SLED/PULL`, `TOTAL_BODY/BURPEE_BROAD_JUMP`. All yoga, pilates and mobility entries are covered.
* Category names: `category_type_{CAT}`, or `{CAT}_{CAT}` (e.g. `POSE_POSE=Pose`, `MOVE_MOVE=Move`, which have no `category_type_` entry).
* Examples: `POSE_DOWNWARD_FACING_DOG=Downward Facing Dog Pose`, `CORE_THE_HUNDRED=The Hundred`, `SHOULDER_PRESS/OVERHEAD_BARBELL_PRESS` is shown as "Barbell Overhead Press" [S3].

### 7.6 Auxiliary files

* `vbtConfig.json`: 85 `{category, exercise, releaseStage: RELEASE(55)|BETA(30), minimalVelocityThreshold}`. These exercises get VBT conditions and targets.
* `ExercisePriorityList.json`: 455 `{rank, categoryKey, exerciseKey, string}`, popularity order (1 Barbell Bench Press, 2 Barbell Back Squat, 3 Barbell Deadlift…). Useful for fuzzy-match ranking.
* `exerciseToEquipments.json`: `[{exerciseCategoryKey, exercisesInCategory:[{exerciseKey, primaryMuscles, secondaryMuscles, equipmentKeys}]}]`. 33 equipment keys: ANKLE_WEIGHT, BAND, BARBELL, BATTLE_ROPE, BENCH, BIKE, BOSU_BALL, BOX, CABLE_MACHINE, DUMBBELL, EZ_BAR, FOAM_ROLLER, JUMP_ROPE, KETTLEBELL, MACHINE, MAT, MEDICINE_BALL, OTHER, PACK_WEIGHT, PLATE, PULLUP_BAR, RINGS, ROPE, ROWER, SANDBAG, SKI_MACHINE, SLED, SLIDING_DISC, SMITH_MACHINE, SQUAT_RACK, SWISS_BALL, TRX, WEIGHT_VEST.

### 7.7 Refresh recipe

```sh
mkdir -p exercises && cd exercises
for f in Exercises Yoga Pilates Mobility ExercisesWithWheelchair YogaWithWheelchair PilatesWithWheelchair MobilityWithWheelchair vbtConfig ExercisePriorityList exerciseToEquipments; do
  curl -sSf -o "$f.json" "https://connect.garmin.com/web-data/exercises/$f.json"; done
curl -sSf -o exercise_types.properties "https://connect.garmin.com/web-translations/exercise_types/exercise_types.properties"
# flatten: jq -r '.categories|to_entries[]|.key as $c|.value.exercises|keys[]|"\($c)/\(.)"' Exercises.json
```

---

## 8. Worked JSON examples (create bodies; numbers as Garmin returns them)

Enum objects use `displayOrder = id` (the cassette values for steps, conditions and targets). Every
example follows sections 3-6.

### A. Running intervals: pace targets + repeat group

Warm-up 10 min in HR zone 2, then 6 × (800 m at 4:00-4:10 /km, 90 s jog), cool-down until Lap.
4:00/km = 1000/240 = 4.1666667 m/s (faster, value One); 4:10/km = 1000/250 = 4.0 m/s.

```json
{
  "workoutName": "6 x 800 m @ 4:00-4:10/km",
  "description": "Track intervals, easy jog recoveries",
  "sportType": {"sportTypeId": 1, "sportTypeKey": "running", "displayOrder": 1},
  "workoutSegments": [
    {
      "segmentOrder": 1,
      "sportType": {"sportTypeId": 1, "sportTypeKey": "running", "displayOrder": 1},
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 1,
          "stepType": {"stepTypeId": 1, "stepTypeKey": "warmup", "displayOrder": 1},
          "description": "Easy jog",
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 600.0,
          "targetType": {"workoutTargetTypeId": 4, "workoutTargetTypeKey": "heart.rate.zone", "displayOrder": 4},
          "zoneNumber": 2
        },
        {
          "type": "RepeatGroupDTO",
          "stepOrder": 2,
          "stepType": {"stepTypeId": 6, "stepTypeKey": "repeat", "displayOrder": 6},
          "childStepId": 1,
          "numberOfIterations": 6,
          "endCondition": {"conditionTypeId": 7, "conditionTypeKey": "iterations", "displayOrder": 7, "displayable": false},
          "endConditionValue": 6.0,
          "smartRepeat": false,
          "skipLastRestStep": false,
          "workoutSteps": [
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 3,
              "childStepId": 1,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "endCondition": {"conditionTypeId": 3, "conditionTypeKey": "distance", "displayOrder": 3, "displayable": true},
              "endConditionValue": 800.0,
              "preferredEndConditionUnit": {"unitKey": "meter"},
              "targetType": {"workoutTargetTypeId": 6, "workoutTargetTypeKey": "pace.zone", "displayOrder": 6},
              "targetValueOne": 4.1666667,
              "targetValueTwo": 4.0
            },
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 4,
              "childStepId": 1,
              "stepType": {"stepTypeId": 4, "stepTypeKey": "recovery", "displayOrder": 4},
              "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
              "endConditionValue": 90.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1}
            }
          ]
        },
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 5,
          "stepType": {"stepTypeId": 2, "stepTypeKey": "cooldown", "displayOrder": 2},
          "endCondition": {"conditionTypeId": 1, "conditionTypeKey": "lap.button", "displayOrder": 1, "displayable": true},
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1}
        }
      ]
    }
  ]
}
```

Run/walk variant, a walk step [WEB]: put this inside a repeat instead of the recovery.

```json
{
  "type": "ExecutableStepDTO",
  "stepOrder": 4,
  "stepType": {"stepTypeId": 4, "stepTypeKey": "recovery", "displayOrder": 4},
  "category": "RUN",
  "exerciseName": "WALK",
  "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
  "endConditionValue": 120.0,
  "targetType": {"workoutTargetTypeId": 19, "workoutTargetTypeKey": "instruction", "displayOrder": 19},
  "targetValueOne": 11,
  "targetValueTwo": 0
}
```

(The `instruction`/Brisk target is optional; device support UNCERTAIN.)

### B. Cycling: power zones, custom watts, cadence secondary, % FTP

```json
{
  "workoutName": "Sweet spot 4 x 8 min",
  "sportType": {"sportTypeId": 2, "sportTypeKey": "cycling", "displayOrder": 2},
  "workoutSegments": [
    {
      "segmentOrder": 1,
      "sportType": {"sportTypeId": 2, "sportTypeKey": "cycling", "displayOrder": 2},
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 1,
          "stepType": {"stepTypeId": 1, "stepTypeKey": "warmup", "displayOrder": 1},
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 600.0,
          "targetType": {"workoutTargetTypeId": 2, "workoutTargetTypeKey": "power.zone", "displayOrder": 2},
          "zoneNumber": 1
        },
        {
          "type": "RepeatGroupDTO",
          "stepOrder": 2,
          "stepType": {"stepTypeId": 6, "stepTypeKey": "repeat", "displayOrder": 6},
          "childStepId": 1,
          "numberOfIterations": 4,
          "endCondition": {"conditionTypeId": 7, "conditionTypeKey": "iterations", "displayOrder": 7, "displayable": false},
          "endConditionValue": 4.0,
          "smartRepeat": false,
          "workoutSteps": [
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 3,
              "childStepId": 1,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
              "endConditionValue": 480.0,
              "targetType": {"workoutTargetTypeId": 2, "workoutTargetTypeKey": "power.zone", "displayOrder": 2},
              "zoneNumber": 4,
              "secondaryTargetType": {"workoutTargetTypeId": 3, "workoutTargetTypeKey": "cadence", "displayOrder": 3},
              "secondaryTargetValueOne": 85.0,
              "secondaryTargetValueTwo": 95.0
            },
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 4,
              "childStepId": 1,
              "stepType": {"stepTypeId": 4, "stepTypeKey": "recovery", "displayOrder": 4},
              "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
              "endConditionValue": 240.0,
              "targetType": {"workoutTargetTypeId": 2, "workoutTargetTypeKey": "power.zone", "displayOrder": 2},
              "targetValueOne": 120.0,
              "targetValueTwo": 150.0
            }
          ]
        },
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 5,
          "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
          "description": "88-94% FTP",
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 600.0,
          "targetType": {"workoutTargetTypeId": 2, "workoutTargetTypeKey": "power.zone", "displayOrder": 2},
          "targetValueOne": 88.0,
          "targetValueTwo": 94.0,
          "targetValueUnit": {"unitKey": "percent"}
        },
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 6,
          "stepType": {"stepTypeId": 2, "stepTypeKey": "cooldown", "displayOrder": 2},
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 300.0,
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1}
        }
      ]
    }
  ]
}
```

Step 5's % FTP encoding is confirmed by the web code but has a single live report (S5 #369), so it is UNCERTAIN.
A zone step (zone 4) plus cadence secondary was live-verified by S3 ("power.zone primary stored
zoneNumber… cadence secondary stored 80/90").

### C. Pool swim, 25 m: drills, equipment, rests, pace and CSS

1:45 /100 m = 100/105 = 0.95238095 m/s (single value, secondary). Steps 2, 5 and 8 show the three main
rest types.

```json
{
  "workoutName": "Swim 2000 technique + threshold",
  "sportType": {"sportTypeId": 4, "sportTypeKey": "swimming", "displayOrder": 3},
  "poolLength": 25.0,
  "poolLengthUnit": {"unitId": 1, "unitKey": "meter", "factor": 100.0},
  "workoutSegments": [
    {
      "segmentOrder": 1,
      "sportType": {"sportTypeId": 4, "sportTypeKey": "swimming", "displayOrder": 3},
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 1,
          "stepType": {"stepTypeId": 1, "stepTypeKey": "warmup", "displayOrder": 1},
          "endCondition": {"conditionTypeId": 3, "conditionTypeKey": "distance", "displayOrder": 3, "displayable": true},
          "endConditionValue": 400.0,
          "preferredEndConditionUnit": {"unitKey": "meter"},
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
          "strokeType": {"strokeTypeId": 1, "strokeTypeKey": "any_stroke", "displayOrder": 1}
        },
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 2,
          "stepType": {"stepTypeId": 5, "stepTypeKey": "rest", "displayOrder": 5},
          "endCondition": {"conditionTypeId": 1, "conditionTypeKey": "lap.button", "displayOrder": 1, "displayable": true},
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1}
        },
        {
          "type": "RepeatGroupDTO",
          "stepOrder": 3,
          "stepType": {"stepTypeId": 6, "stepTypeKey": "repeat", "displayOrder": 6},
          "childStepId": 1,
          "numberOfIterations": 4,
          "endCondition": {"conditionTypeId": 7, "conditionTypeKey": "iterations", "displayOrder": 7, "displayable": false},
          "endConditionValue": 4.0,
          "smartRepeat": false,
          "skipLastRestStep": true,
          "workoutSteps": [
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 4,
              "childStepId": 1,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "description": "Kick with board",
              "endCondition": {"conditionTypeId": 3, "conditionTypeKey": "distance", "displayOrder": 3, "displayable": true},
              "endConditionValue": 50.0,
              "preferredEndConditionUnit": {"unitKey": "meter"},
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
              "strokeType": {"strokeTypeId": 4, "strokeTypeKey": "drill", "displayOrder": 4},
              "drillType": {"drillTypeId": 1, "drillTypeKey": "kick", "displayOrder": 1},
              "equipmentType": {"equipmentTypeId": 2, "equipmentTypeKey": "kickboard", "displayOrder": 2}
            },
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 5,
              "childStepId": 1,
              "stepType": {"stepTypeId": 5, "stepTypeKey": "rest", "displayOrder": 5},
              "endCondition": {"conditionTypeId": 8, "conditionTypeKey": "fixed.rest", "displayOrder": 8, "displayable": true},
              "endConditionValue": 15.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1}
            }
          ]
        },
        {
          "type": "RepeatGroupDTO",
          "stepOrder": 6,
          "stepType": {"stepTypeId": 6, "stepTypeKey": "repeat", "displayOrder": 6},
          "childStepId": 2,
          "numberOfIterations": 8,
          "endCondition": {"conditionTypeId": 7, "conditionTypeKey": "iterations", "displayOrder": 7, "displayable": false},
          "endConditionValue": 8.0,
          "smartRepeat": false,
          "workoutSteps": [
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 7,
              "childStepId": 2,
              "stepType": {"stepTypeId": 8, "stepTypeKey": "main", "displayOrder": 8},
              "endCondition": {"conditionTypeId": 3, "conditionTypeKey": "distance", "displayOrder": 3, "displayable": true},
              "endConditionValue": 100.0,
              "preferredEndConditionUnit": {"unitKey": "meter"},
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
              "secondaryTargetType": {"workoutTargetTypeId": 6, "workoutTargetTypeKey": "pace.zone", "displayOrder": 6},
              "secondaryTargetValueOne": 0.95238095,
              "secondaryTargetValueTwo": null,
              "strokeType": {"strokeTypeId": 6, "strokeTypeKey": "free", "displayOrder": 6}
            },
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 8,
              "childStepId": 2,
              "stepType": {"stepTypeId": 5, "stepTypeKey": "rest", "displayOrder": 5},
              "description": "Send-off 2:00",
              "endCondition": {"conditionTypeId": 9, "conditionTypeKey": "fixed.repetition", "displayOrder": 9, "displayable": true},
              "endConditionValue": 120.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1}
            }
          ]
        },
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 9,
          "stepType": {"stepTypeId": 8, "stepTypeKey": "main", "displayOrder": 8},
          "description": "Pull, CSS +3 s",
          "endCondition": {"conditionTypeId": 3, "conditionTypeKey": "distance", "displayOrder": 3, "displayable": true},
          "endConditionValue": 200.0,
          "preferredEndConditionUnit": {"unitKey": "meter"},
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
          "secondaryTargetType": {"workoutTargetTypeId": 17, "workoutTargetTypeKey": "swim.css.offset", "displayOrder": 17},
          "secondaryTargetValueOne": 3.0,
          "secondaryTargetValueTwo": 0.0,
          "strokeType": {"strokeTypeId": 6, "strokeTypeKey": "free", "displayOrder": 6},
          "drillType": {"drillTypeId": 2, "drillTypeKey": "pull", "displayOrder": 2},
          "equipmentType": {"equipmentTypeId": 4, "equipmentTypeKey": "pull_buoy", "displayOrder": 4}
        },
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 10,
          "stepType": {"stepTypeId": 2, "stepTypeKey": "cooldown", "displayOrder": 2},
          "endCondition": {"conditionTypeId": 3, "conditionTypeKey": "distance", "displayOrder": 3, "displayable": true},
          "endConditionValue": 200.0,
          "preferredEndConditionUnit": {"unitKey": "meter"},
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
          "strokeType": {"strokeTypeId": 1, "strokeTypeKey": "any_stroke", "displayOrder": 1}
        }
      ]
    }
  ]
}
```

Swim instruction alternative for any swim step: `"secondaryTargetType": {"workoutTargetTypeId": 18,
"workoutTargetTypeKey": "swim.instruction", "displayOrder": 18}, "secondaryTargetValueOne": 5,
"secondaryTargetValueTwo": 0` (5 = hard).

`fixed.repetition` as send-off seconds is from the web code (labels plus default 120). The exact
on-device behaviour and whether it should also carry `preferredEndConditionUnit` are UNCERTAIN. The
pool-unit-change dialog says send-off steps follow the pool unit.

### D. Strength: 3 sets of barbell bench press, 60 kg × 8, 90 s rest

```json
{
  "workoutName": "Bench 3 x 8 @ 60 kg",
  "sportType": {"sportTypeId": 5, "sportTypeKey": "strength_training", "displayOrder": 4},
  "workoutSegments": [
    {
      "segmentOrder": 1,
      "sportType": {"sportTypeId": 5, "sportTypeKey": "strength_training", "displayOrder": 4},
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 1,
          "stepType": {"stepTypeId": 1, "stepTypeKey": "warmup", "displayOrder": 1},
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 300.0,
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
          "category": "CARDIO",
          "exerciseName": "JUMPING_JACKS"
        },
        {
          "type": "RepeatGroupDTO",
          "stepOrder": 2,
          "stepType": {"stepTypeId": 6, "stepTypeKey": "repeat", "displayOrder": 6},
          "childStepId": 1,
          "numberOfIterations": 3,
          "endCondition": {"conditionTypeId": 7, "conditionTypeKey": "iterations", "displayOrder": 7, "displayable": false},
          "endConditionValue": 3.0,
          "smartRepeat": false,
          "skipLastRestStep": false,
          "workoutSteps": [
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 3,
              "childStepId": 1,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "description": "Pause 1 s on chest",
              "endCondition": {"conditionTypeId": 10, "conditionTypeKey": "reps", "displayOrder": 10, "displayable": true},
              "endConditionValue": 8.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
              "category": "BENCH_PRESS",
              "exerciseName": "BARBELL_BENCH_PRESS",
              "weightValue": 60.0,
              "weightUnit": {"unitId": 8, "unitKey": "kilogram", "factor": 1000.0}
            },
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 4,
              "childStepId": 1,
              "stepType": {"stepTypeId": 5, "stepTypeKey": "rest", "displayOrder": 5},
              "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
              "endConditionValue": 90.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1}
            }
          ]
        },
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 5,
          "stepType": {"stepTypeId": 2, "stepTypeKey": "cooldown", "displayOrder": 2},
          "endCondition": {"conditionTypeId": 1, "conditionTypeKey": "lap.button", "displayOrder": 1, "displayable": true},
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
          "category": "WARM_UP",
          "exerciseName": "STRETCH_PECTORAL"
        }
      ]
    }
  ]
}
```

Options:
* `"isMinReps": true` on step 3 shows "8+ reps" (Reps+). Unsupported devices drop it.
* Replace the weight with `"relativeWeight": "HEAVY"` (load category) or with
  `"benchmarkKey": "...", "benchmarkPercentage": 75` (needs a benchmark set up).
* A timed exercise (plank 45 s) uses `endCondition time` with `PLANK/PLANK` [LIVE S2 #466].
* Superset: put two exercise steps before the single rest inside one group.

### E. HIIT: 10-minute AMRAP block (time-based repeat) + rounds

```json
{
  "workoutName": "HIIT AMRAP 10 + finisher",
  "sportType": {"sportTypeId": 9, "sportTypeKey": "hiit", "displayOrder": 7},
  "subSportType": "GENERIC",
  "workoutSegments": [
    {
      "segmentOrder": 1,
      "sportType": {"sportTypeId": 9, "sportTypeKey": "hiit", "displayOrder": 7},
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 1,
          "stepType": {"stepTypeId": 1, "stepTypeKey": "warmup", "displayOrder": 1},
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 300.0,
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
          "category": "CARDIO",
          "exerciseName": "JUMP_ROPE"
        },
        {
          "type": "RepeatGroupDTO",
          "stepOrder": 2,
          "stepType": {"stepTypeId": 6, "stepTypeKey": "repeat", "displayOrder": 6},
          "childStepId": 1,
          "numberOfIterations": null,
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 600.0,
          "smartRepeat": false,
          "workoutSteps": [
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 3,
              "childStepId": 1,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "endCondition": {"conditionTypeId": 10, "conditionTypeKey": "reps", "displayOrder": 10, "displayable": true},
              "endConditionValue": 10.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
              "category": "TOTAL_BODY",
              "exerciseName": "BURPEE"
            },
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 4,
              "childStepId": 1,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "endCondition": {"conditionTypeId": 10, "conditionTypeKey": "reps", "displayOrder": 10, "displayable": true},
              "endConditionValue": 15.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
              "category": "HIP_SWING",
              "exerciseName": "SINGLE_ARM_KETTLEBELL_SWING",
              "weightValue": 16.0,
              "weightUnit": {"unitId": 8, "unitKey": "kilogram", "factor": 1000.0}
            },
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 5,
              "childStepId": 1,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "endCondition": {"conditionTypeId": 10, "conditionTypeKey": "reps", "displayOrder": 10, "displayable": true},
              "endConditionValue": 20.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
              "category": "SQUAT",
              "exerciseName": "AIR_SQUAT"
            }
          ]
        },
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 6,
          "stepType": {"stepTypeId": 5, "stepTypeKey": "rest", "displayOrder": 5},
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 120.0,
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1}
        },
        {
          "type": "RepeatGroupDTO",
          "stepOrder": 7,
          "stepType": {"stepTypeId": 6, "stepTypeKey": "repeat", "displayOrder": 6},
          "childStepId": 2,
          "numberOfIterations": 4,
          "endCondition": {"conditionTypeId": 7, "conditionTypeKey": "iterations", "displayOrder": 7, "displayable": false},
          "endConditionValue": 4.0,
          "smartRepeat": false,
          "skipLastRestStep": true,
          "workoutSteps": [
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 8,
              "childStepId": 2,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
              "endConditionValue": 40.0,
              "targetType": {"workoutTargetTypeId": 4, "workoutTargetTypeKey": "heart.rate.zone", "displayOrder": 4},
              "zoneNumber": 5,
              "category": "PLANK",
              "exerciseName": "MOUNTAIN_CLIMBER"
            },
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 9,
              "childStepId": 2,
              "stepType": {"stepTypeId": 5, "stepTypeKey": "rest", "displayOrder": 5},
              "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
              "endConditionValue": 20.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1}
            }
          ]
        },
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 10,
          "stepType": {"stepTypeId": 2, "stepTypeKey": "cooldown", "displayOrder": 2},
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 180.0,
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
          "category": "WARM_UP",
          "exerciseName": "STRETCH_HAMSTRING"
        }
      ]
    }
  ]
}
```

Inside the time-based block (steps 3-5) only reps/lap/calories/HR durations are used, matching the
designer rule.

**Cardio circuit** (`cardio_training`, id 6) is the same shape with `sportType` id 6 / `displayOrder` 6,
no `subSportType`, no HR target, and repeat groups labelled "Circuits". Example stations:
`CARDIO/JUMPING_JACKS` 45 s, `PUSH_UP/PUSH_UP` 15 reps, `SQUAT/AIR_SQUAT` 20 reps,
`PLANK/MOUNTAIN_CLIMBER` 30 s, each followed by a 15 s `time` rest.

### F. Yoga flow (POSE exercises from Yoga.json)

```json
{
  "workoutName": "Morning flow 20'",
  "sportType": {"sportTypeId": 7, "sportTypeKey": "yoga", "displayOrder": 8},
  "workoutSegments": [
    {
      "segmentOrder": 1,
      "sportType": {"sportTypeId": 7, "sportTypeKey": "yoga", "displayOrder": 8},
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 1,
          "stepType": {"stepTypeId": 1, "stepTypeKey": "warmup", "displayOrder": 1},
          "description": "Slow nasal breathing",
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 120.0,
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
          "category": "POSE",
          "exerciseName": "CHILDS"
        },
        {
          "type": "RepeatGroupDTO",
          "stepOrder": 2,
          "stepType": {"stepTypeId": 6, "stepTypeKey": "repeat", "displayOrder": 6},
          "childStepId": 1,
          "numberOfIterations": 3,
          "endCondition": {"conditionTypeId": 7, "conditionTypeKey": "iterations", "displayOrder": 7, "displayable": false},
          "endConditionValue": 3.0,
          "smartRepeat": false,
          "workoutSteps": [
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 3,
              "childStepId": 1,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
              "endConditionValue": 45.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
              "category": "POSE",
              "exerciseName": "DOWNWARD_FACING_DOG"
            },
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 4,
              "childStepId": 1,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
              "endConditionValue": 45.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
              "category": "POSE",
              "exerciseName": "WARRIOR_TWO"
            },
            {
              "type": "ExecutableStepDTO",
              "stepOrder": 5,
              "childStepId": 1,
              "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
              "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
              "endConditionValue": 45.0,
              "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
              "category": "POSE",
              "exerciseName": "TRIANGLE"
            }
          ]
        },
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 6,
          "stepType": {"stepTypeId": 2, "stepTypeKey": "cooldown", "displayOrder": 2},
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 300.0,
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
          "category": "POSE",
          "exerciseName": "CORPSE"
        }
      ]
    }
  ]
}
```

**Pilates** (id 8, `displayOrder` 9, catalog Pilates.json): same shape, reps allowed. One step:

```json
{
  "type": "ExecutableStepDTO",
  "stepOrder": 2,
  "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
  "endCondition": {"conditionTypeId": 10, "conditionTypeKey": "reps", "displayOrder": 10, "displayable": true},
  "endConditionValue": 8.0,
  "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
  "category": "MOVE",
  "exerciseName": "SAW"
}
```

Other pilates keys: `CORE/THE_HUNDRED` (time 60), `CORE/ROLL_UP`, `CORE/TEASER`, `MOVE/SPINE_STRETCH_FORWARD`.

**Mobility** (id 11, `displayOrder` 10, catalog Mobility.json): e.g. `WARM_UP/CAT_CAMEL` reps 10,
`POSE/LOW_LUNGE` time 45, `MOVE/PIRIFORMIS_STRETCH` time 45, `HIP_STABILITY/DEAD_BUG` reps 10.

### G. Multi-sport brick (structure only)

```json
{
  "workoutName": "Brick 40' bike + 15' run",
  "sportType": {"sportTypeId": 10, "sportTypeKey": "multi_sport", "displayOrder": 5},
  "isSessionTransitionEnabled": true,
  "workoutSegments": [
    {
      "segmentOrder": 1,
      "sportType": {"sportTypeId": 2, "sportTypeKey": "cycling", "displayOrder": 2},
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 1,
          "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 2400.0,
          "targetType": {"workoutTargetTypeId": 2, "workoutTargetTypeKey": "power.zone", "displayOrder": 2},
          "zoneNumber": 3
        }
      ]
    },
    {
      "segmentOrder": 2,
      "sportType": {"sportTypeId": 1, "sportTypeKey": "running", "displayOrder": 1},
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepOrder": 2,
          "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 900.0,
          "targetType": {"workoutTargetTypeId": 6, "workoutTargetTypeKey": "pace.zone", "displayOrder": 6},
          "targetValueOne": 3.5087719,
          "targetValueTwo": 3.3333333
        }
      ]
    }
  ]
}
```

Run pace 4:45-5:00 /km = 1000/285 = 3.5087719 m/s, 1000/300 = 3.3333333 m/s. `stepOrder` continues at 2 in
the second segment. Swim legs add segment-level `poolLength`/`poolLengthUnit`.

---

## 9. Scheduling

* **Create**: `POST /workout-service/schedule/{workoutId}`, body `{"date":"2026-12-10"}` [WEB `lo.5d4e18d3@4719`; S2 L388-401]. Response 200 [CASSETTE]:

```json
{
  "workoutScheduleId": 12345678,
  "workout": {"workoutId": 12345678, "workoutName": "…"},
  "calendarDate": "2026-01-01",
  "createdDate": "2026-01-01",
  "ownerId": 12345678,
  "newName": null,
  "consumer": null,
  "atpPlanTypeId": null,
  "associatedActivityId": null,
  "priority": null,
  "associatedActivityDateTime": null,
  "tpType": null,
  "nameChanged": false,
  "protected": false,
  "itp": false,
  "race": false
}
```

  (The real `workout` is the full workout object; `author` is null in this embedding.)
* **Read**: `GET /workout-service/schedule/{workoutScheduleId}` (same shape). **Range**: `GET /workout-service/schedule/workoutScheduleByPeriod?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` → array (includes adaptive-plan items). **Month**: `GET /calendar-service/year/{yyyy}/month/{0-based month}` → `calendarItems[]` with `itemType:"workout"`.
* **Unschedule**: `DELETE /workout-service/schedule/{workoutScheduleId}` → 204 (template kept).
* **Reschedule**: `PUT /workout-service/schedule/{workoutScheduleId}` with the whole record, `calendarDate` changed and `workout` reduced to `{"workoutId": …}` → 204 [CASSETTE, S4 L150-166]. A bare date gives 500 (S4 `workouts.go` L166-180).
* Scheduling the same workout twice on one date is allowed (S5 adds its own `_is_already_scheduled` guard).

## 10. Send to device

Current web app [WEB `ihk.bc053ba5@22988` builder, `@18481` POSTs an **array** with one object per
selected device, `@9855` endpoint]:

```
POST /devicemessage-service/devicemessage/messages
  (the web client prefixes "https://connect.garmin.com/gc-api/" (axios baseURL "/gc-api/", r0.1cf26918@1381765);
   the same path on connectapi.garmin.com is likely but UNCERTAIN; the legacy path below is live-verified)
[
  {
    "deviceId": 3456789012,
    "messageUrl": "workout-service/workout/FIT/987654321",
    "messageType": "workouts",
    "messageName": "6 x 800 m @ 4:00-4:10/km",
    "groupName": null,
    "priority": 1,
    "fileType": "FIT",
    "metaDataId": 987654321
  }
]
```

* `fileType` and the path segment come from the device's `workoutFileType` (default `"FIT"`).
* For pool-swim workouts on devices without `swimWorkout2Capable`, append `?deviceId={deviceId}` to `messageUrl`.
* `messageUrl` has no leading slash.

Legacy path, **live-verified** 2026-09-24 [S3 `services/workouts.ts` L288-331] and used by python-garminconnect
(`api/devices.py` L82-125): `POST /device-service/devicemessage/messages` with the same one-element array.
It returns an array of queued messages (`messageId`, `messageType`, `messageStatus`, `deviceId`,
`deviceName`, `fileType`, `messageUrl`, `messageName`, `priority`, `metaDataId`, `wifiSetup`, `hidden`, …).
Re-pushing the same workout returns `[]`.

* `deviceId`: `GET /device-service/deviceservice/mylastused` → `userDeviceId`, or `GET /device-service/deviceregistration/devices`.
* The queue is at `GET /device-service/devicemessage/messages`.
* `PUT /workout-service/schedule/sendtodevices` (no body) pushes all scheduled workouts (S2, unverified).
* Features the device lacks are dropped at send time, with designer warnings: audio notes, benchmark scaling, load category, Reps+, secondary targets, power curve, skip last rest.

## 11. GET response shape, and create vs update

Full GET (from S4 cassette; plus `isWheelchair` from S6 and `workoutAudioNoteUuid` from the web):

```json
{
  "workoutId": 12345678,
  "ownerId": 12345678,
  "workoutName": "…",
  "description": null,
  "updatedDate": "2026-01-01T00:00:00",
  "createdDate": "2026-01-01T00:00:00",
  "sportType": {"sportTypeId": 1, "sportTypeKey": "running", "displayOrder": 1},
  "subSportType": null,
  "trainingPlanId": null,
  "author": {"userProfilePk": 12345678, "displayName": "uuid", "fullName": "…", "profileImgNameLarge": null, "profileImgNameMedium": null, "profileImgNameSmall": null, "userPro": false, "vivokidUser": false},
  "sharedWithUsers": null,
  "estimatedDurationInSecs": 1,
  "estimatedDistanceInMeters": null,
  "workoutSegments": [
    {
      "segmentOrder": 1,
      "sportType": {"sportTypeId": 1, "sportTypeKey": "running", "displayOrder": 1},
      "poolLengthUnit": null,
      "poolLength": null,
      "avgTrainingSpeed": null,
      "estimatedDurationInSecs": null,
      "estimatedDistanceInMeters": null,
      "estimatedDistanceUnit": null,
      "estimateType": null,
      "description": null,
      "workoutSteps": [
        {
          "type": "ExecutableStepDTO",
          "stepId": 12345678,
          "stepOrder": 1,
          "stepType": {"stepTypeId": 3, "stepTypeKey": "interval", "displayOrder": 3},
          "childStepId": null,
          "description": null,
          "endCondition": {"conditionTypeId": 2, "conditionTypeKey": "time", "displayOrder": 2, "displayable": true},
          "endConditionValue": 1.0,
          "preferredEndConditionUnit": null,
          "endConditionCompare": null,
          "targetType": {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target", "displayOrder": 1},
          "targetValueOne": null,
          "targetValueTwo": null,
          "targetValueUnit": null,
          "zoneNumber": null,
          "secondaryTargetType": null,
          "secondaryTargetValueOne": null,
          "secondaryTargetValueTwo": null,
          "secondaryTargetValueUnit": null,
          "secondaryZoneNumber": null,
          "endConditionZone": null,
          "strokeType": {"strokeTypeId": 0, "strokeTypeKey": null, "displayOrder": 0},
          "equipmentType": {"equipmentTypeId": 0, "equipmentTypeKey": null, "displayOrder": 0},
          "category": null,
          "exerciseName": null,
          "workoutProvider": null,
          "providerExerciseSourceId": null,
          "weightValue": null,
          "weightUnit": null
        }
      ]
    }
  ],
  "poolLength": null,
  "poolLengthUnit": null,
  "locale": null,
  "workoutProvider": null,
  "workoutSourceId": null,
  "uploadTimestamp": null,
  "atpPlanId": null,
  "consumer": null,
  "consumerName": null,
  "consumerImageURL": null,
  "consumerWebsiteURL": null,
  "workoutNameI18nKey": null,
  "descriptionI18nKey": null,
  "avgTrainingSpeed": 1.0,
  "estimateType": null,
  "estimatedDistanceUnit": {"unitId": null, "unitKey": null, "factor": null},
  "workoutThumbnailUrl": "…",
  "isSessionTransitionEnabled": null,
  "shared": false,
  "isWheelchair": false
}
```

RepeatGroupDTO in a GET (S2 `test_data/sample_workout.json` L53-136): `type`, `stepId`, `stepOrder`,
`stepType`, `childStepId`, `numberOfIterations`, `workoutSteps`, `endConditionValue`, `endCondition`,
`smartRepeat` (plus `skipLastRestStep` when set).

**Create from a template GET**: drop `workoutId`, `ownerId`, `createdDate`, `updatedDate`, every
`stepId` (recursive), and preferably `author`, `workoutThumbnailUrl`, `sharedWithUsers`, `uploadTimestamp`,
`consumer*`, `atpPlanId`, `trainingPlanId`, `estimated*`, `avgTrainingSpeed`. That is python-garminconnect
`demo.py` `upload_workout_data`, plus the extras.

**Update**: GET → modify → PUT the **complete** object to `/workout-service/workout/{id}` with
`workoutId` set to the path id (S2 `update_workout` L123-150 and S3 `updateWorkout` both force it).
* Keep `stepId`s of unchanged steps; new steps get `null`/omitted.
* Renumber `stepOrder` globally.
* Response is 204, so re-GET to confirm.
* Schedules keep pointing at the same `workoutId`.
* Concurrency check on `updatedDate`: UNCERTAIN (not observed).
* PUT with only partial fields: UNCERTAIN, assume it replaces everything.

---

## 12. Validation gotchas (with evidence)

1. **Ids win over keys.** Sport key ignored (S5 c7d22e7). A condition with `conditionTypeId 4` and key `heart.rate` becomes calories (S5 workouts.py L1009-1013). Keep id/key pairs consistent; send ids from 4.x.
2. **`stepOrder` unique and global** (3.6). Repeat group numbered before its children; continue across segments.
3. **Repeat group without `conditionTypeId: 7`** loses `numberOfIterations` and falls back to an unrelated condition (heart.rate observed) [LIVE S5 L214-247].
4. **`numberOfIterations` and `endConditionValue` must agree**; null iterations only with `endCondition time`.
5. **Zone + custom range together**: zone wins and the range is dropped (S5). Do not put target values inside the `targetType` object (S5 issue #210: bounds silently dropped).
6. **Pace order** and **m/s** (section 5). Sending sec/km or min/km yields absurd targets with no error.
7. **Grade as secondary**: value One stored ×10 (S3).
8. **Weight is in kg/lb, not grams**; Garmin truncates to whole grams.
9. **Category typo → 400 for the whole workout; exerciseName typo → silently `""`.**
10. **Adding a weight may swap to the `WEIGHTED_*` counterpart.**
11. **Rest type per sport**: `time`/`lap.button` outside swim; S3's builder emits `fixed.rest` for every sport, which Garmin accepts but its own designer never produces (UNCERTAIN effect on watches).
12. **Swim**: intensity targets go in the secondary fields; one equipment per step; distances in metres and multiples of the pool length (yard pools: the designer converts with 0.9144, and the save serializer has a float fix `199.99990000000003→199.9999`, `ei.fbd38fcd@211007`; exact yard encoding UNCERTAIN, verify by round trip).
13. **Limits** (designer): repeat iterations 2-40; time-repeat 1-86399 s; nesting ≤2; ≤100 steps per workout (yoga 250); multisport ≤25 legs and ≤250 steps; pool 14-150. Server-side limits UNCERTAIN.
14. **HIIT**: no time-based steps inside a time-based repeat; exercise required on non-rest steps (UI).
15. **Walking/hiking**: ids 17/18 produce a sportless workout; 12 is hidden (4.2).
16. **python-garminconnect sample bug**: `test_data/sample_swimming_workout.py` L25-29/L62-66 and `tests/test_workout_targets.py` L283 put the swim *segment* at `sportTypeId 3` (other) under a `swimming` (4) workout. Since ids win, that segment would be "other".
17. **Name length**: >256 UTF-16 units silently truncated. Activity names are rejected at 200 (different endpoint).
18. **`displayOrder`** values differ between sources; harmless (server rewrites).
19. **PUT returns 204**; re-GET to read the result. POST returns the object.
20. **`skipLastRestStep`** only takes effect on newer devices; older ones run the full last rest.
21. **Exercise `category` only** (no name) is valid; prefer a catalog name for watch guidance and animations.

## 13. Source conflicts and UNCERTAIN items

| Topic | Conflict | Resolution used here |
|---|---|---|
| Weight unit | S2: grams (`weight_kg*1000`, `workout.py` L723-725) vs S3 live, S5, S7, S9 and **web code**: value in kg/lb | kg (or lb with `unitKey:"pound"`). |
| Pace order | S2: slower first vs S3 live capture + **web code**: faster first | Faster first. |
| Rest end condition | S3: `fixed.rest` for all sports vs **web**: swim only | `time`/`lap.button` outside swim. |
| `fixed.repetition` meaning | S3: "pool lengths" vs **web**: send-off seconds (default 120) | Seconds; S3 likely wrong. |
| Absolute watts | S5: id 6 `power.between` vs S2/S3/S8 + **web**: id 2 `power.zone` | `power.zone` id 2. |
| Sport `displayOrder` | cassette (swim 4, strength 3) vs captures (swim 3, strength 4/5) | Cosmetic; either. |
| Yard `unitId` | web 230 vs S3 2 | 230. |
| Swim repeats on watch | S7: "collapse silently" vs S3 live, S6 emulator | Repeats OK; test on target device. |
| Duplicate stepOrder in nested groups | S3: 400 vs S5: accepted with duplicates | Never send duplicates. |
| Walking (12) | S2/S3: "no walking sport" (they tested 17) vs S5 probe + web enum | Exists, gated; avoid unless needed. |
| Yoga exercises | S3 example uses notes vs **web**: Yoga.json picker with `POSE` etc., accepted live (S3) | Use POSE/MOVE categories. |
| Exercise count | S3 "picker has 548 exercises" vs Exercises.json 1536 | Catalog JSON is authoritative for valid keys. |

Other UNCERTAIN items: `instructionTypeKey` strings; pound `unitId`; percent unit readback `unitId 253`;
`endConditionCompare` on `heart.rate`; values for conditions 11-16 and VBT; `power.curve` field semantics;
open-water support; `GET /workout/types/sport` response; the connectapi-host equivalent of
`/devicemessage-service/...`; server-side (vs UI) limits; behaviour when `type` is omitted.

## 14. python-garminconnect: master vs 82bc11073b597d20f8b080b7aeaac8d4cef4fc3e

`gh api repos/cyberjunky/python-garminconnect/compare/82bc110...master`: 29 commits (to `b31b1b4d48`,
2026-12-02, release 0.3.21 on 2026-11-28). Files changed: `CHANGELOG.md`, `README.md`, `demo.py`,
`docs/API_ENDPOINTS.md`, `garminconnect/api/{__init__,_common,activities,base,dogs,health}.py`,
`pyproject.toml`, tests, CI. **No change to `garminconnect/workout.py`, `garminconnect/api/workouts.py`,
`garminconnect/exercises.py`, `test_data/*workout*` or the workout tests.** New features in that range are
dog profiles, sleep window edit, primary activity tracker, activity photos, and login/profile error
classification.

Workout features that already existed before it (CHANGELOG 0.3.17-0.3.20):
* typed targets (#440/#446)
* swim CSS offset (#456)
* `skip_last_rest_step` (#452)
* timed strength steps and per-step descriptions (#458/#466)
* walking/hiking now raise
* `update_workout`, `copy_workout`, `get_workout_types`, `reschedule_workout`, `send_scheduled_workouts_to_devices`

## 15. Design notes for an AI-facing tool (suggested)

* Accept a compact spec, then compile it server-side:
  * sport key
  * steps with `kind` (warmup / interval / recovery / rest / cooldown / repeat / walk)
  * exactly one end condition (`seconds`, `meters`, `reps`, `calories`, `lapButton`, `restSeconds` (swim), `sendOffSeconds` (swim))
  * a target in human units (pace "4:30-4:50/km" → m/s descending, HR zone or bpm, power zone/watts/%FTP, cadence)
  * swim stroke/drill/equipment keys
  * exercise `{category, name}`, weight `{value, unit}`
* The compiler assigns `stepOrder`/`childStepId`, fills full enum objects, and rejects anything outside the section 6 per-sport matrix.
* Validate exercises against the sport's catalog (7.1), fuzzy-match display names via `exercise_types.properties` + `ExercisePriorityList.json`, and return the resolved keys to the model.
* After POST: GET the workout and diff it against the request (exerciseName empty? sport id 0? target values moved?). Report problems instead of claiming success; S3 found two "verified" helpers broken this way.
* Optional `scheduleDate` → POST schedule; optional `sendToDevice` → device message (section 10).

## 16. Local files

* `(local research cache) exercises/`: `Exercises.json`, `Yoga.json`, `Pilates.json`, `Mobility.json`, the four `*WithWheelchair.json`, `vbtConfig.json`, `ExercisePriorityList.json`, `exerciseToEquipments.json`, `exercise_types.properties`, `exercise_types.json`, `Exercises.json.headers.txt`. Raw, untrusted data.
* `(local research cache) translations/`: `workout.properties` (designer strings), `units.properties`, `activity_types.properties`, `activity.properties`.
* `(local research cache) webapp-chunks/`: `za.0fb80397`, `ei.fbd38fcd`, `lo.5d4e18d3`, `ihk.bc053ba5`, `r0.1cf26918` `.chunk__5.31.2.4.js`. Identical to copies another process placed in `(local research cache) bundles/`.
* Source snapshots used for citations: `src-pygc/`, `src-gcjs/`, `src-gogc/`, `src-taxus/`, `src-swim/`, `src-goose/`, `src-mkuthan/`, `src-misc/`, `src-fitsdk/` (all under `(local research cache) `).
