import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, test } from 'node:test';
import type { Pool } from 'mysql2/promise';
import { createApp } from '../src/app.ts';
import { dbConfig } from '../src/config.ts';
import { createPool } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import {coachPeriods,loadCoachUsage,reserveCoachUsage} from '../src/coach-usage.ts';
import type {CoachUsage} from '../../src/app/core/coach-usage.ts';
import { buildWorkout, completeWorkout, createInitialState, FREE_WORKOUT_ROUTINE_ID, workoutTimedSeconds, workoutVolume } from '../../src/app/core/workout-utils.ts';
import { createQaState } from '../../scripts/qa-state.ts';
import { EXTRA_SEED_ROUTINES } from '../../src/app/core/seed.ts';

let pool: Pool;
let server: Server;
let base = '';
const resetOrigin = 'https://qa.fitapp.example';
const recoveryInbox = new Map<string, string[]>();
const googleUsers = new Map<string, { subject: string; email: string }>();

before(async () => {
  const testConfig = dbConfig(true);
  assert.notEqual(testConfig.database, dbConfig(false).database, 'La base de pruebas debe ser distinta de la principal.');
  assert.match(testConfig.database, /_test$/i, 'Solo se limpia una base terminada en _test.');
  pool = createPool(testConfig);
  // Clean slate in the test database only.
  const setup = await pool.getConnection();
  try {
    const [tables] = await setup.query('SHOW TABLES');
    await setup.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const row of tables as Record<string, string>[]) await setup.query('DROP TABLE ??',[Object.values(row)[0]]);
    // Reproduce una instalación nueva cuyo default difiere de las claves VARCHAR de FitApp.
    await setup.query('ALTER DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci',[testConfig.database]);
  } finally {
    await setup.query('SET FOREIGN_KEY_CHECKS = 1');
    setup.release();
  }
  await migrate(pool);
  server = createApp(pool, {
    limitScale: 100, coach:{apiKey:'',model:'',endpoint:'',brands:[],monthlyLimit:0},
    resetDelivery: {
      origins: new Set([resetOrigin]),
      async send(address, link) { recoveryInbox.set(address, [...(recoveryInbox.get(address) ?? []), link]); },
    },
    google: {
      origins: new Set([resetOrigin]),
      signingKey: 'qa-only-attempt-signing-key',
      authorizationUrl: attempt => 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ state: attempt.state }),
      async exchange(code) {
        const profile = googleUsers.get(code);
        googleUsers.delete(code);
        if (!profile) throw new Error('Código de prueba inválido.');
        return profile;
      },
    },
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, { timeout: 30_000 });

after(async () => {
  try {
    if (server) await new Promise<void>((resolve,reject) => server.close(error=>error?reject(error):resolve()));
  } finally {
    if (pool) await pool.end();
  }
}, { timeout: 10_000 });

class Client {
  private readonly cookies = new Map<string, string>();
  get cookie() { return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '); }
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = response.headers.get('set-cookie');
    for (const header of response.headers.getSetCookie()) {
      const [name, value] = header.split(';')[0].split('=');
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    const text = await response.text();
    return {
      status: response.status, data: text && response.headers.get('Content-Type')?.includes('application/json') ? JSON.parse(text) : null,
      setCookie, location: response.headers.get('location'),
    };
  }
}

let emailCounter = 0;
const email = () => `alumno${++emailCounter}-${Date.now()}@example.com`;

function sampleState() {
  const state = createInitialState();
  state.profile.name = 'María';
  state.profile.weight = 68.5;
  state.profile.heightCm = 171.5;
  state.profile.setupStage = 'done';
  state.profile.focus = 'grasa';
  state.profile.place = 'casa-pesas';
  state.favoriteExerciseIds = ['bench-press', 'treadmill'];
  state.program={id:'program-test',name:'Mi secuencia',routineIds:[state.routines[0].id,state.routines[1].id,state.routines[0].id],position:1,paused:false};
  const done = buildWorkout(state.routines[0], 'workout-done', '2026-11-15T12:00:00.000Z');
  done.sets[0].completed = true;
  done.sets[0].weight = 22.5;
  // v4: hora y comentario de la serie; la segunda queda sin ninguno de los dos, como una serie anterior a v4.
  done.sets[0].completedAt = '2026-11-15T12:10:05.123Z';
  done.sets[0].note = 'Me costó la última 💪';
  done.sets[1].completed = true;
  state.history = [completeWorkout(done, '2026-11-15T12:40:00.000Z')!];
  state.activeWorkout = buildWorkout(state.routines[1], 'workout-active', '2026-11-16T13:00:00.000Z');
  state.activeWorkout.programStep={programId:'program-test',position:1};
  state.activeWorkout.sets[1].completed = true;
  state.activeWorkout.sets[1].completedAt = '2026-11-16T13:04:00.000Z';
  state.schedule = [{ id: 'plan-1', date: '2026-11-17', routineId: 'lower-body' }];
  state.weeklyPlan = ['upper-body', null, 'lower-body', null, 'full-body', null, null];
  state.weights = [{ id: 'weight-1', date: '2026-11-16', weight: 68.5 }];
  state.routines.push({ ...state.routines[0], id: 'custom-1', name: 'Mi rutina', custom: true, exercises: state.routines[0].exercises.map((e) => ({ ...e, weight: 12.5 })) });
  // v5: cardio por tiempo, mezclado con fuerza, conserva precisión de segundos al ir y volver de SQL.
  state.routines[0].exercises.push({ exerciseId: 'treadmill', sets: 1, reps: 0, weight: 0, restSeconds: 0, durationSeconds: 1225 });
  state.history[0].sets.push({ exerciseId: 'treadmill', exerciseName: 'Cinta de correr (caminata)', setNumber: 1, reps: 0, weight: 0, completed: true, durationSeconds: 1225 });
  state.activeWorkout.sets.push({ exerciseId: 'stair-climber', exerciseName: 'Escaladora', setNumber: 1, reps: 0, weight: 0, completed: false, durationSeconds: 600 });
  return state;
}

// Run on the freshly migrated database so we can verify exact totals, including empty cohorts.
test('FitBox B-62 through B-73: reporting windows, directory segments, presence and shared AI quota', async t => {
  const password = 'qa-indicadores';
  const ids: number[] = [];
  t.after(async () => {
    if (ids.length) await pool.query('DELETE FROM users WHERE id IN (?)',[ids]);
  });
  async function register() {
    const client = new Client(), address = email();
    assert.equal((await client.call('POST','/api/auth/register',{email:address,password})).status,201);
    const [rows] = await pool.query('SELECT id FROM users WHERE email=?',[address]);
    const id = (rows as {id:number}[])[0].id;
    ids.push(id);
    return {client,id,address};
  }
  const owner = await register();
  await pool.execute('INSERT INTO superadmins(user_id) VALUES (?)',[owner.id]);
  assert.equal((await owner.client.call('POST','/api/admin/unlock',{password})).status,204);
  async function overview(filter='all', q='') {
    const result = await owner.client.call('POST','/api/admin/overview',{filter,q});
    assert.equal(result.status,200);
    return result.data;
  }
  assert.ok(Object.values((await overview()).metrics).every(n => n===0));
  const a = await register(), b = await register(), c = await register(), d = await register();
  const midnight = Date.parse(new Date(Date.now()-3*3600000).toISOString().slice(0,10)+'T03:00:00Z');
  const ago = (days:number, offset=0) => new Date(midnight-days*86400000+offset);
  await pool.query('UPDATE users SET created_at=IF(id IN (?,?),?,?) WHERE id IN (?)',
    [b.id,d.id,ago(6),ago(6,-1),[a.id,b.id,c.id,d.id]]);
  await pool.execute("UPDATE users SET name='Luciana' WHERE id=?",[a.id]);
  await pool.query('INSERT INTO training_links(trainer_id,student_id,created_at) VALUES (?,?,UTC_TIMESTAMP(3)),(?,?,UTC_TIMESTAMP(3))',
    [a.id,b.id,b.id,c.id]);
  let position = 0;
  async function workout(id:number, end:Date|null, partial=false) {
    position++;
    await pool.execute(`INSERT INTO workouts(user_id,id,position,is_active,routine_id,routine_name,started_at,finished_at,is_partial)
      VALUES (?,?,?,?,'fixture','Demo',?,?,?)`,[id,'demo-'+position,position,end===null,new Date((end?.getTime()??midnight)-60000),end,partial]);
  }
  await workout(a.id,ago(6,-1));
  await workout(a.id,ago(6),true);
  await workout(a.id,ago(5));
  await workout(b.id,ago(2,1000));
  await workout(b.id,ago(2,2000));
  await workout(c.id,ago(13));
  await workout(d.id,null);
  await workout(d.id,ago(-1));
  await a.client.call('POST','/api/presence',{training:true});
  assert.equal((await overview()).metrics.training,1);
  await a.client.call('POST','/api/presence',{training:false});
  assert.equal((await overview()).metrics.training,0);
  await b.client.call('POST','/api/presence',{training:true});
  const second = new Client();
  await second.call('POST','/api/auth/login',{email:b.address,password});
  await second.call('POST','/api/presence',{training:false});
  await c.client.call('POST','/api/presence',{training:true});
  await c.client.call('POST','/api/auth/logout',{});
  await pool.execute('INSERT INTO user_activity(user_id,seen_at) VALUES (?,?)',[d.id,ago(0,-1)]);
  const totals = {total:4,trained:2,workouts:4,previous:2,repeated:1,regular:1,activated:3,
    inactive:1,newUsers:2,online:2,training:1,today:3,coaches:2,students:2};
  const segments = {all:[a,b,c,d],trained:[a,b],previous:[a,c],repeated:[a],regular:[a],activated:[a,b,c],
    inactive:[c],never:[d],new:[b,d],online:[a,b],training:[b],today:[a,b,c],coaches:[a,b],students:[b,c]};
  for (const [filter,expected] of Object.entries(segments)) {
    const result = await overview(filter);
    assert.deepEqual(result.metrics,totals,filter);
    assert.equal(result.count,expected.length,filter);
    assert.deepEqual(result.users.map((u:{id:number})=>u.id).sort(),expected.map(x=>x.id).sort(),filter);
    for (const user of result.users) assert.equal(user.signedIn,user.id!==c.id);
  }
  await pool.execute('UPDATE sessions SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE user_id=?',[d.id]);
  assert.equal((await overview('all',d.address)).users[0].signedIn,false);
  for (const q of ['luciana',a.address,'#'+a.id]) {
    const result = await overview('all',q);
    assert.equal(result.count,1);
    assert.equal(result.users[0].id,a.id);
    assert.equal(result.users[0].sessions,3);
    assert.equal(result.users[0].last,ago(5).toISOString());
  }
  const coach = {apiKey:'test',model:'test',endpoint:'https://example.invalid/ai',monthlyLimit:10,brands:['fitapp']};
  const app = createApp(pool,{coach}).listen(0,'127.0.0.1');
  t.after(async () => { await new Promise<void>(resolve=>app.close(()=>resolve())); });
  await new Promise(resolve=>app.once('listening',resolve));
  async function quota() {
    const response = await fetch('http://127.0.0.1:'+(app.address() as AddressInfo).port+'/api/admin/overview',
      {method:'POST',headers:{Cookie:owner.client.cookie,'Content-Type':'application/json'},body:'{}'});
    assert.equal(response.status,200);
    return (await response.json() as {monthly:unknown}).monthly;
  }
  const period = coachPeriods();
  await pool.execute('INSERT INTO ai_monthly_usage(month,requests) VALUES (?,3)',[period.month]);
  t.after(async () => { await pool.execute('DELETE FROM ai_monthly_usage WHERE month=?',[period.month]); });
  assert.deepEqual(await quota(),{used:3,limit:10,remaining:7,resetsAt:period.monthlyReset});
  coach.monthlyLimit=2;
  assert.deepEqual(await quota(),{used:3,limit:2,remaining:0,resetsAt:period.monthlyReset});
  coach.brands=[];
  assert.equal(await quota(),null);
});

test('register, session cookie, me and logout', async () => {
  const client = new Client();
  const address = email();
  const registered = await client.call('POST', '/api/auth/register', { email: address, password: 'una-clave-larga' });
  assert.equal(registered.status, 201);
  assert.match(registered.setCookie ?? '', /HttpOnly/i);
  assert.match(registered.setCookie ?? '', /SameSite=Lax/i);
  assert.match(registered.setCookie ?? '', /Path=\/api/i);
  const me = await client.call('GET', '/api/auth/me');
  assert.deepEqual(me.data, { email: address, revision: 0 });
  assert.equal((await client.call('POST', '/api/auth/logout', {})).status, 204);
  assert.equal((await client.call('GET', '/api/auth/me')).status, 401);
});

test('sessions survive browser restart, expire after 30 days and are revoked by logout', async () => {
  const client = new Client();
  const address = email();
  const credentials = { email: address, password: 'contraseña-persistente' };
  const registered = await client.call('POST', '/api/auth/register', credentials);
  assert.equal(registered.status, 201);
  assert.match(registered.setCookie ?? '', /Max-Age=2592000(?:;|$)/i);
  const sessionCookie = client.cookie;
  const [rows] = await pool.execute(
    'SELECT TIMESTAMPDIFF(DAY, created_at, expires_at) AS days FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)', [address],
  );
  assert.deepEqual(rows, [{ days: 30 }]);
  const afterReopen = await new Client().call('GET', '/api/auth/me', undefined, { Cookie: sessionCookie });
  assert.equal(afterReopen.status, 200);
  assert.equal(afterReopen.setCookie, null);
  await pool.execute(`UPDATE sessions SET created_at = UTC_TIMESTAMP(3) - INTERVAL 31 DAY,
    expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 DAY WHERE user_id = (SELECT id FROM users WHERE email = ?)`, [address]);
  assert.equal((await new Client().call('GET', '/api/auth/me', undefined, { Cookie: sessionCookie })).status, 401);
  const loggedIn = await client.call('POST', '/api/auth/login', credentials);
  assert.equal(loggedIn.status, 200);
  assert.match(loggedIn.setCookie ?? '', /Max-Age=2592000(?:;|$)/i);
  const freshCookie = client.cookie;
  assert.equal((await client.call('POST', '/api/auth/logout', {})).status, 204);
  assert.equal((await new Client().call('GET', '/api/auth/me', undefined, { Cookie: freshCookie })).status, 401);
});

async function googleStart(client: Client, intent: 'login' | 'link' | 'delete') {
  const response = await client.call('POST', '/api/auth/google/start', { intent }, { Origin: resetOrigin });
  assert.equal(response.status, 200);
  assert.match(response.setCookie ?? '', /HttpOnly; Secure; SameSite=Lax/i);
  return new URL(response.data.url).searchParams.get('state')!;
}

async function googleFinish(client: Client, state: string, subject: string, address: string) {
  const code = `qa-${state}`;
  googleUsers.set(code, { subject, email: address });
  return client.call('GET', '/api/auth/google/callback?' + new URLSearchParams({ code, state }));
}

test('B-49: Google creates an account, restores it by subject and confirms deletion with the same identity', async () => {
  const address = email();
  const subject = `new-${address}`;
  const client = new Client();
  const untrusted = await client.call('POST', '/api/auth/google/start', { intent: 'login' }, { Origin: 'https://elsewhere.example' });
  assert.equal(untrusted.status, 503);
  const attempt = await googleStart(client, 'login');
  const badState = await client.call('GET', '/api/auth/google/callback?code=ignored&state=invalid');
  assert.equal(badState.location, '/?google=failed#profile');
  const result = await googleFinish(client, attempt, subject, address);
  assert.equal(result.location, '/?google=ok#profile');
  assert.equal((await client.call('GET', '/api/auth/me')).data.email, address);
  const status = await client.call('POST', '/api/auth/google/status', {}, { Origin: resetOrigin });
  assert.deepEqual(status.data, { enabled: true, linked: true, hasPassword: false });
  assert.equal((await new Client().call('POST', '/api/auth/login', { email: address, password: 'otra-contraseña' })).status, 401);
  assert.equal((await client.call('POST', '/api/auth/logout', {})).status, 204);
  assert.equal((await googleFinish(client, await googleStart(client, 'login'), subject, email())).location, '/?google=ok#profile');
  assert.equal((await client.call('GET', '/api/auth/me')).data.email, address);
  assert.equal((await googleFinish(client, await googleStart(client, 'delete'), 'other-subject', address)).location, '/?google=different#profile');
  assert.equal((await googleFinish(client, await googleStart(client, 'delete'), subject, address)).location, '/?google=deleted#profile');
  assert.equal((await client.call('GET', '/api/auth/me')).status, 401);
});

test('B-49: email collision requires a signed-in link and Google then loads the same history', async () => {
  const address = email();
  const passwordSession = new Client();
  assert.equal((await passwordSession.call('POST', '/api/auth/register', { email: address, password: 'contraseña-enlazada' })).status, 201);
  assert.equal((await passwordSession.call('PUT', '/api/state', { baseRevision: 0, state: sampleState() })).status, 200);
  const expected = (await passwordSession.call('GET', '/api/state')).data;
  const googleSession = new Client();
  const subject = `linked-${address}`;
  assert.equal((await googleFinish(googleSession, await googleStart(googleSession, 'login'), subject, address)).location, '/?google=existing#profile');
  assert.equal((await googleSession.call('GET', '/api/auth/me')).status, 401);
  assert.equal((await googleFinish(passwordSession, await googleStart(passwordSession, 'link'), subject, email())).location, '/?google=different#profile');
  assert.equal((await googleFinish(passwordSession, await googleStart(passwordSession, 'link'), subject, address)).location, '/?google=linked#profile');
  assert.equal((await googleFinish(googleSession, await googleStart(googleSession, 'login'), subject, address)).location, '/?google=ok#profile');
  assert.deepEqual((await googleSession.call('GET', '/api/state')).data, expected);
});

test('register rejects duplicates, short passwords and bad emails; login checks the password', async () => {
  const client = new Client();
  const address = email();
  const password = 'gym123';
  assert.equal((await client.call('POST', '/api/auth/register', { email: address, password: 'corta' })).status, 400);
  assert.equal((await client.call('POST', '/api/auth/register', { email: 'no-es-email', password: 'una-clave-larga' })).status, 400);
  assert.equal((await client.call('POST', '/api/auth/register', { email: address, password })).status, 201);
  assert.equal((await new Client().call('POST', '/api/auth/register', { email: address.toUpperCase(), password: 'otra-clave-larga' })).status, 409);
  assert.equal((await new Client().call('POST', '/api/auth/login', { email: address, password: 'incorrecta-123' })).status, 401);
  assert.equal((await new Client().call('POST', '/api/auth/login', { email: 'nadie@example.com', password: 'incorrecta-123' })).status, 401);
  const login = await new Client().call('POST', '/api/auth/login', { email: ` ${address.toUpperCase()} `, password });
  assert.equal(login.status, 200);
});

test('QA-09: resets a password once, expires links, and preserves revision, workouts and measurements', async () => {
  const client = new Client();
  const address = email();
  const password = 'contraseña-anterior-qa';
  assert.equal((await client.call('POST', '/api/auth/register', { email: address, password })).status, 201);
  assert.equal((await client.call('PUT', '/api/state', { baseRevision: 0, state: sampleState() })).status, 200);
  const before = (await client.call('GET', '/api/state')).data;
  const visitor = new Client();
  const headers = { Origin: resetOrigin };
  const unknown = await visitor.call('POST', '/api/auth/recovery', { email: email() }, headers);
  assert.equal(unknown.status, 202);
  assert.equal((await visitor.call('POST', '/api/auth/recovery', { email: address }, { Origin: 'https://elsewhere.example' })).status, 503);
  async function requestLink(index: number) {
    const response = await visitor.call('POST', '/api/auth/recovery', { email: address }, headers);
    assert.deepEqual(response, unknown);
    for (let i = 0; i < 150 && !recoveryInbox.get(address)?.[index]; i++) await delay(20);
    const message = recoveryInbox.get(address)?.[index];
    assert.ok(message, 'El correo debe llegar al buzón de QA.');
    const link = new URL(message);
    assert.equal(link.origin, resetOrigin);
    assert.equal(link.search, '');
    assert.match(link.hash, /^#restablecer=[\w-]{43}$/);
    return link.hash.slice('#restablecer='.length);
  }
  const expired = await requestLink(0);
  await pool.execute(
    'UPDATE password_resets SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id = (SELECT id FROM users WHERE email = ?)',
    [address],
  );
  assert.equal((await visitor.call('POST', '/api/auth/reset', { token: expired, password: 'nueva-contraseña-qa' })).status, 422);
  const token = await requestLink(1);
  assert.equal((await visitor.call('POST', '/api/auth/reset', { token, password: 'corta' })).status, 400);
  const attempts = await Promise.all(['rutina', 'pesas2'].map(async next => ({
    password: next, status: (await visitor.call('POST', '/api/auth/reset', { token, password: next })).status,
  })));
  assert.deepEqual(attempts.map(attempt => attempt.status).sort(), [204, 422]);
  assert.equal((await client.call('GET', '/api/state')).status, 401);
  assert.equal((await visitor.call('POST', '/api/auth/login', { email: address, password })).status, 401);
  assert.equal((await visitor.call('POST', '/api/auth/login', { email: address, password: attempts.find(attempt => attempt.status === 204)!.password })).status, 200);
  assert.deepEqual((await visitor.call('GET', '/api/state')).data, before);
});

test('sync preserves an empty quick workout without creating a routine or linking a program step', async () => {
  const client = new Client();
  assert.equal((await client.call('POST', '/api/auth/register', { email: email(), password: 'contraseña-qa' })).status, 201);
  const state = createInitialState();
  state.activeWorkout = {
    id: 'quick-qa', routineId: FREE_WORKOUT_ROUTINE_ID, routineName: 'Entrenamiento rápido',
    startedAt: '2026-11-24T12:00:00.000Z', finishedAt: null, sets: [],
  };
  assert.equal((await client.call('PUT', '/api/state', { baseRevision: 0, state })).status, 200);
  const read = await client.call('GET', '/api/state');
  assert.deepEqual(read.data.state.activeWorkout, state.activeWorkout);
  assert.deepEqual(read.data.state.routines, state.routines);
});

test('state requires a session and non-JSON writes are refused', async () => {
  assert.equal((await new Client().call('GET', '/api/state')).status, 401);
  const response = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a@b.co&password=x' });
  assert.equal(response.status, 415);
});

test('coach exige cuenta, respeta marca, valida respuestas y conserva el límite mensual ante fallas',async()=>{
  const client=new Client();await client.call('POST','/api/auth/register',{email:email(),password:'una-clave-larga'});
  let providerCalls=0;
  const aiServer=createApp(pool,{coach:{apiKey:'fake-key',model:'test',endpoint:'https://example.invalid/ai',monthlyLimit:2,brands:['fitapp']},coachFetch:async()=>{
    providerCalls++;
    return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:providerCalls===1?JSON.stringify({name:'Borrador',description:'General',category:'Fuerza',exercises:[{exerciseId:'goblet-squat',sets:2,reps:10,weight:0,restSeconds:60,durationSeconds:null}]}):'{}'}}]}));
  }}).listen(0,'127.0.0.1');
  await new Promise(resolve=>aiServer.once('listening',resolve));
  const origin=`http://127.0.0.1:${(aiServer.address() as AddressInfo).port}`;
  const payload={prompt:'Quiero entrenar las piernas',level:'Principiante',place:'gimnasio',minutes:30,brand:'fitapp'};
  const call=(data:unknown,cookie=client.cookie)=>fetch(origin+'/api/coach/routine',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(data)});
  try{
    assert.equal((await fetch(origin+'/api/coach/usage?brand=fitapp')).status,401);
    const quota=await fetch(origin+'/api/coach/usage?brand=fitapp',{headers:{Cookie:client.cookie}}).then(r=>r.json()) as {enabled:boolean;usage:CoachUsage};
    assert.equal(quota.enabled,true);assert.equal(quota.usage.daily.remaining,10);assert.equal(quota.usage.monthly.remaining,2);
    assert.equal((await call(payload,'')).status,401);
    assert.equal((await call({...payload,brand:'qivox'})).status,503);
    assert.equal((await call({...payload,prompt:'Me molesta la rodilla'})).status,422);
    assert.equal((await call({...payload,minutes:0})).status,400);assert.equal(providerCalls,0);
    assert.equal((await call(payload)).status,200);assert.equal((await call(payload)).status,502);
    assert.equal((await call(payload)).status,429);assert.equal(providerCalls,2);
    const after=await fetch(origin+'/api/coach/usage?brand=fitapp',{headers:{Cookie:client.cookie}}).then(r=>r.json()) as {usage:CoachUsage};
    assert.equal(after.usage.daily.remaining,8);assert.equal(after.usage.monthly.remaining,0);
  }finally{await new Promise(resolve=>aiServer.close(resolve));}
});

test('el chat requiere cuenta para consultar IA y la respuesta deja el progreso intacto', async () => {
  const client = new Client();
  await client.call('POST', '/api/auth/register', { email: email(), password: 'una-clave-larga' });
  const before = (await client.call('GET', '/api/state')).data;
  let calls = 0;
  const aiServer = createApp(pool, {
    coach: { apiKey: 'fake-key', model: 'test', endpoint: 'https://example.invalid/ai', monthlyLimit: 100, brands: ['fitapp'] },
    coachFetch: async () => {
      calls++;
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Compará series del mismo ejercicio.' } }] });
    },
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => aiServer.once('listening', resolve));
  const origin = `http://127.0.0.1:${(aiServer.address() as AddressInfo).port}`;
  const call = (prompt: string, cookie = client.cookie) => fetch(origin + '/api/coach/progress', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ brand: 'fitapp', prompt }),
  });
  try {
    assert.deepEqual(await (await fetch(origin + '/api/coach/progress?brand=fitapp')).json(), { enabled: true });
    assert.equal((await call('¿Cómo leo mis series?', '')).status, 401);
    assert.equal((await call('¿Qué hago con el dolor de rodilla?')).status, 422);
    assert.equal(calls, 0);
    assert.deepEqual(await (await call('¿Cómo leo mis series?')).json(), { answer: 'Compará series del mismo ejercicio.' });
    assert.equal(calls, 1);
    assert.deepEqual((await client.call('GET', '/api/state')).data, before);
  } finally {
    await new Promise(resolve => aiServer.close(resolve));
  }
});

test('las reservas diarias son atómicas, persisten entre conexiones y se borran con la cuenta',async()=>{
  const client=new Client(),address=email();await client.call('POST','/api/auth/register',{email:address,password:'una-clave-larga'});
  const [rows]=await pool.query('SELECT id FROM users WHERE email=?',[address]);const userId=Number((rows as {id:number}[])[0].id);
  const day=new Date('2099-12-20T12:00:00.000Z');
  const results=await Promise.all(Array.from({length:20},()=>reserveCoachUsage(pool,userId,100,day)));
  assert.equal(results.filter(r=>r==='ok').length,10);assert.equal(results.filter(r=>r==='daily').length,10);
  const otherConnection=createPool(dbConfig(true));
  try{const usage=await loadCoachUsage(otherConnection,userId,100,day);assert.equal(usage.daily.remaining,0);assert.equal(usage.monthly.remaining,90);}finally{await otherConnection.end();}
  assert.equal(await reserveCoachUsage(pool,userId,100,new Date('2099-12-21T12:00:00Z')),'ok');
  assert.equal((await loadCoachUsage(pool,userId,100,new Date('2100-01-01T12:00:00Z'))).monthly.remaining,100);
  assert.equal((await client.call('DELETE','/api/account',{password:'una-clave-larga'})).status,204);
  const [count]=await pool.query('SELECT COUNT(*) AS total FROM ai_daily_usage WHERE user_id=?',[userId]);assert.equal(Number((count as {total:number}[])[0].total),0);
});

test('el cupo global no se excede con solicitudes concurrentes y no consume días cuando está agotado',async()=>{
  const client=new Client(),address=email();await client.call('POST','/api/auth/register',{email:address,password:'una-clave-larga'});
  const [rows]=await pool.query('SELECT id FROM users WHERE email=?',[address]);const userId=Number((rows as {id:number}[])[0].id);
  const day=new Date('2099-11-20T12:00:00.000Z');
  const results=await Promise.all(Array.from({length:15},()=>reserveCoachUsage(pool,userId,5,day)));
  assert.equal(results.filter(r=>r==='ok').length,5);assert.equal(results.filter(r=>r==='monthly').length,10);
  const usage=await loadCoachUsage(pool,userId,5,day);assert.equal(usage.monthly.remaining,0);assert.equal(usage.daily.remaining,5);
});


test('a full state round trips through the relational tables exactly', async () => {
  const client = new Client();
  await client.call('POST', '/api/auth/register', { email: email(), password: 'una-clave-larga' });
  assert.deepEqual((await client.call('GET', '/api/state')).data, { revision: 0, state: null });
  const state = sampleState();
  const saved = await client.call('PUT', '/api/state', { baseRevision: 0, state });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.revision, 1);
  const loaded = await client.call('GET', '/api/state');
  assert.equal(loaded.data.revision, 1);
  assert.deepEqual(loaded.data.state, state);
  state.favoriteExerciseIds = [];
  assert.equal((await client.call('PUT', '/api/state', { baseRevision: 1, state })).status, 200);
  assert.deepEqual((await client.call('GET', '/api/state')).data.state, state, 'quitar favoritos también se guarda');
});

test('otro dispositivo recupera el progreso de dominadas, cardio y peso corporal desde MariaDB', async () => {
  const original = new Client();
  const secondDevice = new Client();
  const credentials = { email: email(), password: 'clave-qa-progreso' };
  const state = createQaState(new Date(2026, 0, 21, 12));

  assert.equal((await original.call('POST', '/api/auth/register', credentials)).status, 201);
  assert.equal((await original.call('PUT', '/api/state', { baseRevision: 0, state })).status, 200);
  assert.equal((await secondDevice.call('GET', '/api/state')).status, 401);
  assert.equal((await secondDevice.call('POST', '/api/auth/login', credentials)).status, 200);

  const restored = await secondDevice.call('GET', '/api/state');
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.data, { revision: 1, state });
  const history = restored.data.state.history as typeof state.history;
  const pullUps = history.filter(workout => workout.routineId === 'qa-dominadas')
    .map(workout => workout.sets.filter(set => set.exerciseId === 'pull-up' && set.completed));
  assert.deepEqual(pullUps.map(sets => Math.max(...sets.map(set => set.weight))), [6.25, 2.5, 0]);
  assert.equal(pullUps[0].reduce((reps, set) => reps + set.reps, 0), 24);
  assert.equal(workoutVolume({ sets: pullUps[0] }), 150);
  assert.equal(workoutTimedSeconds(history.find(workout => workout.routineId === 'qa-cinta')!), 1200);
  assert.equal(restored.data.state.weights.at(-1)?.weight, 75.2);
});

test('una sesión vencida exige ingresar de nuevo y conserva el progreso guardado', async () => {
  const client = new Client();
  const credentials = { email: email(), password: 'clave-qa-vencimiento' };
  const state = createQaState(new Date(2026, 0, 21, 12));
  assert.equal((await client.call('POST', '/api/auth/register', credentials)).status, 201);
  assert.equal((await client.call('PUT', '/api/state', { baseRevision: 0, state })).status, 200);
  await pool.query(`
    UPDATE sessions INNER JOIN users ON users.id = sessions.user_id
    SET sessions.expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 DAY WHERE users.email = ?
  `, [credentials.email]);

  assert.equal((await client.call('GET', '/api/auth/me')).status, 401);
  assert.equal((await client.call('PUT', '/api/state', { baseRevision: 1, state: createInitialState() })).status, 401);
  assert.equal((await client.call('POST', '/api/auth/login', credentials)).status, 200);
  assert.deepEqual((await client.call('GET', '/api/state')).data, { revision: 1, state });
});

test('dos dispositivos que guardan a la vez producen una revisión y un conflicto sin mezclar datos', async () => {
  const devices = [new Client(), new Client()];
  const credentials = { email: email(), password: 'clave-qa-concurrencia' };
  const state = createQaState(new Date(2026, 0, 21, 12));
  assert.equal((await devices[0].call('POST', '/api/auth/register', credentials)).status, 201);
  assert.equal((await devices[0].call('PUT', '/api/state', { baseRevision: 0, state })).status, 200);
  assert.equal((await devices[1].call('POST', '/api/auth/login', credentials)).status, 200);

  const changes = [74.8, 75.6].map(weight => {
    const draft = structuredClone(state);
    draft.profile.weight = weight;
    draft.weights[draft.weights.length - 1].weight = weight;
    return draft;
  });
  const results = await Promise.all(devices.map((device, index) => device.call('PUT', '/api/state', { baseRevision: 1, state: changes[index] })));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const winner = results.findIndex(result => result.status === 200);
  assert.equal(results[winner].data.revision, 2);
  assert.equal(results[1 - winner].data.revision, 2);
  assert.deepEqual(results[1 - winner].data.state, changes[winner]);
  for (const device of devices) {
    assert.deepEqual((await device.call('GET', '/api/state')).data, { revision: 2, state: changes[winner] });
  }
});

test('stale revisions get 409 with the current server data; invalid states get 422 and change nothing', async () => {
  const client = new Client();
  await client.call('POST', '/api/auth/register', { email: email(), password: 'una-clave-larga' });
  const state = sampleState();
  await client.call('PUT', '/api/state', { baseRevision: 0, state });
  const stale = await client.call('PUT', '/api/state', { baseRevision: 0, state: createInitialState() });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.revision, 1);
  assert.deepEqual(stale.data.state, state);

  const invalid = structuredClone(state) as unknown as { routines: { exercises: { exerciseId: string }[] }[] };
  invalid.routines[0].exercises[0].exerciseId = 'inexistente';
  assert.equal((await client.call('PUT', '/api/state', { baseRevision: 1, state: invalid })).status, 422);
  assert.equal((await client.call('PUT', '/api/state', { baseRevision: 1 })).status, 422);
  // Una app sin actualizar (estado de una versión anterior) no puede pisar la cuenta: tiene que actualizarse.
  const outdated = await client.call('PUT', '/api/state', { baseRevision: 1, state: { ...createInitialState(), version: 3 } });
  assert.equal(outdated.status, 422);
  assert.match(outdated.data.error, /Actualizá la app/);
  assert.deepEqual((await client.call('GET', '/api/state')).data, { revision: 1, state });
  assert.equal((await client.call('PUT', '/api/state', { state })).status, 400);
  assert.deepEqual((await client.call('GET', '/api/state')).data, { revision: 1, state });
});

test('users only ever see their own data', async () => {
  const alice = new Client();
  const bob = new Client();
  await alice.call('POST', '/api/auth/register', { email: email(), password: 'una-clave-larga' });
  await bob.call('POST', '/api/auth/register', { email: email(), password: 'una-clave-larga' });
  const state = sampleState();
  await alice.call('PUT', '/api/state', { baseRevision: 0, state });
  // Same client-generated ids in another account must not collide.
  assert.equal((await bob.call('PUT', '/api/state', { baseRevision: 0, state: createInitialState() })).status, 200);
  assert.deepEqual((await bob.call('GET', '/api/state')).data.state, createInitialState());
  assert.deepEqual((await alice.call('GET', '/api/state')).data.state, state);
});

test('admin overview requires an explicit grant and a fresh password, counts people and hides workout details', async () => {
  const owner = new Client(), learner = new Client(), otherDevice = new Client();
  const address = email(), pupil = email(), password = 'admin-test-only';
  const overview = (client: Client, filters = {}) => client.call('POST','/api/admin/overview',filters);
  assert.equal((await overview(owner)).status,401);
  await owner.call('POST','/api/auth/register',{email:address,password,admin:true});
  await learner.call('POST','/api/auth/register',{email:pupil,password});
  assert.equal((await overview(owner)).status,403);
  await pool.execute('INSERT INTO superadmins (user_id) SELECT id FROM users WHERE email=?',[address]);
  assert.equal((await owner.call('POST','/api/presence',{})).data.admin,true);
  assert.equal((await overview(owner)).status,423);
  assert.equal((await owner.call('POST','/api/admin/unlock',{password:'wrong'})).status,403);
  assert.equal((await owner.call('POST','/api/admin/unlock',{password})).status,204);
  const initial = await overview(owner);
  assert.equal(initial.status,200);
  assert.equal((await overview(owner,{q:address})).data.count,0);
  const state=sampleState();
  await learner.call('PUT','/api/state',{baseRevision:0,state});
  await pool.execute('UPDATE workouts w JOIN users u ON u.id=w.user_id SET w.finished_at=UTC_TIMESTAMP(3) WHERE u.email=? AND w.is_active=0',[pupil]);
  assert.equal((await learner.call('POST','/api/presence',{training:true})).data.admin,false);
  await otherDevice.call('POST','/api/auth/login',{email:pupil,password});
  await otherDevice.call('POST','/api/presence',{});
  const {data} = await overview(owner,{q:pupil,filter:'training'});
  assert.equal(data.count,1);
  assert.equal(data.metrics.online,initial.data.metrics.online+1);
  assert.equal(data.metrics.trained,initial.data.metrics.trained+1);
  assert.equal(data.users[0].week,1);
  assert.deepEqual(Object.keys(data.users[0]).sort(),['id','name','email','created','last','seen','sessions','week','signedIn','online','training','students','learner'].sort());
  assert.equal((await overview(learner)).status,403);
  await learner.call('POST','/api/auth/logout',{});
  assert.equal((await overview(owner,{q:pupil,filter:'training'})).data.count,0);
  await pool.query('UPDATE sessions SET seen_at=UTC_TIMESTAMP(3)-INTERVAL 100 SECOND WHERE seen_at IS NOT NULL');
  assert.equal((await overview(owner,{q:pupil,filter:'online'})).data.count,0);
  assert.equal((await overview(owner,{q:pupil})).data.users[0].signedIn,true);
  assert.equal((await overview(owner,{q:pupil,filter:'today'})).data.count,1);
  assert.equal((await overview(owner,{filter:'unknown'})).status,400);
  await owner.call('POST','/api/admin/lock',{});
  assert.equal((await overview(owner)).status,423);
  await pool.execute('DELETE FROM superadmins WHERE user_id IN (SELECT id FROM users WHERE email=?)',[address]);
  assert.equal((await overview(owner)).status,403);
});

test('single-use student links work before registration and require consent from one other account', async () => {
  const trainer = new Client(), first = new Client(), second = new Client();
  const password = 'entrenamiento-qa';
  const path = '/api/training/invites';
  const address = email();
  await trainer.call('POST', '/api/auth/register', { email: address, password });
  assert.equal((await trainer.call('POST', path, {})).status, 400);
  assert.equal((await trainer.call('POST', path, { email: 'invalid' })).status, 400);
  const { token } = (await trainer.call('POST', path, { mode: 'link' })).data;
  const other = (await trainer.call('POST', path, { mode: 'link' })).data.token;
  assert.match(token, /^[\w-]{43}$/);
  assert.notEqual(token, other);
  assert.equal((await trainer.call('POST', path + '/accept', { token })).status, 404);
  assert.equal((await first.call('POST', path + '/accept', { token })).status, 401);
  for (const client of [first, second]) {
    assert.equal((await client.call('POST', '/api/auth/register', { email: email(), password })).status, 201);
    const preview = await client.call('GET', path + '/' + token);
    assert.equal(preview.status, 200);
    assert.equal(preview.data.email, '');
  }
  assert.equal((await trainer.call('GET', '/api/training')).data.students.length, 0);
  const results = await Promise.all([first, second].map(client => client.call('POST', path + '/accept', { token })));
  assert.deepEqual(results.map(r => r.status).sort(), [204, 404]);
  const students = (await trainer.call('GET', '/api/training')).data.students;
  assert.equal(students.length, 1);
  assert.equal(students[0].sharesWeight, false);
  assert.equal((await first.call('GET', path + '/' + token)).status, 404);
  assert.equal((await first.call('GET', path + '/' + other)).status, 200);
  await pool.execute('UPDATE training_invites SET expires_at = UTC_TIMESTAMP(3) WHERE token_hash = UNHEX(SHA2(?,256))', [other]);
  assert.equal((await second.call('POST', path + '/accept', { token: other })).status, 404);
});

test('trainer invitations, learner consent and assignments are scoped to the linked accounts', async () => {
  const trainer = new Client(), student = new Client(), stranger = new Client();
  const [trainerEmail, studentEmail, strangerEmail] = [email(), email(), email()];
  for (const [client, address] of [[trainer, trainerEmail], [student, studentEmail], [stranger, strangerEmail]] as const) {
    assert.equal((await client.call('POST', '/api/auth/register', { email: address, password: 'entrenamiento-qa' })).status, 201);
  }
  const trainerState = sampleState();
  trainerState.profile.name = 'Profe Alex';
  const studentState = sampleState();
  studentState.profile.name = 'Sol';
  assert.equal((await trainer.call('PUT', '/api/state', { baseRevision: 0, state: trainerState })).status, 200);
  assert.equal((await student.call('PUT', '/api/state', { baseRevision: 0, state: studentState })).status, 200);

  const previous = await trainer.call('POST', '/api/training/invites', { email: studentEmail });
  const invite = await trainer.call('POST', '/api/training/invites', { email: studentEmail.toUpperCase() });
  assert.equal(invite.status, 201);
  const { token } = invite.data;
  assert.equal((await student.call('GET', `/api/training/invites/${previous.data.token}`)).status, 404);
  assert.equal((await stranger.call('GET', `/api/training/invites/${token}`)).status, 404);
  assert.equal((await stranger.call('POST', '/api/training/invites/accept', { token })).status, 404);
  assert.deepEqual((await student.call('GET', `/api/training/invites/${token}`)).data, { name: 'Profe Alex', email: trainerEmail });
  const accepted = await Promise.all([1, 2].map(() => student.call('POST', '/api/training/invites/accept', { token })));
  assert.deepEqual(accepted.map(result => result.status).sort(), [204, 404]);

  const [learner] = (await trainer.call('GET', '/api/training')).data.students;
  const [profe] = (await student.call('GET', '/api/training')).data.trainers;
  assert.equal(learner.email, studentEmail);
  assert.equal(learner.sessions, 1);
  assert.equal(profe.sharesWeight, false);
  const progressPath = `/api/training/students/${learner.id}/progress`;
  assert.equal((await stranger.call('GET', progressPath)).status, 404);
  const report = (await trainer.call('GET', progressPath)).data;
  assert.equal(report.weight, null);
  assert.equal(report.sessions.length, 1);
  assert.equal(report.sessions[0].sets.length, studentState.history[0].sets.filter(set => set.completed).length);
  assert.deepEqual(Object.keys(report.sessions[0].sets[0]).sort(), ['durationSeconds', 'exerciseName', 'reps', 'weight']);
  const sharePath = `/api/training/trainers/${profe.id}/weight`;
  assert.equal((await stranger.call('PUT', sharePath, { shareWeight: true })).status, 404);
  assert.equal((await student.call('PUT', sharePath, { shareWeight: true })).status, 204);
  assert.equal((await trainer.call('GET', progressPath)).data.weight.weight, 68.5);
  assert.equal((await student.call('PUT', sharePath, { shareWeight: false })).status, 204);
  assert.equal((await trainer.call('GET', progressPath)).data.weight, null);

  const assignmentPath = `/api/training/students/${learner.id}/assignments`;
  assert.equal((await stranger.call('POST', assignmentPath, { kind: 'week' })).status, 404);
  const routinePayload = { kind: 'routine', routineId: 'upper-body', requestId: '11'.repeat(16) };
  const assigned = await trainer.call('POST', assignmentPath, routinePayload);
  assert.equal(assigned.status, 201);
  assert.deepEqual((await trainer.call('POST', assignmentPath, routinePayload)).data, assigned.data);
  assert.equal((await trainer.call('POST', assignmentPath, { kind: 'week' })).status, 201);
  assert.equal((await trainer.call('POST', assignmentPath, { kind: 'recurring', routineId: 'upper-body', weekdays: [0, 0] })).status, 400);
  assert.equal((await trainer.call('POST', assignmentPath, { kind: 'recurring', routineId: 'upper-body', weekdays: [0, 2, 4] })).status, 201);
  const { assignments } = (await student.call('GET', '/api/training')).data;
  assert.equal(assignments.length, 3);
  const week = assignments.find((assignment: { week: unknown; weekMode?: string }) => assignment.week && !assignment.weekMode);
  assert.equal(week.week[1], null);
  assert.ok(week.routines.every((routine: { id: string }) => week.week.includes(routine.id) && routine.id.startsWith('asignada-')));
  const recurring = assignments.find((assignment: { weekMode?: string }) => assignment.weekMode === 'merge');
  const recurringId = recurring.routines[0].id;
  assert.deepEqual(recurring.week, [recurringId, null, recurringId, null, recurringId, null, null]);
  assert.equal(recurring.routines.length, 1);
  assert.deepEqual((await student.call('GET', '/api/state')).data.state.weeklyPlan, studentState.weeklyPlan);
  assert.deepEqual((await stranger.call('GET', '/api/training')).data.assignments, []);

  const variant={...trainerState.routines[0].exercises[0],weight:35};
  assert.equal((await trainer.call('POST',assignmentPath,{kind:'routine',routineId:'upper-body',exercises:[{...variant,sets:-1}]})).status,422);
  assert.equal((await trainer.call('POST',assignmentPath,{kind:'routine',routineId:'upper-body',exercises:[variant]})).status,201);
  assert.equal((await trainer.call('GET','/api/training')).data.students[0].weekly.pending,4);
  const changed={...studentState,routines:[...studentState.routines,...recurring.routines],weeklyPlan:recurring.week,
    previousWeeks:[{until:'2026-12-11',plan:studentState.weeklyPlan}],history:studentState.history.map(w=>({...w,partial:true}))};
  assert.equal((await student.call('PUT','/api/state',{baseRevision:1,state:changed})).status,200);
  const roundtrip=(await student.call('GET','/api/state')).data.state;
  assert.deepEqual(roundtrip.previousWeeks,changed.previousWeeks);
  assert.equal(roundtrip.history[0].partial,true);
  assert.equal((await trainer.call('GET','/api/training')).data.students[0].weekly.pending,3);

  const queryPath='/api/training/trainers/'+profe.id+'/questions';
  const payload={workoutId:studentState.history[0].id,question:'¿Qué ajustamos?'};
  assert.equal((await stranger.call('POST',queryPath,payload)).status,404);
  assert.equal((await student.call('POST',queryPath,{...payload,workoutId:'otra'})).status,404);
  const question=await student.call('POST',queryPath,payload);
  assert.equal(question.status,201);
  assert.equal((await stranger.call('GET','/api/training')).data.questions.length,0);
  const path='/api/training/questions/'+question.data.id+'/reply';
  assert.equal((await student.call('PUT',path,{reply:'Inválida'})).status,404);
  assert.equal((await stranger.call('PUT',path,{reply:'Inválida'})).status,404);
  assert.equal((await trainer.call('PUT',path,{reply:'Revisemos juntos.'})).status,204);
  const thread=(await student.call('GET','/api/training?inbox=1')).data.questions[0];
  assert.equal(thread.reply,'Revisemos juntos.');
  assert.equal(thread.question,payload.question);
  assert.equal('notes' in thread,false);

  assert.equal((await student.call('DELETE', `/api/training/links/trainer/${profe.id}`, {})).status, 204);
  assert.equal((await trainer.call('GET','/api/training')).data.questions.length,0);
  assert.equal((await student.call('GET','/api/training')).data.questions.length,0);
  assert.equal((await trainer.call('GET', progressPath)).status, 404);
  assert.equal((await trainer.call('POST', assignmentPath, { kind: 'week' })).status, 404);
  assert.deepEqual((await student.call('GET', '/api/training')).data.assignments, []);
  assert.equal((await student.call('GET', '/api/state')).data.state.history.length, 1);
});

test('deleting the account requires the password and removes every row', async () => {
  const client = new Client();
  const address = email();
  await client.call('POST', '/api/auth/register', { email: address, password: 'una-clave-larga' });
  await client.call('PUT', '/api/state', { baseRevision: 0, state: sampleState() });
  const [users] = await pool.query('SELECT id FROM users WHERE email = ?', [address]);
  const userId = (users as { id: number }[])[0].id;
  const tables = ['sessions', 'routines', 'routine_exercises', 'workouts', 'workout_sets', 'scheduled_workouts', 'weight_records', 'weekly_plan', 'favorite_exercises', 'training_programs'];
  const countRows = async (table: string) => {
    const [rows] = await pool.query('SELECT COUNT(*) AS n FROM ?? WHERE user_id = ?', [table, userId]);
    return Number((rows as { n: number }[])[0].n);
  };
  assert.equal((await client.call('DELETE', '/api/account', { password: 'otra-cosa-123' })).status, 401);
  for (const table of tables) assert.ok(await countRows(table) > 0, `${table} conserva los datos antes de borrar`);
  assert.equal((await client.call('DELETE', '/api/account', { password: 'una-clave-larga' })).status, 204);
  const [rows] = await pool.query('SELECT COUNT(*) AS n FROM users WHERE email = ?', [address]);
  assert.equal(Number((rows as { n: number }[])[0].n), 0);
  for (const table of tables) assert.equal(await countRows(table), 0, `${table} borra los datos de la cuenta`);
});

test('login attempts are rate limited per email and IP', async () => {
  const limited = createApp(pool).listen(0, '127.0.0.1');
  await new Promise((resolve) => limited.once('listening', resolve));
  const url = `http://127.0.0.1:${(limited.address() as AddressInfo).port}/api/auth/login`;
  const attempt = () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'objetivo@example.com', password: 'probando-123' }) });
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await attempt()).status);
  await new Promise((resolve) => limited.close(resolve));
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
  assert.equal(statuses[10], 429);
});

test('la instalación restaura las claves foráneas de los IDs exactos con borrado en cascada', async () => {
  const [references] = await pool.query(`
    SELECT TABLE_NAME AS child, REFERENCED_TABLE_NAME AS parent, DELETE_RULE AS deleteRule
    FROM information_schema.REFERENTIAL_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME IN (?, ?)
    ORDER BY TABLE_NAME
  `, ['fk_routine_exercises_routine', 'fk_workout_sets_workout']);

  assert.deepEqual(references, [
    { child: 'routine_exercises', parent: 'routines', deleteRule: 'CASCADE' },
    { child: 'workout_sets', parent: 'workouts', deleteRule: 'CASCADE' },
  ]);
  assert.deepEqual(await migrate(pool), []);
});

test('ids that differ only in case, accents or trailing spaces are distinct rows', async () => {
  const client = new Client();
  await client.call('POST', '/api/auth/register', { email: email(), password: 'una-clave-larga' });
  const state = createInitialState();
  const base = state.routines[0];
  state.routines.push({ ...base, id: base.id.toUpperCase(), name: 'Mayúsculas' }, { ...base, id: base.id + ' ', name: 'Con espacio' });
  state.weights = [{ id: 'ss', date: '2026-11-15', weight: 70 }, { id: 'ß', date: '2026-11-16', weight: 71 }];
  state.schedule = [{ id: 'p', date: '2026-11-17', routineId: base.id }, { id: 'P', date: '2026-11-18', routineId: base.id }];
  assert.equal((await client.call('PUT', '/api/state', { baseRevision: 0, state })).status, 200);
  assert.deepEqual((await client.call('GET', '/api/state')).data.state, state);
});

test('emails compare exactly after lowercase normalisation; login returns the stored email', async () => {
  const address = `acento-${Date.now()}@example.com`;
  assert.equal((await new Client().call('POST', '/api/auth/register', { email: address, password: 'una-clave-larga' })).status, 201);
  assert.equal((await new Client().call('POST', '/api/auth/register', { email: address.replace('acento', 'acentó'), password: 'una-clave-larga' })).status, 201);
  const login = await new Client().call('POST', '/api/auth/login', { email: address.toUpperCase(), password: 'una-clave-larga' });
  assert.equal(login.data.email, address);
});

test('bodies are size-limited per route and parser errors keep their 4xx status', async () => {
  const huge = 'x'.repeat(20_000);
  assert.equal((await new Client().call('POST', '/api/auth/login', { email: huge, password: 'x' })).status, 413);
  const client = new Client();
  await client.call('POST', '/api/auth/register', { email: email(), password: 'una-clave-larga' });
  const big = createInitialState();
  big.routines[0].description = 'y'.repeat(2000);
  const tooBig = { baseRevision: 0, state: big, padding: 'z'.repeat(6_100_000) };
  assert.equal((await client.call('PUT', '/api/state', tooBig)).status, 413);
  const charset = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-16' }, body: '{}' });
  assert.ok(charset.status >= 400 && charset.status < 500, `status ${charset.status}`);
});

test('weekly plan and one-off rest days are stored', async () => {
  const client = new Client();
  await client.call('POST', '/api/auth/register', { email: email(), password: 'una-clave-larga' });
  const state = createInitialState();
  state.weeklyPlan = ['upper-body', null, null, 'lower-body', null, null, 'at-home'];
  state.schedule = [{ id: 'rest', date: '2026-11-16', routineId: null }, { id: 'extra', date: '2026-11-18', routineId: 'full-body' }];
  assert.equal((await client.call('PUT', '/api/state', { baseRevision: 0, state })).status, 200);
  assert.deepEqual((await client.call('GET', '/api/state')).data.state, state);
});

test('the template upgrade preserves a saved library, its similarly named routines and its calendar', async () => {
  const client = new Client();
  assert.equal((await client.call('POST', '/api/auth/register', {email: email(), password: 'una-clave-larga'})).status, 201);
  const state = sampleState();
  const newIds = new Set(EXTRA_SEED_ROUTINES.map(routine => routine.id));
  state.routines = state.routines.filter(routine => !newIds.has(routine.id));
  const personal = {...state.routines[0], id: 'custom-example', name: EXTRA_SEED_ROUTINES[0].name, custom: true};
  state.routines.push(personal);
  assert.equal((await client.call('PUT', '/api/state', {baseRevision: 0, state})).status, 200);
  await pool.execute('DELETE FROM schema_migrations WHERE name = ?', ['018_extra_routine_templates.sql']);
  assert.deepEqual(await migrate(pool), ['018_extra_routine_templates.sql']);
  assert.deepEqual(await migrate(pool), []);
  const saved = (await client.call('GET', '/api/state')).data;
  assert.equal(saved.revision, 2);
  assert.deepEqual(saved.state.routines, [...state.routines, ...EXTRA_SEED_ROUTINES]);
  assert.deepEqual(saved.state.weeklyPlan, state.weeklyPlan);
  assert.deepEqual(saved.state.schedule, state.schedule);
  assert.deepEqual(saved.state.history, state.history);
});

test('B-79/84/86/87 · aislamiento, memoria, decisión, duplicado, concurrencia y revocación',async t=>{
  async function register(){
    const client=new Client(),address=email();
    assert.equal((await client.call('POST','/api/auth/register',{email:address,password:'qa-desk-test'})).status,201);
    const [rows]=await pool.query('SELECT id FROM users WHERE email=?',[address]);
    return {client,id:(rows as {id:number}[])[0].id};
  }
  const {client:s,id:student}=await register(),{client:p,id:trainer}=await register(),{client:other}=await register();
  const h={'X-FitBox-Brand':'fitapp'},prefix='/api/coach/desk/';
  const desk=(c:Client,m:string,path:string,body?:unknown)=>c.call(m,prefix+path,body,h);
  assert.equal((await desk(new Client(),'GET','memory')).status,401);
  assert.equal((await s.call('GET',prefix+'memory',undefined,{'X-FitBox-Brand':'other'})).status,403);
  assert.equal((await desk(s,'GET','mode')).data.mode,'local');
  assert.equal((await desk(s,'POST','interpret',{prompt:'mi semana'})).status,503);
  const content={messages:[{from:'user',text:'privado'}]};
  assert.equal((await desk(s,'PUT','memory',{version:0,content})).data.version,1);
  assert.equal((await desk(s,'PUT','memory',{version:0,content:null})).status,409);
  assert.equal((await desk(p,'GET','memory')).data.content,null);
  assert.deepEqual((await desk(s,'GET','memory')).data.content,content);
  assert.equal((await desk(s,'PUT','memory',{version:1,content:null})).data.version,2);
  const assignment='a'.repeat(32),routineId='asignada-'+assignment+'-1',exerciseId='bench-press';
  await pool.execute('INSERT INTO training_links(trainer_id,student_id,created_at) VALUES(?,?,UTC_TIMESTAMP(3))',[trainer,student]);
  await pool.execute("INSERT INTO training_assignments(id,trainer_id,student_id,title,definition,created_at,accepted_at) VALUES(?,?,?,'Demo','{}',UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",[assignment,trainer,student]);
  const state=sampleState();
  state.profile.focus='fuerza';
  const r={...state.routines[0],id:routineId,custom:true,name:'Demo',exercises:[{exerciseId,sets:1,reps:8,weight:20,restSeconds:60},{exerciseId:'seated-row',sets:1,reps:8,weight:20,restSeconds:60}]};
  state.routines.push(r);
  state.history=[1,2].map(n=>{
    const w=buildWorkout(r,'demo-'+n,new Date(Date.now()-n*86400000-60000).toISOString());
    w.sets.forEach(x=>x.completed=true);w.sets[0].note='privado';
    return completeWorkout(w,new Date(Date.now()-n*86400000).toISOString())!;
  });
  const put=await s.call('PUT','/api/state',{baseRevision:0,state});
  assert.equal(put.status,200,JSON.stringify(put.data?.error));
  assert.equal((await desk(p,'POST','feedback',{workoutId:'demo-1',effort:'facil'})).status,409);
  assert.equal((await desk(s,'POST','feedback',{workoutId:'demo-1',effort:'facil'})).status,204);
  const group=(await desk(p,'GET','team')).data.groups[0];
  assert.doesNotMatch(JSON.stringify(group),/privado|68\.5|María/);
  assert.equal(group.metrics[0].ids.length,2);
  assert.deepEqual((await desk(other,'GET','team')).data.groups,[]);
  const a={trainer,student,routineId,exerciseId,id:'b'.repeat(32),revision:1,version:0,action:'propose',after:21};
  const decide=(c:Client,args:object)=>desk(c,'POST','decision',{...a,...args});
  assert.equal((await decide(other,{})).status,403);
  assert.equal((await decide(s,{revision:0})).status,409);
  assert.equal((await decide(s,{auto:true})).data.state,'pending');
  assert.equal((await decide(s,{version:1,action:'approve'})).status,403);
  assert.equal((await decide(p,{version:1,action:'defer'})).data.state,'deferred');
  assert.equal((await decide(p,{version:2,action:'edit',after:20.5})).data.state,'approved');
  const accept={version:3,action:'accept'};
  const pair=await Promise.all([decide(s,accept),decide(s,accept)]);
  assert.equal(pair.filter(r=>r.data.duplicate).length,1);
  const read=async()=> (await s.call('GET','/api/state')).data;
  const saved=await read();
  assert.equal(saved.revision,2);
  assert.equal(saved.state.routines.find((x:any)=>x.id===routineId).exercises[0].weight,20.5);
  assert.equal(saved.state.history[0].sets[0].weight,20);
  assert.equal((await decide(s,{version:4,action:'undo',revision:2})).data.state,'undone');
  assert.equal((await read()).state.routines.find((x:any)=>x.id===routineId).exercises[0].weight,20);

  let sent='',calls=0;
  const coach={apiKey:'fake',model:'test',endpoint:'https://example.invalid/models/{model}:generateContent',monthlyLimit:1000,brands:['fitapp']};
  const ai=createApp(pool,{coach,reviewedRules:true,coachFetch:async(_url,init)=>{
    calls++;sent=String(init?.body);
    const text=JSON.stringify({action:calls===1?'history':'write',exerciseId});
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]});
  }}).listen(0,'127.0.0.1');
  await new Promise(resolve=>ai.once('listening',resolve));
  t.after(()=>{ai.close();});
  const post=(c:Client,path:string,body:object)=>fetch('http://127.0.0.1:'+(ai.address() as AddressInfo).port+prefix+path,
    {method:'POST',headers:{Cookie:c.cookie,'Content-Type':'application/json',...h},body:JSON.stringify(body)});
  const prompt='Cómo vengo en banca';
  assert.equal((await post(p,'interpret',{prompt,studentId:student})).status,403);
  const answer=await post(s,'interpret',{prompt});
  assert.equal(answer.status,200);
  assert.match((await answer.json() as {facts:string}).facts,/20 kg/);
  assert.doesNotMatch(sent,/privado|María|68\.5|example.com/);
  assert.equal((await post(s,'interpret',{prompt})).status,502);
  coach.monthlyLimit=1;
  assert.equal((await post(s,'interpret',{prompt})).status,429);
  assert.equal(calls,2);
  const policy={...a,action:'policy',mode:'auto',min:18,max:21,step:1,until:new Date(Date.now()+86400000).toISOString().slice(0,10),revision:3};
  assert.equal((await decide(p,policy)).status,403);
  const staleId='f'.repeat(32);
  assert.equal((await decide(p,{revision:3,id:staleId})).data.state,'approved');
  assert.equal((await post(p,'decision',policy)).status,200);
  assert.equal((await decide(s,{id:staleId,revision:3,version:1,action:'accept'})).status,409);
  assert.equal((await post(p,'decision',{...policy,exerciseId:'seated-row',mode:'review'})).status,200);
  assert.equal((await desk(p,'GET','team')).data.groups[0].policies.length,2);
  const change={...a,id:'c'.repeat(32),auto:true,policyVersion:1,revision:3};
  assert.equal((await (await post(s,'decision',{...change,id:'d'.repeat(32),after:22})).json() as {state:string}).state,'pending');
  assert.equal((await (await post(s,'decision',change)).json() as {state:string}).state,'applied');
  assert.equal((await (await post(s,'decision',change)).json() as {duplicate:boolean}).duplicate,true);
  assert.equal((await post(s,'decision',{...change,after:22})).status,409);
  const summary=(await desk(p,'GET','team')).data.groups[0];
  assert.doesNotMatch(JSON.stringify(summary),/privado/);
  assert.match(JSON.stringify(summary),/"automatic":true/);
  assert.equal((await post(p,'decision',{...policy,mode:'suggest',version:1,revision:4})).status,200);
  assert.equal((await (await post(s,'decision',{...change,id:'e'.repeat(32),after:20,revision:4})).json() as {state:string}).state,'pending');
  await pool.execute('DELETE FROM training_links WHERE trainer_id=? AND student_id=?',[trainer,student]);
  assert.equal((await decide(p,{revision:4})).status,403);
  assert.deepEqual((await desk(p,'GET','team')).data.groups,[]);
});
test('GymBro · invitación única, privacidad, reto, sesión y bloqueo',async()=>{
  const a=new Client(),b=new Client(),c=new Client();
  const call=(u:Client,action:string,args:object={})=>u.call('POST','/api/gym',{action,...args},{'X-FitBox-Brand':'fitapp'});
  assert.equal((await call(a,'list')).status,401);
  for(const u of [a,b,c])assert.equal((await u.call('POST','/api/auth/register',{email:email(),password:'gymbro-tests'})).status,201);
  assert.equal((await a.call('POST','/api/gym',{action:'list'})).status,403);
  const state=sampleState();
  assert.equal((await a.call('PUT','/api/state',{baseRevision:0,state})).status,200);
  const first=(await call(a,'invite')).data;
  await call(a,'revoke');
  assert.equal((await call(b,'join',first)).status,409);
  const invite=(await call(a,'invite')).data;
  assert.equal((await call(a,'join',invite)).status,409);
  assert.equal((await call(b,'preview',invite)).status,200);
  assert.equal((await call(b,'join',invite)).status,200);
  assert.equal((await call(c,'join',invite)).status,409);
  const link=(await call(b,'list')).data.list[0].id;
  const peer=async(u:Client)=>(await call(u,'list')).data.list.find((p:any)=>p.id===link);
  assert.equal((await call(a,'rank',{link,enabled:true})).status,200);
  assert.equal((await peer(b)).ranking,false);
  assert.equal((await call(b,'rank',{link,enabled:true})).status,200);
  assert.equal((await peer(a)).ranking,true);
  const offer={link,kind:'duel',days:7,goal:3};
  assert.equal((await call(c,'offer',offer)).status,409);
  const concurrent=await Promise.all([call(a,'offer',offer),call(a,'offer',offer)]);
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409]);
  const target={link,event:(await peer(b)).events[0].id};
  assert.equal((await call(c,'accept',target)).status,409);
  assert.equal((await call(a,'accept',target)).status,409);
  const accepted=await Promise.all([call(b,'accept',target),call(b,'accept',target)]);
  assert.deepEqual(accepted.map(r=>r.status).sort(),[200,409]);
  assert.equal((await peer(a)).events[0].mine.count,0);
  assert.equal((await call(a,'offer',{link,kind:'session',routineId:state.routines[0].id})).status,200);
  const shared=(await peer(b)).events.find((e:any)=>e.kind==='session');
  assert.ok(shared.details.routine.exercises.every((x:any)=>x.weight===0));
  assert.equal(shared.details.routine.description,'');
  assert.equal((await call(b,'accept',{link,event:shared.id})).status,200);
  assert.doesNotMatch(JSON.stringify(await peer(b)),/email|notes|password|@/);
  for(const kind of ['team','gain','reps','streak']){
    assert.equal((await call(a,'offer',{...offer,kind,goal:1,exerciseId:'bench-press'})).status,200);
    const event=(await peer(b)).events.find((e:any)=>e.kind===kind).id;
    assert.equal((await call(b,'accept',{link,event})).status,200);
  }
  await pool.execute('UPDATE gym_events SET started=UTC_TIMESTAMP(3)-INTERVAL 4 DAY WHERE link_id=?',[link]);
  const routine=shared.details.routine;
  routine.exercises=[{exerciseId:'bench-press',sets:1,reps:8,weight:20,restSeconds:60}];
  state.history=[1,2].map(n=>{
    const w=buildWorkout(routine,'gym-test-'+n,new Date(Date.now()-n*86400000-60000).toISOString());
    w.sets[0].completed=true;w.sets[0].reps=n===1?10:8;
    return completeWorkout(w,new Date(Date.now()-n*86400000).toISOString())!;
  });
  assert.equal((await a.call('PUT','/api/state',{baseRevision:1,state})).status,200);
  assert.equal((await call(a,'live',{event:shared.id,paused:true})).status,200);
  assert.equal((await call(b,'live',{event:shared.id,paused:false})).data.paused,true);
  assert.equal((await call(c,'live',{event:shared.id,paused:false})).status,409);
  assert.equal((await call(a,'pref',{key:link,enabled:true})).status,200);
  assert.equal((await call(a,'list')).data.prefs[link],true);
  assert.equal((await call(b,'list')).data.prefs[link],undefined);
  const totals=(await peer(b)).events;
  for(const [kind,count] of Object.entries({team:2,duel:2,reps:10,gain:25,streak:1})){
    assert.equal(totals.find((e:any)=>e.kind===kind).other.count,count,kind);
  }
  await pool.execute('UPDATE gym_events SET ends=UTC_TIMESTAMP(3)-INTERVAL 1 MINUTE WHERE link_id=?',[link]);
  state.history=[];
  assert.equal((await a.call('PUT','/api/state',{baseRevision:2,state})).status,200);
  assert.equal((await peer(b)).events.find((e:any)=>e.kind==='duel').other.count,2);
  assert.equal((await call(c,'join',(await call(a,'invite')).data)).status,200);
  const links=(await call(a,'list')).data.list.map((p:any)=>p.id);
  assert.equal((await call(b,'createGroup',{links,days:5})).status,409);
  assert.equal((await call(a,'createGroup',{links,days:5})).status,200);
  const groups=async(u:Client)=>(await call(u,'list')).data.groups;
  const group=(await groups(b))[0].id;
  assert.equal((await call(b,'joinGroup',{group})).status,200);
  assert.deepEqual((await groups(a))[0].board,[]);
  assert.equal((await call(c,'joinGroup',{group})).status,200);
  assert.equal((await groups(a))[0].board.length,3);
  assert.equal((await call(a,'choice',{link,objective:'habit',available:5})).status,200);
  assert.equal((await peer(b)).common,null);
  assert.equal((await call(b,'choice',{link,objective:'habit',available:6})).status,200);
  assert.deepEqual((await peer(a)).common,{days:4,objective:'habit'});
  assert.equal((await call(c,'choice',{link,objective:'habit',available:5})).status,409);
  await call(b,'choice',{link,objective:null});
  assert.equal((await peer(a)).common,null);
  const challenge={links,days:30,cooperative:true,metric:'sessions',target:30};
  assert.equal((await call(a,'createGroup',{...challenge,links:[]})).status,409);
  assert.equal((await call(a,'createGroup',{...challenge,links:[link]})).status,200);
  const pairTeam=(await groups(a)).find((g:any)=>g.cooperative);
  assert.equal(pairTeam.total,2);
  assert.equal((await call(b,'joinGroup',{group:pairTeam.id})).status,200);
  assert.equal((await groups(a)).find((g:any)=>g.id===pairTeam.id).active,true);
  assert.equal((await call(b,'cancelGroup',{group:pairTeam.id})).status,200);
  assert.equal((await call(a,'createGroup',{...challenge,target:-1})).status,409);
  assert.equal((await call(a,'createGroup',challenge)).status,200);
  const team=(await groups(a)).find((g:any)=>g.cooperative);
  const joins=await Promise.all([b,c].map(u=>call(u,'joinGroup',{group:team.id})));
  assert.ok(joins.every(r=>r.status===200));
  assert.equal((await groups(a)).find((g:any)=>g.cooperative).board.length,3);
  assert.equal((await call(b,'cancelGroup',{group:team.id})).status,200);
  assert.ok((await call(c,'list')).data.notices.some((n:any)=>n.activity===team.id));
  assert.ok((await peer(a)).events.find((e:any)=>e.kind==='duel').mine.log.length===2);
  assert.equal((await peer(b)).events.find((e:any)=>e.kind==='duel').other.log,undefined);
  assert.equal((await call(a,'offer',offer)).status,200);
  const pending=async()=>({link,event:(await peer(b)).events.find((e:any)=>e.kind==='duel'&&!e.done).id});
  const rejected=await pending();
  assert.notEqual(rejected.event,target.event);
  assert.equal((await call(b,'cancel',rejected)).status,200);
  assert.equal((await call(b,'accept',rejected)).status,409);
  assert.equal((await call(a,'offer',offer)).status,200);
  const expired=await pending();
  await pool.execute('UPDATE gym_events SET ends=UTC_TIMESTAMP(3)-INTERVAL 1 MINUTE WHERE id=?',[expired.event]);
  assert.equal((await call(b,'accept',expired)).status,409);
  assert.equal((await call(a,'offer',offer)).status,200);
  const rematch=await pending();
  assert.equal((await call(b,'accept',rematch)).status,200);
  assert.equal((await peer(b)).events.find((e:any)=>e.id===rematch.event).other.count,0);
  assert.equal((await peer(b)).events.find((e:any)=>e.id===target.event).other.count,2);
  assert.equal((await call(b,'block',{link})).status,200);
  assert.deepEqual(await groups(c),[]);
  await call(a,'unlink',{link:links.find((id:string)=>id!==link)});
  assert.deepEqual((await call(a,'list')).data.list,[]);
  assert.equal((await call(a,'unlink',{link})).status,409);
  assert.equal((await call(a,'join',(await call(b,'invite')).data)).status,409);
  assert.equal((await call(b,'unlink',{link})).status,200);
});
