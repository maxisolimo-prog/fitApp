import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { FitnessLevel, Profile, Routine, RoutineCategory, ScheduledWorkout, TrainingFocus, TrainingPlace, WeightRecord, Workout, WorkoutSet } from '../../src/app/core/models.ts';
import { STATE_VERSION, validateState, type FitAppState } from '../../src/app/core/workout-utils.ts';
import {groups} from './gym-groups.ts';
import {closeGymEvents} from './gym-scores.ts';
import { fromSqlDateTime, toSqlDateTime, transaction } from './db.ts';

type Row = RowDataPacket & Record<string, unknown>;
type Executor = Pool | PoolConnection;

async function rows(db: Executor, sql: string, params: unknown[]): Promise<Row[]> {
  const [result] = await db.query<Row[]>(sql, params);
  return result;
}

/** Inserts in chunks so a large history never exceeds max_allowed_packet. */
async function insertMany(db: PoolConnection, table: string, columns: string[], values: unknown[][]): Promise<void> {
  const chunk = 500;
  for (let start = 0; start < values.length; start += chunk) {
    const part = values.slice(start, start + chunk);
    const placeholders = part.map(() => `(${columns.map(() => '?').join(',')})`).join(',');
    await db.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES ${placeholders}`, part.flat());
  }
}

export interface StoredState { revision: number; state: FitAppState | null }

export async function loadRoutines(db: Executor, userId: number, ids?: string[]): Promise<Routine[]> {
  if (ids?.length === 0) return [];
  const params = ids ? [userId, ids] : [userId];
  const routineRows = await rows(db, `SELECT id, name, description, category, duration, level, custom FROM routines
    WHERE user_id = ?${ids ? ' AND id IN (?)' : ''} ORDER BY position`, params);
  const exerciseRows = await rows(db, `SELECT routine_id, exercise_id, sets, reps, weight, rest_seconds, duration_seconds
    FROM routine_exercises WHERE user_id = ?${ids ? ' AND routine_id IN (?)' : ''} ORDER BY routine_id, position`, params);
  const exercisesByRoutine = new Map<string, Routine['exercises']>();
  for (const row of exerciseRows) {
    const list = exercisesByRoutine.get(String(row['routine_id'])) ?? [];
    list.push({ exerciseId: String(row['exercise_id']), sets: Number(row['sets']), reps: Number(row['reps']), weight: Number(row['weight']), restSeconds: Number(row['rest_seconds']),
      ...(row['duration_seconds'] === null ? {} : { durationSeconds: Number(row['duration_seconds']) }) });
    exercisesByRoutine.set(String(row['routine_id']), list);
  }
  return routineRows.map(row => ({
    id: String(row['id']), name: String(row['name']), description: String(row['description']),
    category: row['category'] as RoutineCategory, duration: Number(row['duration']), level: row['level'] as FitnessLevel,
    exercises: exercisesByRoutine.get(String(row['id'])) ?? [],
    ...(row['custom'] === null ? {} : { custom: Number(row['custom']) === 1 }),
  }));
}

export async function loadWeeklyPlan(db: Executor, userId: number): Promise<FitAppState['weeklyPlan']> {
  const planRows = await rows(db, 'SELECT weekday, routine_id FROM weekly_plan WHERE user_id = ?', [userId]);
  const weeklyPlan: FitAppState['weeklyPlan'] = [null, null, null, null, null, null, null];
  for (const row of planRows) weeklyPlan[Number(row['weekday'])] = String(row['routine_id']);
  return weeklyPlan;
}

/** Rebuilds FitAppState (current version) from the relational rows. revision 0 means the account has no data yet. */
export async function loadState(db: Executor, userId: number): Promise<StoredState> {
  const [user] = await rows(db, 'SELECT name, goal, level, weekly_goal, weight, height_cm, setup_stage, focus, place, revision, previous_weeks FROM users WHERE id = ?', [userId]);
  if (!user) throw new Error('Usuario inexistente');
  const revision = Number(user['revision']);
  if (revision === 0) return { revision, state: null };

  const routines = await loadRoutines(db, userId);
  const workoutRows = await rows(db, 'SELECT id, is_active, is_partial, routine_id, routine_name, started_at, finished_at, notes, program_id, program_position FROM workouts WHERE user_id = ? ORDER BY position', [userId]);
  const setRows = await rows(db, 'SELECT workout_id, exercise_id, exercise_name, set_number, reps, weight, completed, duration_seconds, completed_at, note FROM workout_sets WHERE user_id = ? ORDER BY workout_id, position', [userId]);
  const scheduleRows = await rows(db, 'SELECT id, date, routine_id FROM scheduled_workouts WHERE user_id = ? ORDER BY date', [userId]);
  const weightRows = await rows(db, 'SELECT id, date, weight FROM weight_records WHERE user_id = ? ORDER BY date', [userId]);
  const weeklyPlan = await loadWeeklyPlan(db, userId);
  const favoriteRows = await rows(db, 'SELECT exercise_id FROM favorite_exercises WHERE user_id = ? ORDER BY exercise_id', [userId]);
  const programRows = await rows(db, 'SELECT definition FROM training_programs WHERE user_id = ?', [userId]);

  const setsByWorkout = new Map<string, WorkoutSet[]>();
  for (const row of setRows) {
    const list = setsByWorkout.get(String(row['workout_id'])) ?? [];
    list.push({
      exerciseId: String(row['exercise_id']), exerciseName: String(row['exercise_name']), setNumber: Number(row['set_number']), reps: Number(row['reps']), weight: Number(row['weight']), completed: Number(row['completed']) === 1,
      ...(row['duration_seconds'] === null ? {} : { durationSeconds: Number(row['duration_seconds']) }),
      ...(row['completed_at'] === null ? {} : { completedAt: fromSqlDateTime(String(row['completed_at'])) }),
      ...(row['note'] === null ? {} : { note: String(row['note']) }),
    });
    setsByWorkout.set(String(row['workout_id']), list);
  }
  let activeWorkout: Workout | null = null;
  const history: Workout[] = [];
  for (const row of workoutRows) {
    const workout: Workout = {
      id: String(row['id']), routineId: String(row['routine_id']), routineName: String(row['routine_name']),
      startedAt: fromSqlDateTime(String(row['started_at'])),
      finishedAt: row['finished_at'] === null ? null : fromSqlDateTime(String(row['finished_at'])),
      sets: setsByWorkout.get(String(row['id'])) ?? [],
      ...(row['is_partial'] ? { partial: true as const } : {}),
      ...(row['notes'] === null ? {} : { notes: String(row['notes']) }),
      ...(row['program_id'] === null ? {} : {programStep:{programId:String(row['program_id']),position:Number(row['program_position'])}}),
    };
    if (Number(row['is_active']) === 1) activeWorkout = workout; else history.push(workout);
  }
  const schedule: ScheduledWorkout[] = scheduleRows.map((row) => ({ id: String(row['id']), date: String(row['date']), routineId: row['routine_id'] === null ? null : String(row['routine_id']) }));
  const weights: WeightRecord[] = weightRows.map((row) => ({ id: String(row['id']), date: String(row['date']), weight: Number(row['weight']) }));

  const state: FitAppState = {
    version: STATE_VERSION,
    profile: {
      name: String(user['name']), goal: String(user['goal']), level: user['level'] as FitnessLevel,
      weeklyGoal: Number(user['weekly_goal']), weight: user['weight'] === null ? null : Number(user['weight']),
      heightCm: user['height_cm'] === null ? null : Number(user['height_cm']), setupStage: user['setup_stage'] as Profile['setupStage'],
      focus: user['focus'] as TrainingFocus, place: user['place'] as TrainingPlace,
    },
    routines, history, schedule, weeklyPlan, weights, activeWorkout,
    favoriteExerciseIds: favoriteRows.map(row => String(row['exercise_id'])),
    program: programRows.length ? JSON.parse(String(programRows[0]['definition'])) : null,
    ...(user['previous_weeks'] ? {previousWeeks: typeof user['previous_weeks'] === 'string' ? JSON.parse(user['previous_weeks']) : user['previous_weeks']} : {}),
  };
  return { revision, state };
}

/** DATETIME accepts years 1000–9999; anything outside 1970–9999 is not a real session anyway. */
function storableTimestamps(state: FitAppState): boolean {
  const ok = (iso: string | null) => iso === null || (Date.parse(iso) >= 0 && Date.parse(iso) < Date.UTC(10000, 0, 1));
  return [...state.history, ...(state.activeWorkout ? [state.activeWorkout] : [])]
    .every((w) => ok(w.startedAt) && ok(w.finishedAt) && w.sets.every((s) => ok(s.completedAt ?? null)));
}

export type SaveResult = { ok: true; revision: number } | { ok: false; conflict: StoredState } | { ok: false; invalid: true } | { ok: false; outdated: true };

/** true si los datos vienen de una app anterior a la versión actual del estado. */
function fromOlderApp(input: unknown): boolean {
  const version = input !== null && typeof input === 'object' ? (input as { version?: unknown }).version : undefined;
  return typeof version === 'number' && Number.isInteger(version) && version >= 1 && version < STATE_VERSION;
}

/**
 * Replaces the user's data with a validated snapshot, but only if baseRevision matches the stored
 * revision (optimistic concurrency). The row lock on users serialises concurrent saves.
 */
export async function saveState(pool: Pool, userId: number, baseRevision: number, input: unknown): Promise<SaveResult> {
  // Una app sin actualizar no puede leer los datos de la versión actual, así que tampoco puede pisarlos: si
  // guardara, se perderían lo que otro dispositivo ya subió y los campos que ella no conoce.
  if (fromOlderApp(input)) return { ok: false, outdated: true };
  const state = validateState(input);
  if (!state || !storableTimestamps(state)) return { ok: false, invalid: true };
  return transaction(pool, async (db) => {
    const [user] = await rows(db, 'SELECT revision FROM users WHERE id = ? FOR UPDATE', [userId]);
    const current = Number(user['revision']);
    if (current !== baseRevision) return { ok: false, conflict: await loadState(db, userId) };

    await closeGymEvents(db,userId);
    await groups(db,userId,true);
    // Children go with ON DELETE CASCADE.
    for (const table of ['routines', 'workouts', 'scheduled_workouts', 'weekly_plan', 'weight_records', 'favorite_exercises', 'training_programs']) {
      await db.query(`DELETE FROM ${table} WHERE user_id = ?`, [userId]);
    }
    const { profile } = state;
    await db.query('UPDATE users SET name = ?, goal = ?, level = ?, weekly_goal = ?, weight = ?, height_cm = ?, setup_stage = ?, focus = ?, place = ?, previous_weeks = ?, revision = ? WHERE id = ?',
      [profile.name, profile.goal, profile.level, profile.weeklyGoal, profile.weight, profile.heightCm, profile.setupStage, profile.focus, profile.place, state.previousWeeks ? JSON.stringify(state.previousWeeks) : null, current + 1, userId]);

    await insertMany(db, 'routines', ['user_id', 'id', 'position', 'name', 'description', 'category', 'duration', 'level', 'custom'],
      state.routines.map((r, i) => [userId, r.id, i, r.name, r.description, r.category, r.duration, r.level, r.custom === undefined ? null : r.custom ? 1 : 0]));
    await insertMany(db, 'routine_exercises', ['user_id', 'routine_id', 'position', 'exercise_id', 'sets', 'reps', 'weight', 'rest_seconds', 'duration_seconds'],
      state.routines.flatMap((r) => r.exercises.map((e, i) => [userId, r.id, i, e.exerciseId, e.sets, e.reps, e.weight, e.restSeconds, e.durationSeconds ?? null])));

    const workouts = [...state.history.map((w) => ({ w, active: 0 })), ...(state.activeWorkout ? [{ w: state.activeWorkout, active: 1 }] : [])];
    await insertMany(db, 'workouts', ['user_id', 'id', 'position', 'is_active', 'routine_id', 'routine_name', 'started_at', 'finished_at', 'notes', 'program_id', 'program_position','is_partial'],
      workouts.map(({ w, active }, i) => [userId, w.id, i, active, w.routineId, w.routineName, toSqlDateTime(w.startedAt), w.finishedAt === null ? null : toSqlDateTime(w.finishedAt), w.notes ?? null, w.programStep?.programId ?? null, w.programStep?.position ?? null, !!w.partial]));
    await insertMany(db, 'workout_sets', ['user_id', 'workout_id', 'position', 'exercise_id', 'exercise_name', 'set_number', 'reps', 'weight', 'completed', 'duration_seconds', 'completed_at', 'note'],
      workouts.flatMap(({ w }) => w.sets.map((s, i) => [userId, w.id, i, s.exerciseId, s.exerciseName, s.setNumber, s.reps, s.weight, s.completed ? 1 : 0,
        s.durationSeconds ?? null, s.completedAt === undefined ? null : toSqlDateTime(s.completedAt), s.note ?? null])));

    await insertMany(db, 'scheduled_workouts', ['user_id', 'id', 'date', 'routine_id'], state.schedule.map((s) => [userId, s.id, s.date, s.routineId]));
    await insertMany(db, 'weight_records', ['user_id', 'id', 'date', 'weight'], state.weights.map((w) => [userId, w.id, w.date, w.weight]));
    await insertMany(db, 'weekly_plan', ['user_id', 'weekday', 'routine_id'],
      state.weeklyPlan.flatMap((routineId, weekday) => routineId === null ? [] : [[userId, weekday, routineId]]));
    await insertMany(db, 'favorite_exercises', ['user_id', 'exercise_id'], state.favoriteExerciseIds.map(id => [userId, id]));
    if (state.program) await insertMany(db,'training_programs',['user_id','definition'],[[userId,JSON.stringify(state.program)]]);
    // The assigned copy and its acceptance are committed together, including offline retries.
    if (state.routines.some(r => r.id.startsWith('asignada-'))) {
      await db.execute(`UPDATE training_assignments a JOIN routines r
        ON r.user_id = a.student_id AND r.id = CONCAT('asignada-', a.id, '-1')
        SET a.accepted_at = UTC_TIMESTAMP(3) WHERE a.student_id = ? AND a.accepted_at IS NULL`, [userId]);
    }
    return { ok: true, revision: current + 1 };
  });
}
