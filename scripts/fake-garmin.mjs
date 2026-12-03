#!/usr/bin/env node
// A local stand-in for Garmin's SSO, DI token service and Connect API, used by the test
// suite and for exercising the desktop apps' sign-in windows without a real account.
// Start the engine with GARMIN_MCP_TEST_MODE=1 GARMIN_MCP_TEST_ORIGIN=http://127.0.0.1:<port>.
// Usage: node scripts/fake-garmin.mjs [--port 4567]
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const EXERCISES = { categories: {
  BENCH_PRESS: { exercises: { BARBELL_BENCH_PRESS: { primaryMuscles: ['CHEST'] }, DUMBBELL_BENCH_PRESS: { primaryMuscles: ['CHEST'] } } },
  SQUAT: { exercises: { SQUAT: { isBodyWeight: true }, BARBELL_BACK_SQUAT: { primaryMuscles: ['QUADS'] }, GOBLET_SQUAT: { primaryMuscles: ['QUADS'] } } },
  CARDIO: { exercises: { JUMPING_JACKS: {}, CARDIO: {} } },
  PUSH_UP: { exercises: { PUSH_UP: { isBodyWeight: true }, WEIGHTED_PUSH_UP: {} } },
  PLANK: { exercises: { PLANK: { isBodyWeight: true } } },
  WARM_UP: { exercises: { STRETCH_PECTORAL: {} } },
  CALF_RAISE: { exercises: { _3_WAY_CALF_RAISE: {} } },
  RUN: { exercises: { WALK: {}, RUN: {}, JOG: {} } },
} };
const YOGA = { categories: { POSE: { exercises: { DOWNWARD_FACING_DOG: {}, CHILDS_POSE: {} } }, CORE: { exercises: { THE_HUNDRED: {} } } } };
const EXERCISE_NAMES = ['BENCH_PRESS_BARBELL_BENCH_PRESS=Barbell Bench Press', 'BENCH_PRESS_DUMBBELL_BENCH_PRESS=Dumbbell Bench Press', 'SQUAT_SQUAT=Squat', 'SQUAT_BARBELL_BACK_SQUAT=Barbell Back Squat', 'SQUAT_GOBLET_SQUAT=Goblet Squat', 'CARDIO_JUMPING_JACKS=Jumping Jacks', 'PUSH_UP_PUSH_UP=Push-Up', 'PLANK_PLANK=Plank', 'POSE_DOWNWARD_FACING_DOG=Downward Facing Dog Pose', 'POSE_CHILDS_POSE=Child\'s Pose', 'CALF_RAISE__3_WAY_CALF_RAISE=3-Way Calf Raise'].join('\n');

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
export const fakeJwt = (claims) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.c2lnbmF0dXJl`;

export function createFakeGarmin(options = {}) {
  const state = {
    requests: [],
    issued: 0,
    refreshes: 0,
    revokedRefresh: new Set(),
    rejectTicketForClients: new Set(options.rejectTicketForClients ?? []),
    failNextApiWith401: 0,
    accessTtl: options.accessTtl ?? 3600,
    validAccess: new Set(),
    mfaCode: '123456',
    workouts: new Map(),
    nextWorkoutId: 777,
    dropExerciseNames: false,
  };

  const issueTokens = (clientId) => {
    state.issued += 1;
    const now = Math.floor(Date.now() / 1000);
    const access = fakeJwt({ client_id: clientId, exp: now + state.accessTtl, n: state.issued, garmin_guid: 'guid-42' });
    state.validAccess.add(access);
    return { access_token: access, refresh_token: `refresh-${state.issued}`, token_type: 'Bearer', expires_in: state.accessTtl, refresh_token_expires_in: 7776000 };
  };

  const json = (res, status, value, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(value));
  };

  const signInPage = (serviceUrl) => `<!doctype html><html><head><meta charset="utf-8"><title>Garmin SSO Portal</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:16px -apple-system,Segoe UI,sans-serif;margin:0;padding:32px;background:#fff;color:#111}
input{display:block;width:100%;padding:12px;margin:8px 0 16px;border:1px solid #bbb;border-radius:6px;font-size:16px;box-sizing:border-box}
button{width:100%;padding:14px;background:#111;color:#fff;border:0;border-radius:6px;font-size:16px}h1{font-size:22px}.note{color:#666;font-size:13px;margin-top:24px}</style></head>
<body><h1>Sign In (test server)</h1><form id="f"><label>Email<input id="email" type="email" value="runner@example.com"></label>
<label>Password<input id="password" type="password" value="secret"></label><button id="signin" type="submit">Sign In</button></form>
<p class="note">Fake Garmin SSO for automated tests. Posts USER_AUTHENTICATED like Garmin's thick-client page.</p>
<script>
function post(e){try{if(window.GMNEventHandler){window.GMNEventHandler.handleEvent(JSON.stringify(e));return true}
if(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.GMNEventHandler){window.webkit.messageHandlers.GMNEventHandler.postMessage(e);return true}}catch(x){}return false}
post({eventType:'PAGE_LOAD',flowName:'SIGN_IN',logMessage:'',data:{title:'Sign In'}});
document.getElementById('f').addEventListener('submit',function(ev){ev.preventDefault();
if(document.getElementById('password').value==='wrong'){post({eventType:'COMMUNICATION',flowName:'AUTHENTICATION',logMessage:'',data:{communication:{type:'ERROR',message:'Invalid sign in. (Passwords are case sensitive.)',confirmationText:'OK'}}});return}
var sent=post({eventType:'USER_AUTHENTICATED',flowName:'AUTHENTICATION',logMessage:'',data:{serviceTicket:'ST-0424242-fakeTicket-cas',serviceUrl:${JSON.stringify(serviceUrl)}}});
if(!sent){location.href=${JSON.stringify(serviceUrl)}+'?ticket=ST-0424242-fakeTicket-cas'}});
</script></body></html>`;

  const handler = async (req, res) => {
    const url = new URL(req.url, 'http://fake');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const match = /^\/__garmin\/([^/]+)(\/.*)?$/.exec(url.pathname);
    state.requests.push({ method: req.method, host: match?.[1], path: match?.[2] ?? url.pathname, query: Object.fromEntries(url.searchParams), body, headers: req.headers });
    if (!match) return json(res, 404, { error: 'unknown' });
    const [, host, path = '/'] = match;
    if (host.startsWith('sso.')) {
      if (req.method === 'GET' && path.endsWith('/sign-in')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'GARMIN-SSO=fake-session; Path=/; HttpOnly' });
        return res.end(signInPage(url.searchParams.get('service') ?? 'https://mobile.integration.garmin.com/gcm/ios'));
      }
      if (req.method === 'POST' && path.endsWith('/api/login')) {
        const { username } = JSON.parse(body || '{}');
        if (!String(req.headers.cookie ?? '').includes('GARMIN-SSO=fake-session')) return json(res, 400, { responseStatus: { type: 'SESSION_EXPIRED' } });
        if (username === 'bad@example.com') return json(res, 401, { responseStatus: { type: 'INVALID_USERNAME_PASSWORD' } });
        if (username === 'captcha@example.com') return json(res, 200, { responseStatus: { type: 'CAPTCHA_REQUIRED' } });
        if (username === 'blocked@example.com') return json(res, 403, { message: 'blocked' });
        if (username === 'mfa@example.com') {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'MFA-PENDING=yes; Path=/' });
          return res.end(JSON.stringify({ responseStatus: { type: 'MFA_REQUIRED' }, customerMfaInfo: { mfaLastMethodUsed: 'email' } }));
        }
        return json(res, 200, { responseStatus: { type: 'SUCCESSFUL' }, serviceTicketId: 'ST-0101010-fakeTicket-cas' });
      }
      if (req.method === 'POST' && path.endsWith('/api/mfa/verifyCode')) {
        const { mfaVerificationCode } = JSON.parse(body || '{}');
        if (!String(req.headers.cookie ?? '').includes('MFA-PENDING=yes')) return json(res, 400, { responseStatus: { type: 'SESSION_EXPIRED' } });
        if (mfaVerificationCode !== state.mfaCode) return json(res, 401, { responseStatus: { type: 'INVALID_USERNAME_PASSWORD' } });
        return json(res, 200, { responseStatus: { type: 'SUCCESSFUL' }, serviceTicketId: 'ST-0202020-fakeTicket-cas' });
      }
      return json(res, 404, {});
    }
    if (host.startsWith('diauth.')) {
      const form = new URLSearchParams(body);
      const clientId = form.get('client_id') ?? '';
      if (form.get('grant_type') === 'refresh_token') {
        state.refreshes += 1;
        if (state.revokedRefresh.has(form.get('refresh_token'))) return json(res, 401, { error: 'invalid_grant' });
        return json(res, 200, issueTokens(clientId));
      }
      const ticket = form.get('service_ticket') ?? '';
      if (!/^ST-0\d{6}-fakeTicket-cas$/.test(ticket)) return json(res, 400, { error: 'invalid_request', error_description: 'invalid service ticket provided' });
      if (state.rejectTicketForClients.has(clientId)) return json(res, 400, { error: 'invalid_client' });
      return json(res, 200, issueTokens(clientId));
    }
    if (host.startsWith('connectapi.') || host.startsWith('ghs.')) {
      const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (state.failNextApiWith401 > 0) { state.failNextApiWith401 -= 1; return json(res, 401, { message: 'expired' }); }
      if (!state.validAccess.has(token)) return json(res, 401, { message: 'unauthorized' });
      if (path === '/userprofile-service/socialProfile') return json(res, 200, { profileId: 42, displayName: 'runner42', fullName: 'Test Runner', userName: 'runner42', profileImageUrlMedium: 'https://example.com/a.png' });
      if (path.startsWith('/userprofile-service/userprofile/personal-information/')) return json(res, 200, { userInfo: { timeZone: 'Australia/Brisbane' } });
      if (path === '/userprofile-service/userprofile/user-settings') return json(res, 200, { userData: { measurementSystem: 'metric' } });
      if (path.startsWith('/usersummary-service/usersummary/daily/')) return json(res, 200, { calendarDate: url.searchParams.get('calendarDate'), totalSteps: 8421, restingHeartRate: 52, someNull: null });
      if (path === '/activitylist-service/activities/search/activities') return json(res, 200, [{ activityId: 9001, activityName: 'Morning Run', activityType: { typeKey: 'running' }, startTimeLocal: '2026-12-02 06:01:00', distance: 10012.5, duration: 2955.2, averageHR: 148, averageSpeed: 3.388 }]);
      if (path === '/download-service/export/gpx/activity/9001') { res.writeHead(200, { 'Content-Type': 'application/gpx+xml', 'Content-Disposition': 'attachment; filename="activity_9001.gpx"' }); return res.end('<gpx></gpx>'); }
      if (req.method === 'POST' && path === '/workout-service/workout') {
        const workout = JSON.parse(body || '{}');
        const id = state.nextWorkoutId++;
        const strip = (steps) => (steps ?? []).map((step) => ({ ...step, stepId: Math.floor(Math.random() * 1e6), ...(state.dropExerciseNames && step.exerciseName ? { exerciseName: '' } : {}), ...(step.workoutSteps ? { workoutSteps: strip(step.workoutSteps) } : {}) }));
        const stored = { ...workout, workoutId: id, ownerId: 42, estimatedDurationInSecs: 1800, workoutSegments: (workout.workoutSegments ?? []).map((segment) => ({ ...segment, workoutSteps: strip(segment.workoutSteps) })) };
        state.workouts.set(id, stored);
        return json(res, 200, stored);
      }
      if (req.method === 'PUT' && /^\/workout-service\/workout\/\d+$/.test(path)) {
        const id = Number(path.split('/').pop());
        if (!state.workouts.has(id)) return json(res, 404, { message: 'not found' });
        state.workouts.set(id, { ...JSON.parse(body || '{}'), workoutId: id, ownerId: 42 });
        res.writeHead(204); return res.end();
      }
      if (req.method === 'GET' && /^\/workout-service\/workout\/\d+$/.test(path)) {
        const id = Number(path.split('/').pop());
        return json(res, 200, state.workouts.get(id) ?? { workoutId: id, workoutName: 'Test workout', sportType: { sportTypeId: 1, sportTypeKey: 'running' }, workoutSegments: [] });
      }
      if (req.method === 'POST' && path.startsWith('/workout-service/schedule/')) { const { date } = JSON.parse(body || '{}'); return json(res, 200, { workoutScheduleId: 555, calendarDate: date, workout: { workoutId: Number(path.split('/').pop()) } }); }
      if (req.method === 'GET' && path === '/workout-service/schedule/555') return json(res, 200, { workoutScheduleId: 555, calendarDate: '2026-12-10', workout: { workoutId: 777, workoutName: 'x' }, ownerId: 42 });
      if (req.method === 'PUT' && path === '/workout-service/schedule/555') { state.lastReschedule = JSON.parse(body || '{}'); res.writeHead(204); return res.end(); }
      if (path === '/device-service/deviceservice/mylastused') return json(res, 200, { userDeviceId: 3456789012, deviceId: 3456789012, productDisplayName: 'Forerunner 965' });
      if (req.method === 'POST' && path === '/device-service/devicemessage/messages') { state.lastDeviceMessage = JSON.parse(body || '[]'); return json(res, 200, [{ messageId: 1, messageStatus: 'NEW', deviceId: 3456789012 }]); }
      return json(res, 200, { ok: true, path, method: req.method });
    }
    if (host === 'connect.garmin.com' || host === 'connect.garmin.cn') {
      if (path === '/web-data/exercises/Exercises.json') return json(res, 200, EXERCISES);
      if (path === '/web-data/exercises/Yoga.json') return json(res, 200, YOGA);
      if (path === '/web-data/exercises/Pilates.json' || path === '/web-data/exercises/Mobility.json') return json(res, 200, YOGA);
      if (path === '/web-translations/exercise_types/exercise_types.properties') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(EXERCISE_NAMES); }
    }
    return json(res, 404, { error: 'unknown host' });
  };

  const server = createServer((req, res) => { handler(req, res).catch((error) => json(res, 500, { error: String(error) })); });
  return {
    state,
    server,
    async listen(port = 0) {
      await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
      const address = server.address();
      return `http://127.0.0.1:${address.port}`;
    },
    async close() { await new Promise((resolve) => server.close(resolve)); },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const index = process.argv.indexOf('--port');
  const fake = createFakeGarmin();
  const origin = await fake.listen(index > 0 ? Number(process.argv[index + 1]) : 4567);
  process.stdout.write(`Fake Garmin listening at ${origin}\nRun the engine with: GARMIN_MCP_TEST_MODE=1 GARMIN_MCP_TEST_ORIGIN=${origin}\n`);
}
