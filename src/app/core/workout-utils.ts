import {warm} from './coach-engine';
import type {
  FitnessLevel, Profile, Routine, RoutineCategory, ScheduledWorkout, TrainingFocus, TrainingPlace, WeeklyPlan,
  WeightRecord, Workout, WorkoutSet, TrainingProgram, PreviousWeek,
} from './models';
import { validateProgram } from './training-program';
import { defaultProfile, EXTRA_SEED_ROUTINES, seedExercises, seedRoutines } from './seed';

export const STORAGE_KEY = 'fitapp-state-v1';

/** Versión actual de FitAppState. La API rechaza guardar una anterior y la app no pisa datos de una posterior. */
export const STATE_VERSION = 11;
export const FREE_WORKOUT_ROUTINE_ID = '@fitapp/free';
export const PROFILE_HEIGHT = { min: 50, max: 275 } as const;
export const BODY_WEIGHT = { min: 1, max: 500 } as const;

/** Largo máximo del comentario de una serie; es también el de la columna `workout_sets.note` de la API. */
export const SET_NOTE_MAX = 200;

/**
 * Forma canónica de un comentario: sin mitades sueltas de un emoji (un texto pegado y recortado puede dejarlas, y
 * la base las guardaría distinto) y sin espacios en los extremos.
 */
export function cleanSetNote(value: string): string {
  return value.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').trim();
}

/** true si los datos dicen ser de una versión de FitAppState posterior a la que conoce esta app. */
export function isNewerVersion(value: unknown): boolean {
  return record(value) && number(value['version'], STATE_VERSION + 1, Number.MAX_SAFE_INTEGER, true);
}

/**
 * v1 had no weeklyPlan, v2 no profile focus/place, v3 no completion time/note, v4 no duration, v5 no favorites.
 * validateState upgrades all of them without reinterpreting historical repetition counts as seconds.
 */
export interface FitAppState {
  version: typeof STATE_VERSION;
  profile: Profile;
  routines: Routine[];
  history: Workout[];
  /** One-off plans for a specific date; they take precedence over weeklyPlan. */
  schedule: ScheduledWorkout[];
  /** Repeating plan: index 0 = lunes … 6 = domingo; null = descanso. */
  weeklyPlan: WeeklyPlan;
  /** Previous weekly templates, each with an exclusive end date. */
  previousWeeks?: PreviousWeek[];
  weights: WeightRecord[];
  activeWorkout: Workout | null;
  /** Identificadores del catálogo, únicos y ordenados para comparar copias durante la sincronización. */
  favoriteExerciseIds: string[];
  program: TrainingProgram | null;
}

const levels: FitnessLevel[] = ['Principiante', 'Intermedio', 'Avanzado'];
const categories: RoutineCategory[] = ['Fuerza', 'Movilidad', 'Resistencia'];
const exerciseIds = new Set(seedExercises.map((exercise) => exercise.id));

/** Calendar helpers deliberately use local dates, never UTC slicing. */
export function localDate(value = new Date()): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

export function parseLocalDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1900 || year > 2200) return null;
  const result = new Date(year, month - 1, day, 12);
  return result.getFullYear() === year && result.getMonth() === month - 1 && result.getDate() === day ? result : null;
}

export function startOfWeek(value = new Date()): Date {
  const result = new Date(value.getFullYear(), value.getMonth(), value.getDate(), 12);
  result.setDate(result.getDate() - (result.getDay() + 6) % 7);
  return result;
}

export function weekDates(value = new Date()): string[] {
  const monday = startOfWeek(value);
  return Array.from({ length: 7 }, (_, offset) => {
    const day = new Date(monday);
    day.setDate(day.getDate() + offset);
    return localDate(day);
  });
}

export function workoutVolume(workout: Pick<Workout, 'sets'>): number {
  return workout.sets.reduce((total, set) => total + (set.completed && !warm(set) && set.exerciseId!=='assisted-pull-up' && set.durationSeconds === undefined ? set.reps * set.weight : 0), 0);
}

export function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60), rest = seconds % 60;
  return minutes ? `${minutes} min${rest ? ` ${rest} s` : ''}` : `${rest} s`;
}

export function workoutTimedSeconds(workout: Pick<Workout, 'sets'>): number {
  return workout.sets.reduce((total, set) => total + (set.completed ? set.durationSeconds ?? 0 : 0), 0);
}

export function workoutDurationMinutes(workout: Pick<Workout, 'startedAt' | 'finishedAt'>): number {
  const end = workout.finishedAt ? Date.parse(workout.finishedAt) : Date.now();
  const difference = end - Date.parse(workout.startedAt);
  return Number.isFinite(difference) ? Math.max(0, Math.round(difference / 60_000)) : 0;
}

/**
 * Suposiciones para estimar cuánto dura una rutina. No son mediciones: por eso la duración se muestra con "≈".
 * Una serie de unas 10 repeticiones controladas lleva alrededor de 45 s; cambiar de ejercicio (ir al equipo,
 * cargar el peso), alrededor de un minuto.
 */
export const WORK_SECONDS_PER_SET = 45;
export const SETUP_SECONDS_PER_EXERCISE = 60;

/**
 * Duración estimada de una rutina, en minutos redondeados a 5: por cada serie, el trabajo más su descanso; por
 * cada ejercicio, el armado. Entre 5 y 600, el rango que acepta `validateRoutine`. Ignora valores a medio escribir.
 */
export function estimateRoutineMinutes(routine: Pick<Routine, 'exercises'>): number {
  const seconds = routine.exercises.reduce((total, entry) => {
    if (!number(entry.sets, 1, 30) || !number(entry.restSeconds, 0, 3600)) return total;
    if (entry.durationSeconds !== undefined && !number(entry.durationSeconds, 1, 36000, true)) return total;
    return total + SETUP_SECONDS_PER_EXERCISE + entry.sets * ((entry.durationSeconds ?? WORK_SECONDS_PER_SET) + entry.restSeconds);
  }, 0);
  return Math.min(600, Math.max(5, Math.round(seconds / 300) * 5));
}

export function emptyWeeklyPlan(): WeeklyPlan {
  return [null, null, null, null, null, null, null];
}

/** 0 = lunes … 6 = domingo, for a local YYYY-MM-DD date. */
export function weekdayIndex(date: string): number {
  const parsed = parseLocalDate(date);
  return parsed ? (parsed.getDay() + 6) % 7 : 0;
}

/** What is planned for a date: a one-off plan wins over the weekly plan. */
export function plannedRoutineId(state: Pick<FitAppState, 'schedule' | 'weeklyPlan' | 'previousWeeks'>, date: string): string | null {
  const oneOff = state.schedule.find((entry) => entry.date === date);
  const plan = state.previousWeeks?.find(entry => date < entry.until)?.plan ?? state.weeklyPlan;
  return oneOff ? oneOff.routineId : plan[weekdayIndex(date)] ?? null;
}

export function createInitialState(): FitAppState {
  return {
    version: STATE_VERSION,
    profile: { ...defaultProfile },
    routines: seedRoutines.map((routine) => ({ ...routine, exercises: routine.exercises.map((exercise) => ({ ...exercise })) })),
    history: [],
    schedule: [],
    weeklyPlan: emptyWeeklyPlan(),
    weights: [],
    activeWorkout: null,
    favoriteExerciseIds: [], program: null,
  };
}

/**
 * true cuando en el estado no hay nada cargado por el alumno: es el de fábrica. Sirve al ingresar a una cuenta, para
 * tomar sus datos sin preguntar cuando el dispositivo está vacío.
 *
 * De las rutinas solo mira que sean plantillas (no creadas por el alumno) y que su id sea el de una plantilla. No
 * compara su contenido con el de hoy: las plantillas cambian entre versiones (la duración pasó a calcularse en
 * B-07) y un dispositivo con las de una versión anterior sigue sin tener nada del alumno. El alumno no puede editar
 * una plantilla: al personalizarla se guarda una rutina nueva, marcada como propia. Haber borrado plantillas, sin
 * nada más, tampoco cuenta como datos.
 */
export function isFactoryState(state: FitAppState): boolean {
  const templates = new Set(seedRoutines.map((routine) => routine.id));
  return !state.previousWeeks?.length && state.history.length === 0 && state.schedule.length === 0 && state.weights.length === 0
    && state.activeWorkout === null && state.program === null && state.favoriteExerciseIds.length === 0 && state.weeklyPlan.every((slot) => slot === null)
    && (Object.keys(defaultProfile) as (keyof Profile)[]).every((key) => key === 'setupStage' || state.profile[key] === defaultProfile[key])
    && state.routines.every((routine) => !routine.custom && templates.has(routine.id));
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, max: number, allowEmpty = false): value is string {
  return typeof value === 'string' && value.length <= max && (allowEmpty || value.trim().length > 0);
}

function number(value: unknown, min: number, max: number, integer = false): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value));
}

function timestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return false;
  // 1970–9999: what the API's DATETIME column stores; anything else is not a real session.
  const time = Date.parse(value);
  return Number.isFinite(time) && time >= 0 && time < Date.UTC(10000, 0, 1);
}

function uniqueIds(values: { id: string }[]): boolean {
  return new Set(values.map((value) => value.id)).size === values.length;
}

export function validSetValues(reps: unknown, weight: unknown): boolean {
  return number(reps, 1, 999, true) && number(weight, 0, 2000);
}

/** Tiempo y repeticiones son excluyentes; no se inventan repeticiones para el cardio. */
export function validExerciseValues(value: { exerciseId: unknown; reps: unknown; weight: unknown; durationSeconds?: unknown }): boolean {
  if (value.durationSeconds !== undefined) return number(value.durationSeconds, 1, 36000, true) && value.reps === 0 && value.weight === 0;
  return !seedExercises.some(exercise => exercise.id === value.exerciseId && exercise.tracking === 'duration') && validSetValues(value.reps, value.weight);
}

export const focuses: TrainingFocus[] = ['fuerza', 'musculo', 'grasa', 'salud'];
export const places: TrainingPlace[] = ['gimnasio', 'casa-pesas', 'casa-sin-equipo'];

/** focus and place arrived in v3: when missing (older data) they take the defaults; when present they must be valid. */
export function validateProfile(value: unknown): Profile | null {
  if (!record(value) || !text(value['name'], 80) || !text(value['goal'], 200)
    || !levels.includes(value['level'] as FitnessLevel) || !number(value['weeklyGoal'], 1, 7, true)
    || !(value['weight'] === null || number(value['weight'], BODY_WEIGHT.min, BODY_WEIGHT.max))
    || (value['heightCm'] != null && !number(value['heightCm'], PROFILE_HEIGHT.min, PROFILE_HEIGHT.max))
    || (value['setupStage'] != null && value['setupStage'] !== 'week' && value['setupStage'] !== 'done')
    || (value['focus'] !== undefined && !focuses.includes(value['focus'] as TrainingFocus))
    || (value['place'] !== undefined && !places.includes(value['place'] as TrainingPlace))) return null;
  return {
    name: value['name'].trim(), goal: value['goal'].trim(), level: value['level'] as FitnessLevel,
    weeklyGoal: value['weeklyGoal'], weight: value['weight'] as number | null,
    heightCm: (value['heightCm'] as number | undefined) ?? null,
    setupStage: (value['setupStage'] as Profile['setupStage'] | undefined) ?? null,
    focus: (value['focus'] as TrainingFocus | undefined) ?? defaultProfile.focus,
    place: (value['place'] as TrainingPlace | undefined) ?? defaultProfile.place,
  };
}

export function validateRoutine(value: unknown): Routine | null {
  if (!record(value) || !text(value['id'], 100) || !text(value['name'], 100)
    || !text(value['description'], 2000, true) || !categories.includes(value['category'] as RoutineCategory)
    || !levels.includes(value['level'] as FitnessLevel) || !number(value['duration'], 1, 600, true)
    || !Array.isArray(value['exercises']) || value['exercises'].length < 1 || value['exercises'].length > 50
    || (value['custom'] !== undefined && typeof value['custom'] !== 'boolean')) return null;
  const exercises: Routine['exercises'] = [];
  for (const candidate of value['exercises']) {
    if (!record(candidate) || !text(candidate['exerciseId'], 100) || !exerciseIds.has(candidate['exerciseId'])
      || !number(candidate['sets'], 1, 30, true) || !validExerciseValues({ exerciseId: candidate['exerciseId'], reps: candidate['reps'], weight: candidate['weight'], durationSeconds: candidate['durationSeconds'] })
      || !number(candidate['restSeconds'], 0, 3600, true)) return null;
    exercises.push({
      exerciseId: candidate['exerciseId'], sets: candidate['sets'], reps: candidate['reps'] as number,
      weight: candidate['weight'] as number, restSeconds: candidate['restSeconds'],
      ...(candidate['durationSeconds'] === undefined ? {} : { durationSeconds: candidate['durationSeconds'] as number }),
    });
  }
  if (exercises.reduce((sum, exercise) => sum + exercise.sets, 0) > 500
    || new Set(exercises.map(e => e.exerciseId)).size !== exercises.length) return null;
  return {
    id: value['id'], name: value['name'].trim(), description: value['description'].trim(),
    category: value['category'] as RoutineCategory, duration: value['duration'],
    level: value['level'] as FitnessLevel, exercises,
    ...(value['custom'] === undefined ? {} : { custom: value['custom'] as boolean }),
  };
}

export function validateWorkout(value: unknown, active: boolean): Workout | null {
  if (!record(value) || !text(value['id'], 100) || !text(value['routineId'], 100)
    || !text(value['routineName'], 100) || !timestamp(value['startedAt'])
    || (active ? value['finishedAt'] !== null : !timestamp(value['finishedAt']))
    || (value['partial'] !== undefined && (active || value['partial'] !== true))
    || !Array.isArray(value['sets']) || value['sets'].length > 500
    || (value['notes'] !== undefined && !text(value['notes'], 4000, true))) return null;
  if (!active && Date.parse(value['finishedAt'] as string) < Date.parse(value['startedAt'])) return null;
  const step = value['programStep'];
  if (!value['sets'].length && (!active || value['routineId'] !== FREE_WORKOUT_ROUTINE_ID || step !== undefined)) return null;
  if (step !== undefined && (!record(step) || !text(step['programId'],100) || !number(step['position'],0,99,true))) return null;
  const sets: WorkoutSet[] = [];
  for (const candidate of value['sets']) {
    if (!record(candidate) || !text(candidate['exerciseId'], 100) || !exerciseIds.has(candidate['exerciseId']) || !text(candidate['exerciseName'], 100)
      || !number(candidate['setNumber'], 1, 30, true) || !validExerciseValues({ exerciseId: candidate['exerciseId'], reps: candidate['reps'], weight: candidate['weight'], durationSeconds: candidate['durationSeconds'] })
      || typeof candidate['completed'] !== 'boolean' || (!active && !candidate['completed'])
      || (candidate['completedAt'] !== undefined && !timestamp(candidate['completedAt']))
      || (candidate['note'] !== undefined && !text(candidate['note'], SET_NOTE_MAX, true))) return null;
    const note = candidate['note'] === undefined ? '' : cleanSetNote(candidate['note']);
    sets.push({
      exerciseId: candidate['exerciseId'], exerciseName: candidate['exerciseName'],
      setNumber: candidate['setNumber'], reps: candidate['reps'] as number,
      weight: candidate['weight'] as number, completed: candidate['completed'],
      ...(candidate['durationSeconds'] === undefined ? {} : { durationSeconds: candidate['durationSeconds'] as number }),
      // La hora solo vale en una serie completada: en una pendiente se descarta, no invalida el resto. Forma
      // canónica (UTC con milisegundos), igual que la que devuelve la API.
      ...(candidate['completed'] && candidate['completedAt'] !== undefined ? { completedAt: new Date(candidate['completedAt']).toISOString() } : {}),
      // Un comentario en blanco es lo mismo que no tenerlo.
      ...(note ? { note } : {}),
    });
  }
  return {
    id: value['id'], routineId: value['routineId'], routineName: value['routineName'],
    // Canonical ISO form (UTC, milliseconds): the same value the API returns, so copies compare equal.
    startedAt: new Date(value['startedAt']).toISOString(),
    finishedAt: value['finishedAt'] === null ? null : new Date(value['finishedAt'] as string).toISOString(), sets,
    ...(value['partial'] === true ? {partial:true as const} : {}),
    ...(value['notes'] === undefined ? {} : { notes: value['notes'] as string }),
    ...(step === undefined ? {} : {programStep:{programId:(step as Record<string,unknown>)['programId'] as string,position:(step as Record<string,unknown>)['position'] as number}}),
  };
}

/** Strictly reconstruct known fields: imported objects are never assigned to app state. */
export function validateState(value: unknown): FitAppState | null {
  if (!record(value) || !number(value['version'], 1, STATE_VERSION, true) || !Array.isArray(value['routines'])
    || !Array.isArray(value['history']) || !Array.isArray(value['schedule']) || !Array.isArray(value['weights'])
    || value['routines'].length < 1 || value['routines'].length > 200 || value['history'].length > 10_000
    || value['schedule'].length > 5000 || value['weights'].length > 10_000) return null;
  const profile = validateProfile(value['profile']);
  if (!profile) return null;
  const routines: Routine[] = [];
  for (const candidate of value['routines']) {
    const routine = validateRoutine(candidate);
    if (!routine) return null;
    routines.push(routine);
  }
  if (Number(value['version']) < 11) {
    const knownIds = new Set(routines.map(routine => routine.id));
    for (const template of EXTRA_SEED_ROUTINES) {
      if (routines.length >= 200) break;
      if (!knownIds.has(template.id)) {
        routines.push({...template, exercises: template.exercises.map(exercise => ({...exercise}))});
      }
    }
  }
  const history: Workout[] = [];
  for (const candidate of value['history']) {
    const workout = validateWorkout(candidate, false);
    if (!workout) return null;
    history.push(workout);
  }
  const schedule: ScheduledWorkout[] = [];
  for (const candidate of value['schedule']) {
    if (!record(candidate) || !text(candidate['id'], 100) || !text(candidate['date'], 10)
      || !parseLocalDate(candidate['date']) || !(candidate['routineId'] === null || text(candidate['routineId'], 100))) return null;
    schedule.push({ id: candidate['id'], date: candidate['date'], routineId: candidate['routineId'] as string | null });
  }
  const weights: WeightRecord[] = [];
  for (const candidate of value['weights']) {
    if (!record(candidate) || !text(candidate['id'], 100) || !text(candidate['date'], 10)
      || !parseLocalDate(candidate['date']) || !number(candidate['weight'], BODY_WEIGHT.min, BODY_WEIGHT.max)) return null;
    weights.push({ id: candidate['id'], date: candidate['date'], weight: candidate['weight'] });
  }
  // v1 had no weekly plan; from v2 on it has exactly seven slots.
  let weeklyPlan = emptyWeeklyPlan();
  if (value['version'] !== 1) {
    const plan = value['weeklyPlan'];
    if (!Array.isArray(plan) || plan.length !== 7 || !plan.every((slot) => slot === null || text(slot, 100))) return null;
    weeklyPlan = plan.map((slot) => slot as string | null);
  }
  const activeWorkout = value['activeWorkout'] === null ? null : validateWorkout(value['activeWorkout'], true);
  if (value['activeWorkout'] !== null && !activeWorkout) return null;
  if (![routines, history, schedule, weights].every(uniqueIds)
    || new Set(schedule.map((entry) => entry.date)).size !== schedule.length
    || new Set(weights.map((entry) => entry.date)).size !== weights.length
    || (activeWorkout && history.some((workout) => workout.id === activeWorkout.id))) return null;
  // Calendar and weights are kept in date order everywhere (store and API).
  schedule.sort((a, b) => a.date.localeCompare(b.date));
  weights.sort((a, b) => a.date.localeCompare(b.date));
  const favorites = value['favoriteExerciseIds'] === undefined && Number(value['version']) < 6 ? [] : value['favoriteExerciseIds'];
  if (!Array.isArray(favorites) || favorites.length > exerciseIds.size
    || !favorites.every(id => typeof id === 'string' && exerciseIds.has(id)) || new Set(favorites).size !== favorites.length) return null;
  const program = Number(value['version']) < 7 ? null : value['program'] === null ? null : validateProgram(value['program'],routines);
  if (Number(value['version']) >= 7 && value['program'] !== null && !program) return null;
  if (activeWorkout?.programStep && (!program || activeWorkout.programStep.programId !== program.id
    || activeWorkout.programStep.position !== program.position || activeWorkout.routineId !== program.routineIds[program.position])) return null;
  const previousWeeks: PreviousWeek[] = [];
  if (value['previousWeeks'] !== undefined) {
    if (!Array.isArray(value['previousWeeks']) || value['previousWeeks'].length > 10000) return null;
    for (const entry of value['previousWeeks']) {
      if (!record(entry) || !text(entry['until'], 10) || !parseLocalDate(entry['until']) || entry['until'] <= (previousWeeks.at(-1)?.until ?? '')
        || !Array.isArray(entry['plan']) || entry['plan'].length !== 7 || !entry['plan'].every(slot => slot === null || text(slot,100))) return null;
      previousWeeks.push({until:entry['until'],plan:[...entry['plan']]});
    }
  }
  return { version: STATE_VERSION, profile, routines, history, schedule, weeklyPlan, weights, activeWorkout, favoriteExerciseIds: [...favorites].sort(), program,
    ...(previousWeeks.length ? { previousWeeks } : {}) };
}

export function serializeState(value: FitAppState): string {
  return JSON.stringify(value, null, 2);
}

export function deserializeState(value: string): FitAppState | null {
  if (value.length > 20_000_000) return null;
  try { return validateState(JSON.parse(value)); } catch { return null; }
}

/** Deleting a template leaves completed sessions and past plans intact. */
export function removeRoutine(state: FitAppState, id: string, today = localDate()): FitAppState {
  return {
    ...state,
    routines: state.routines.filter((routine) => routine.id !== id),
    schedule: state.schedule.filter((entry) => entry.routineId !== id || entry.date < today),
    weeklyPlan: state.weeklyPlan.map((slot) => slot === id ? null : slot),
  };
}

/**
 * Completed sets of an exercise in the most recent session that included it (history is newest
 * first). Used to show "Anterior" and to start a new session from real loads instead of zeros.
 */
export function lastSetsFor(history: Workout[], exerciseId: string): WorkoutSet[] {
  for (const workout of history) {
    const sets = workout.sets.filter((set) => set.exerciseId === exerciseId && set.completed && !warm(set));
    if (sets.length) return sets;
  }
  return [];
}

/** Trainer prescriptions take precedence. Personal routines reuse the previous actual loads. */
export function buildWorkout(routine: Routine, id: string, startedAt = new Date().toISOString(), history: Workout[] = []): Workout {
  return {
    id, routineId: routine.id, routineName: routine.name, startedAt, finishedAt: null,
    sets: routine.exercises.flatMap((entry) => {
      const previous = routine.id.startsWith('asignada-') ? [] : lastSetsFor(history, entry.exerciseId).filter(set => (set.durationSeconds === undefined) === (entry.durationSeconds === undefined));
      return Array.from({ length: entry.sets }, (_, index) => {
        const last = previous[index] ?? previous.at(-1);
        return {
          exerciseId: entry.exerciseId,
          exerciseName: seedExercises.find((exercise) => exercise.id === entry.exerciseId)?.name ?? entry.exerciseId,
          setNumber: index + 1, reps: last?.reps ?? entry.reps, weight: last?.weight ?? entry.weight, completed: false,
          ...(entry.durationSeconds === undefined ? {} : { durationSeconds: last?.durationSeconds ?? entry.durationSeconds }),
        };
      });
    }),
  };
}

/**
 * Cambia un ejercicio por otro en una sesión en curso. Solo cambian las series que faltan: las completadas quedan
 * con el ejercicio original, renumeradas. El reemplazo arranca con lo que se levantó la última vez con ese ejercicio
 * o, si es la primera vez, sin carga y con las repeticiones que tenía la serie: la carga de un ejercicio no vale para
 * otro. Devuelve null si el cambio no se puede hacer: el reemplazo no existe, es el mismo ejercicio, ya está en la
 * sesión, o no quedan series pendientes del original.
 */
export function substituteExercise(workout: Workout, fromId: string, toId: string, history: Workout[] = []): Workout | null {
  const to = seedExercises.find((exercise) => exercise.id === toId);
  if (!to || fromId === toId || workout.sets.some((set) => set.exerciseId === toId)
    || !workout.sets.some((set) => set.exerciseId === fromId && !set.completed)) return null;
  const previous = lastSetsFor(history, toId);
  let kept = 0;
  let replaced = 0;
  const sets = workout.sets.map((set): WorkoutSet => {
    if (set.exerciseId !== fromId) return set;
    if (set.completed) return { ...set, setNumber: ++kept };
    const timed = to.tracking === 'duration' || set.durationSeconds !== undefined;
    const compatible = previous.filter(item => (item.durationSeconds !== undefined) === timed);
    const last = compatible[replaced] ?? compatible.at(-1);
    return { exerciseId: to.id, exerciseName: to.name, setNumber: ++replaced, reps: timed ? 0 : last?.reps ?? set.reps, weight: timed ? 0 : last?.weight ?? 0, completed: false,
      ...(timed ? { durationSeconds: last?.durationSeconds ?? set.durationSeconds ?? 1200 } : {}) };
  });
  return { ...workout, sets };
}

/**
 * Qué ejercicio de la rutina ocupa cada reemplazo hecho en la sesión en curso (reemplazo → ejercicio de la rutina).
 * No forma parte de FitAppState: es una ayuda de pantalla, como el reloj del descanso, para que el reemplazo herede
 * el descanso y el objetivo de repeticiones del ejercicio que reemplazó. Si se pierde (otro dispositivo, datos del
 * navegador borrados), el reemplazo usa el descanso por defecto y nada más.
 */
export interface SessionSwaps {
  workoutId: string;
  swaps: Record<string, string>;
}

/** Lee lo guardado por la pantalla de sesión. Cualquier cosa que no sea exactamente lo esperado se descarta. */
export function parseSessionSwaps(raw: string | null): SessionSwaps | null {
  if (!raw || raw.length > 20_000) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!record(value) || !text(value['workoutId'], 100) || !record(value['swaps'])) return null;
    const swaps: Record<string, string> = {};
    for (const [toId, fromId] of Object.entries(value['swaps'])) {
      if (!exerciseIds.has(toId) || typeof fromId !== 'string' || !exerciseIds.has(fromId)) return null;
      swaps[toId] = fromId;
    }
    return { workoutId: value['workoutId'], swaps };
  } catch { return null; }
}

/** Anota un reemplazo. Si lo reemplazado ya era un reemplazo, apunta al ejercicio original de la rutina. */
export function recordSwap(current: SessionSwaps | null, workoutId: string, fromId: string, toId: string): SessionSwaps {
  const swaps = current?.workoutId === workoutId ? { ...current.swaps } : {};
  swaps[toId] = Object.hasOwn(swaps, fromId) ? swaps[fromId] : fromId;
  return { workoutId, swaps };
}

/** Ejercicio de la rutina al que corresponde un ejercicio de la sesión: él mismo, o el que reemplazó. */
export function swapOrigin(current: SessionSwaps | null, workoutId: string, exerciseId: string): string {
  return current?.workoutId === workoutId && Object.hasOwn(current.swaps, exerciseId) ? current.swaps[exerciseId] : exerciseId;
}

/**
 * Segundos entre que se completó cada serie y la que se completó antes, en el orden en que se hicieron. Incluye el
 * descanso y lo que llevó hacer la serie. null en la primera y en las series sin hora (anteriores a la versión 4).
 * El resultado va en el mismo orden que `workout.sets`.
 */
export function setPauses(workout: Pick<Workout, 'sets'>): (number | null)[] {
  const timed = workout.sets
    .map((set, index) => ({ index, time: set.completedAt ? Date.parse(set.completedAt) : Number.NaN }))
    .filter((entry) => Number.isFinite(entry.time))
    .sort((a, b) => a.time - b.time || a.index - b.index);
  const pauses: (number | null)[] = workout.sets.map(() => null);
  for (let position = 1; position < timed.length; position++) {
    pauses[timed[position].index] = Math.round((timed[position].time - timed[position - 1].time) / 1000);
  }
  return pauses;
}

export interface PersonalRecord {
  exerciseId: string;
  exerciseName: string;
  weight: number;
  reps: number;
  previous: number;
}

/**
 * Heaviest completed set per exercise that beats every earlier session. Only exercises with a
 * real previous load count: a first time is not presented as a record.
 */
export function personalRecords(workout: Workout, earlier: Workout[]): PersonalRecord[] {
  const records: PersonalRecord[] = [];
  for (const exerciseId of new Set(workout.sets.map((set) => set.exerciseId))) {
    if(exerciseId==='assisted-pull-up')continue;
    const best = workout.sets.filter((set) => set.exerciseId === exerciseId && set.completed && !warm(set) && set.durationSeconds === undefined && set.weight > 0)
      .reduce<WorkoutSet | null>((top, set) => !top || set.weight > top.weight || (set.weight === top.weight && set.reps > top.reps) ? set : top, null);
    if (!best) continue;
    const previous = earlier.flatMap((w) => w.sets).filter((set) => set.exerciseId === exerciseId && set.completed && !warm(set) && !set.durationSeconds)
      .reduce((top, set) => Math.max(top, set.weight), 0);
    if (previous > 0 && best.weight > previous) {
      records.push({ exerciseId, exerciseName: best.exerciseName, weight: best.weight, reps: best.reps, previous });
    }
  }
  return records;
}

/** Plain-text summary to share (WhatsApp, etc.). Only real numbers from the session. */
export function workoutSummaryText(workout: Workout, records: PersonalRecord[], appName = 'FitApp'): string {
  const format = (value: number) => new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 }).format(value);
  const volume = workoutVolume(workout);
  const lines = [
    `Terminé "${workout.routineName}" en ${appName}`,
    `${workoutDurationMinutes(workout)} min · ${workout.sets.length} ${workout.sets.length === 1 ? 'serie' : 'series'}${volume > 0 ? ` · ${format(volume)} kg levantados` : ''}`,
    ...(workoutTimedSeconds(workout) ? [`Tiempo registrado en ejercicios: ${formatDuration(workoutTimedSeconds(workout))}`] : []),
    ...records.map((record) => `Récord en ${record.exerciseName}: ${format(record.weight)} kg × ${record.reps} (antes ${format(record.previous)} kg)`),
  ];
  return lines.join('\n');
}

export function completeWorkout(workout: Workout, finishedAt = new Date().toISOString()): Workout | null {
  const sets = workout.sets.filter((set) => set.completed).map((set) => ({ ...set }));
  // A system clock adjustment must not create a session that cannot be restored.
  const safeEnd = Date.parse(finishedAt) < Date.parse(workout.startedAt) ? workout.startedAt : finishedAt;
  return sets.length ? { ...workout, finishedAt: safeEnd, sets, ...(sets.length < workout.sets.length ? {partial:true as const} : {}) } : null;
}

/** Weekdays (0 = lunes) to train for a number of days, spread so rest days fall in between. */
const trainingDays: Record<number, number[]> = {
  1: [0], 2: [0, 3], 3: [0, 2, 4], 4: [0, 1, 3, 4], 5: [0, 1, 2, 3, 4], 6: [0, 1, 2, 3, 4, 5], 7: [0, 1, 2, 3, 4, 5, 6],
};

export function weeklyTrainingDays(days: number): readonly number[] {
  return trainingDays[Math.min(7, Math.max(1, days))];
}

/**
 * A starting weekly plan from the profile's days and place, using the starter templates. It is a
 * suggestion the user can edit; it never claims to be a personalised prescription.
 */
export function suggestWeeklyPlan(profile: Pick<Profile, 'weeklyGoal' | 'place'>, routines: Pick<Routine, 'id'>[]): WeeklyPlan {
  const has = (id: string) => routines.some((routine) => routine.id === id);
  const days = weeklyTrainingDays(profile.weeklyGoal);
  let rotation: string[];
  if (profile.place === 'casa-sin-equipo') rotation = ['at-home'];
  else if (profile.place === 'casa-pesas') rotation = ['full-body', 'at-home'];
  else if (days.length <= 2) rotation = ['full-body'];
  else if (days.length === 3) rotation = ['upper-body', 'lower-body', 'full-body'];
  else rotation = ['upper-body', 'lower-body'];
  rotation = rotation.filter(has);
  if (!rotation.length) rotation = routines.slice(0, 1).map((routine) => routine.id);
  const plan = emptyWeeklyPlan();
  days.forEach((weekday, index) => { plan[weekday] = rotation[index % rotation.length] ?? null; });
  return plan;
}

export interface ProgressionSuggestion {
  kind: 'subir' | 'mantener' | 'mas-reps';
  /** Suggested load in kg for 'subir'/'mantener'; reps target for 'mas-reps'. */
  value: number;
  reason: string;
}

/**
 * Double progression from the last session of an exercise: every set at or above the target reps
 * → add load (or a rep for bodyweight); otherwise keep the load. No history → no suggestion.
 */
export function suggestProgression(lastSets: WorkoutSet[], targetReps: number, equipment: string): ProgressionSuggestion | null {
  if (!lastSets.length || lastSets.some(set => set.durationSeconds !== undefined) || !Number.isInteger(targetReps) || targetReps < 1) return null;
  const allReached = lastSets.every((set) => set.reps >= targetReps);
  const load = Math.max(...lastSets.map((set) => set.weight));
  if (load <= 0) {
    if (!allReached) return null;
    return { kind: 'mas-reps', value: targetReps + 1, reason: `Completaste ${targetReps} repeticiones en todas las series: probá una más.` };
  }
  if (!allReached) return { kind: 'mantener', value: load, reason: `La última vez no llegaste a ${targetReps} repeticiones en todas las series: repetí la carga.` };
  const step = /mancuerna/i.test(equipment) ? 2 : 2.5;
  return { kind: 'subir', value: load + step, reason: `Completaste todas las series con ${new Intl.NumberFormat('es-AR').format(load)} kg: probá subir ${new Intl.NumberFormat('es-AR').format(step)} kg.` };
}