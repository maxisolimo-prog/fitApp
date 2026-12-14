import { computed, Injectable, signal } from '@angular/core';
import type { Profile, Routine, ScheduledWorkout, WeeklyPlan, WeightRecord, Workout, WorkoutSet, TrainingProgram, PreviousWeek } from './models';
import { advanceProgram, canPreserveProgramProgress, validateProgram } from './training-program';
import { seedExercises } from './seed';
import { assignmentWeek, type TrainingAssignment } from './training-team';
import {
  BODY_WEIGHT, buildWorkout, cleanSetNote, completeWorkout, createInitialState, deserializeState, FitAppState, FREE_WORKOUT_ROUTINE_ID, isFactoryState, isNewerVersion,
  lastSetsFor, localDate, parseLocalDate, removeRoutine, serializeState, SET_NOTE_MAX, STATE_VERSION, STORAGE_KEY, substituteExercise,
  validateProfile, validateRoutine, validateState, validateWorkout, validSetValues, weekDates,
} from './workout-utils';

/** Written by an earlier build in its own key; now part of STORAGE_KEY. */
const LEGACY_SYNC_KEY = 'fitapp-sync-v1';

export interface SyncMeta {
  email: string;
  /** Server revision the local data is based on; null until the first pull after signing in. */
  revision: number | null;
  /** Local changes not yet accepted by the server. */
  dirty: boolean;
  /** false after the session expired: revision and dirty are kept so signing in again does not conflict. */
  signedIn: boolean;
  /** Last successful exchange with the account, in UTC. Older devices may omit it. */
  lastSyncedAt?: string;
}

export interface WorkoutSubstitution {
  before: Workout;
  after: Workout;
  fromId: string;
  toId: string;
}

function parseSyncMeta(value: unknown): SyncMeta | null {
  if (value === null || typeof value !== 'object') return null;
  const meta = value as Record<string, unknown>;
  const revision = meta['revision'];
  if (typeof meta['email'] !== 'string' || meta['email'].length > 254 || typeof meta['dirty'] !== 'boolean'
    || typeof meta['signedIn'] !== 'boolean'
    || !(revision === null || (typeof revision === 'number' && Number.isInteger(revision) && revision >= 0))) return null;
  const lastSyncedAt = meta['lastSyncedAt'];
  return {
    email: meta['email'], revision, dirty: meta['dirty'], signedIn: meta['signedIn'],
    ...(typeof lastSyncedAt === 'string' && Number.isFinite(Date.parse(lastSyncedAt)) ? { lastSyncedAt } : {}),
  };
}

const NEWER_VERSION = 'Estos datos se guardaron con una versión más nueva de la app. Actualizá la app para seguir: hasta entonces no se guarda ningún cambio, así no se pisa nada.';

/** true si lo guardado es de una versión posterior a la de esta app: no es basura, es algo que esta app no sabe leer. */
function storedByNewerVersion(raw: string): boolean {
  try { return isNewerVersion(JSON.parse(raw)); } catch { return false; }
}

/**
 * Una serie con las claves siempre en el mismo orden (el de `validateWorkout` y la API). Dos copias con los mismos
 * datos tienen que dar el mismo texto: la sincronización las compara así.
 */
function orderedSet(set: WorkoutSet, completed: boolean, completedAt: string | undefined, note: string | undefined): WorkoutSet {
  return {
    exerciseId: set.exerciseId, exerciseName: set.exerciseName, setNumber: set.setNumber, reps: set.reps, weight: set.weight,
    completed, ...(set.durationSeconds === undefined ? {} : { durationSeconds: set.durationSeconds }),
    ...(completedAt ? { completedAt } : {}), ...(note ? { note } : {}),
  };
}

/** The stored entry is FitAppState plus an optional `sync` field that validateState ignores. */
function parseStored(raw: string): { state: FitAppState; sync: SyncMeta | null } | null {
  if (raw.length > 20_000_000) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const state = validateState(parsed);
    if (!state) return null;
    return { state, sync: parseSyncMeta((parsed as Record<string, unknown>)['sync']) };
  } catch { return null; }
}

@Injectable({ providedIn: 'root' })
export class WorkoutStore {
  readonly profile = signal<Profile>(createInitialState().profile);
  readonly routines = signal<Routine[]>(createInitialState().routines);
  readonly exercises = signal(seedExercises);
  readonly history = signal<Workout[]>([]);
  readonly schedule = signal<ScheduledWorkout[]>([]);
  readonly weeklyPlan = signal<WeeklyPlan>(createInitialState().weeklyPlan);
  readonly previousWeeks = signal<PreviousWeek[]>([]);
  readonly weights = signal<WeightRecord[]>([]);
  readonly activeWorkout = signal<Workout | null>(null);
  readonly favoriteExerciseIds = signal<string[]>([]);
  readonly program = signal<TrainingProgram | null>(null);
  readonly nextProgramRoutine = computed(() => {
    const p = this.program();
    return p && !p.paused ? this.routines().find(r => r.id === p.routineIds[p.position]) ?? null : null;
  });
  readonly favoriteIds = computed(() => new Set(this.favoriteExerciseIds()));
  readonly storageError = signal<string | null>(null);
  readonly actionError = signal<string | null>(null);
  readonly completedThisWeek = computed(() => {
    const dates = new Set(weekDates());
    return this.history().filter((workout) => workout.finishedAt && dates.has(localDate(new Date(workout.finishedAt)))).length;
  });

  /** Account sync bookkeeping; null when this device does not follow an account (or its data could not be read). */
  private readonly syncState = signal<SyncMeta | null>(null);
  private get sync(): SyncMeta | null { return this.syncState(); }
  private set sync(value: SyncMeta | null) { this.syncState.set(value); }
  /** Lo guardado es de una versión más nueva: esta app no escribe nada encima hasta que se actualice. */
  private frozen = false;

  constructor() {
    try {
      const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
      if (saved !== null) {
        const restored = parseStored(saved);
        if (restored) { this.applyState(restored.state); this.sync = restored.sync; }
        else if (storedByNewerVersion(saved)) { this.frozen = true; this.storageError.set(NEWER_VERSION); }
        // Without valid data the sync metadata is not trusted either: the account copy must not be overwritten.
        else this.storageError.set('No pudimos recuperar los datos guardados: el archivo local no es válido. Podés importar una copia de seguridad o ingresar a tu cuenta.');
      }
      if (typeof localStorage !== 'undefined') localStorage.removeItem(LEGACY_SYNC_KEY);
    } catch {
      this.storageError.set('El navegador no permite leer tus datos guardados. Los cambios de esta sesión podrían perderse al cerrar.');
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', (event) => { if (event.key === STORAGE_KEY) this.reloadFrom(event.newValue); });
    }
  }

  isFavorite(id: string): boolean { return this.favoriteIds().has(id); }

  toggleFavorite(id: string): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    if (!this.exercises().some(exercise => exercise.id === id)) return this.fail('No encontramos ese ejercicio.');
    this.favoriteExerciseIds.update(ids => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id].sort());
    this.persist();
    return true;
  }

  hasTrainingData(): boolean { return !isFactoryState(this.state()); }

  updateProfile(patch: Partial<Profile>, initialWeight: number | null = null): boolean {
    if (this.frozen && (initialWeight !== null || patch.setupStage === 'week' || patch.setupStage === 'done')) return this.fail(NEWER_VERSION);
    const current = this.profile();
    const recordInitialWeight = initialWeight !== null && !this.weights().length;
    const validated = validateProfile({
      ...current, ...patch, weight: recordInitialWeight ? initialWeight : (patch.weight === undefined ? current.weight : patch.weight),
    });
    if (!validated) return this.fail('Revisá los datos del perfil.');
    if (recordInitialWeight) this.weights.set([{ id: this.id('weight'), date: localDate(), weight: initialWeight }]);
    this.profile.set(validated);
    this.persist();
    return true;
  }

  saveRoutine(routine: Routine): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    const validated = validateRoutine(routine);
    if (!validated) return this.fail('Revisá el nombre y los ejercicios de la rutina. Las series y repeticiones deben ser válidas.');
    const exists = this.routines().some((entry) => entry.id === validated.id);
    if (!exists && this.routines().length >= 200) return this.fail('Alcanzaste el límite de 200 rutinas.');
    const previous = this.routines();
    const meta = this.sync;
    this.routines.set(exists ? previous.map(entry => entry.id === validated.id ? validated : entry) : [...previous, validated]);
    this.persist(true, true);
    if (this.storageError()) {
      this.routines.set(previous);
      this.sync = meta;
      return this.fail('No se pudo guardar. Conservamos el borrador. Revisá el espacio disponible y volvé a intentar.');
    }
    return true;
  }

  deleteRoutine(id: string): boolean {
    if (this.program()?.routineIds.includes(id)) return this.fail('Esa rutina forma parte de tu programa. Quitala del programa antes de eliminarla.');
    if (this.routines().length <= 1) return this.fail('Conservá al menos una rutina para entrenar.');
    if (!this.routines().some((routine) => routine.id === id)) return this.fail('No encontramos esa rutina.');
    const next = removeRoutine(this.state(), id);
    this.routines.set(next.routines);
    this.schedule.set(next.schedule);
    this.replaceWeek(next.weeklyPlan);
    this.persist();
    return true;
  }

  /** routineId null = descanso ese día aunque la semana tipo tenga una rutina. */
  scheduleRoutine(date: string, routineId: string | null): boolean {
    if (!parseLocalDate(date) || (routineId !== null && !this.routines().some((routine) => routine.id === routineId))) return this.fail('Elegí una fecha y una rutina válidas.');
    const previous = this.schedule().find((entry) => entry.date === date);
    if (!previous && this.schedule().length >= 5000) return this.fail('Alcanzaste el límite de fechas planificadas.');
    const planned = { id: previous?.id ?? this.id('plan'), date, routineId };
    this.schedule.update((entries) => [...entries.filter((entry) => entry.date !== date), planned].sort((a, b) => a.date.localeCompare(b.date)));
    this.persist();
    return true;
  }

  unschedule(date: string): void {
    this.schedule.update((entries) => entries.filter((entry) => entry.date !== date));
    this.persist();
  }

  /** Only the first change of the day closes a past plan. Exceptions stay independent. */
  private replaceWeek(plan: WeeklyPlan) {
    const until = localDate();
    const previous = this.weeklyPlan();
    if (previous.every((id,i) => id === plan[i])) return;
    this.previousWeeks.update(history => {
      const past = history.filter(row => row.until <= until);
      if (past.at(-1)?.until !== until) past.push({until, plan:[...previous]});
      if (past.at(-1)?.plan.every((id,i)=>id === plan[i])) past.pop();
      return past;
    });
    this.weeklyPlan.set([...plan]);
  }

  /** Replaces the whole weekly plan (e.g. the suggestion from the profile). */
  applyWeeklyPlan(plan: WeeklyPlan): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    if (!this.validWeeklyPlan(plan, this.routines())) return this.fail('La semana sugerida no es válida.');
    this.replaceWeek(plan);
    this.persist();
    return true;
  }

  /** Save only the selected suggestions, along with the plan or active workout, in one update. */
  completeFirstWeek(proposals: readonly Routine[], action: { plan: WeeklyPlan; baseline: WeeklyPlan } | { startId: string }): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    const routines = this.withNewRoutines(proposals);
    if (!routines) return false;

    if ('plan' in action) {
      if (this.weeklyPlan().some((slot, day) => slot !== action.baseline[day])) {
        return this.fail('Tu semana tipo cambió. Revisá la propuesta antes de volver a guardar.');
      }
      if (!this.validWeeklyPlan(action.plan, routines)) return this.fail('La semana sugerida no es válida.');
      this.replaceWeek(action.plan);
    } else {
      if (this.activeWorkout()) return this.fail('Ya tenés una sesión en curso.');
      const routine = routines.find(entry => entry.id === action.startId);
      if (!routine) return this.fail('No encontramos esa rutina.');
      this.beginRoutine(routine);
    }
    this.routines.set(routines);
    this.profile.update(profile => ({ ...profile, setupStage: 'done' }));
    this.persist();
    return true;
  }

  importTrainingAssignment(assignment: Pick<TrainingAssignment, 'routines' | 'week' | 'weekMode'>, expectedWeek?: WeeklyPlan): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    const routines = this.withNewRoutines(assignment.routines);
    if (!routines) return false;
    const current = this.weeklyPlan();
    const week = assignmentWeek(assignment, current);
    if (week) {
      if (!this.validWeeklyPlan(week, routines)) return this.fail('La semana asignada no es válida.');
      if (current.some((slot, index) => slot !== null && slot !== week[index])
        && (!expectedWeek || current.some((slot, index) => slot !== expectedWeek[index]))) {
        return this.fail('Tu semana tipo cambió. Confirmá qué semana querés usar.');
      }
      this.replaceWeek(week);
    }
    this.routines.set(routines);
    this.persist();
    return true;
  }

  private withNewRoutines(proposals: readonly Routine[]): Routine[] | null {
    const routines = [...this.routines()];
    for (const proposal of proposals) {
      if (routines.some(routine => routine.id === proposal.id)) continue;
      const routine = validateRoutine(proposal);
      if (!routine) { this.fail('No se pudo usar una de las rutinas propuestas.'); return null; }
      routines.push(routine);
    }
    if (routines.length > 200) { this.fail('Alcanzaste el límite de 200 rutinas.'); return null; }
    return routines;
  }

  private validWeeklyPlan(plan: WeeklyPlan, routines: readonly Routine[]): boolean {
    return Array.isArray(plan) && plan.length === 7
      && plan.every(slot => slot === null || routines.some(routine => routine.id === slot));
  }

  /** Sets the load of every not-yet-completed set of an exercise in the session (applying a suggestion). */
  applyLoad(exerciseId: string, weight: number): boolean {
    const workout = this.activeWorkout();
    if (!workout || workout.sets.some(set => set.exerciseId === exerciseId && set.durationSeconds !== undefined) || !validSetValues(1, weight)) return this.fail('Esa carga no es válida.');
    if (!workout.sets.some((set) => set.exerciseId === exerciseId && !set.completed)) return this.fail('No quedan series pendientes de ese ejercicio.');
    this.activeWorkout.set({ ...workout, sets: workout.sets.map((set) => set.exerciseId === exerciseId && !set.completed ? { ...set, weight } : set) });
    this.persist();
    return true;
  }

  /** Sets the reps of every not-yet-completed set of an exercise (bodyweight suggestion). */
  applyReps(exerciseId: string, reps: number): boolean {
    const workout = this.activeWorkout();
    if (!workout || workout.sets.some(set => set.exerciseId === exerciseId && set.durationSeconds !== undefined) || !validSetValues(reps, 0)) return this.fail('Esas repeticiones no son válidas.');
    if (!workout.sets.some((set) => set.exerciseId === exerciseId && !set.completed)) return this.fail('No quedan series pendientes de ese ejercicio.');
    this.activeWorkout.set({ ...workout, sets: workout.sets.map((set) => set.exerciseId === exerciseId && !set.completed ? { ...set, reps } : set) });
    this.persist();
    return true;
  }

  /** weekday: 0 = lunes … 6 = domingo; routineId null = descanso. */
  setWeeklyPlan(weekday: number, routineId: string | null): boolean {
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6
      || (routineId !== null && !this.routines().some((routine) => routine.id === routineId))) return this.fail('Elegí un día y una rutina válidos.');
    return this.applyWeeklyPlan(this.weeklyPlan().map((slot,index) => index === weekday ? routineId : slot));
  }

  startShared(routine:Routine):boolean {
    if(this.frozen)return this.fail(NEWER_VERSION);
    if(this.activeWorkout())return this.fail('Ya tenés una sesión en curso.');
    const copy=validateRoutine(routine);
    if(!copy||!/^gym-[a-f0-9]{32}$/.test(copy.id))return this.fail('Revisá la rutina compartida.');
    this.activeWorkout.set(buildWorkout(copy,this.id('workout')));
    this.persist();
    return true;
  }

  startWorkout(routineId: string): boolean {
    if (this.activeWorkout()) return this.fail('Ya tenés un entrenamiento en curso. Retomalo o descartalo antes de empezar otro.');
    const routine = this.routines().find((entry) => entry.id === routineId);
    if (!routine) return this.fail('No encontramos esa rutina.');
    this.beginRoutine(routine);
    this.persist();
    return true;
  }

  private beginRoutine(routine: Routine): void {
    this.activeWorkout.set(buildWorkout(routine, this.id('workout'), undefined, this.history()));
  }

  startFreeWorkout(): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    if (this.activeWorkout()) return this.fail('Ya tenés un entrenamiento en curso.');
    this.activeWorkout.set({
      id: this.id('workout'), routineId: FREE_WORKOUT_ROUTINE_ID, routineName: 'Entrenamiento rápido',
      startedAt: new Date().toISOString(), finishedAt: null, sets: [],
    });
    this.persist();
    return true;
  }

  addFreeWorkoutExercise(exerciseId: string): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    const workout = this.activeWorkout();
    if (!workout || workout.routineId !== FREE_WORKOUT_ROUTINE_ID || workout.programStep) return this.fail('Abrí un entrenamiento rápido para agregar ejercicios.');
    const exercise = this.exercises().find(entry => entry.id === exerciseId);
    if (!exercise) return this.fail('No encontramos ese ejercicio.');
    if (workout.sets.some(set => set.exerciseId === exerciseId)) return this.fail('Ese ejercicio ya está en la sesión.');
    const timed = exercise.tracking === 'duration';
    const previous = lastSetsFor(this.history(), exerciseId).find(set => (set.durationSeconds !== undefined) === timed);
    const first: WorkoutSet = {
      exerciseId, exerciseName: exercise.name, setNumber: 1,
      reps: timed ? 0 : previous?.reps ?? 10, weight: timed ? 0 : previous?.weight ?? 0, completed: false,
      ...(timed ? { durationSeconds: previous?.durationSeconds ?? 1200 } : {}),
    };
    const next = validateWorkout({ ...workout, sets: [...workout.sets, first] }, true);
    if (!next) return this.fail('No se pudo agregar el ejercicio.');
    this.activeWorkout.set(next);
    this.persist();
    return true;
  }

  saveProgram(name: string, routineIds: string[], options: { baseline?: TrainingProgram | null; restart?: boolean } = {}): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    if (this.activeWorkout()?.programStep) return this.fail('Terminá o descartá la sesión del programa antes de cambiarlo.');
    const current = this.program();
    if ('baseline' in options && JSON.stringify(current) !== JSON.stringify(options.baseline)) {
      return this.fail('El programa cambió mientras lo editabas. Cargá la versión actual antes de guardar.');
    }
    if (current && !options.restart && !canPreserveProgramProgress(current, routineIds)) {
      return this.fail('Cambiaste sesiones ya completadas. Confirmá reiniciar para guardar este orden.');
    }
    const preserve = current && !options.restart;
    const p = validateProgram({id:preserve ? current.id : this.id('program'),name,routineIds,
      position:preserve ? current.position : 0,paused:preserve ? current.paused : false},this.routines());
    if (!p) return this.fail('Dale un nombre y elegí de 1 a 100 sesiones válidas.');
    this.program.set(p); this.persist(); return true;
  }

  pauseProgram(paused: boolean): boolean {
    if (this.frozen || !this.program()) return false;
    this.program.update(p => p ? {...p,paused} : null); this.persist(); return true;
  }

  clearProgram(): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    if (this.activeWorkout()?.programStep) return this.fail('Terminá o descartá la sesión del programa antes de quitarlo.');
    this.program.set(null); this.persist(); return true;
  }

  startProgramWorkout(): boolean {
    const p = this.program(), routine = this.nextProgramRoutine();
    if (this.frozen) return this.fail(NEWER_VERSION);
    if (!p || !routine) return this.fail('No hay una sesión pendiente en el programa activo.');
    if (this.activeWorkout()) return this.fail('Ya tenés una sesión en curso.');
    this.activeWorkout.set({...buildWorkout(routine,this.id('workout'),undefined,this.history()),programStep:{programId:p.id,position:p.position}});
    this.persist(); return true;
  }

  updateSet(index: number, reps: number, weight: number): boolean {
    const workout = this.activeWorkout();
    if (!workout || !Number.isInteger(index) || !workout.sets[index] || workout.sets[index].durationSeconds !== undefined || !validSetValues(reps, weight)) return this.fail('Ingresá repeticiones enteras de 1 a 999 y un peso entre 0 y 2000 kg.');
    this.activeWorkout.set({ ...workout, sets: workout.sets.map((set, position) => position === index ? { ...set, reps, weight } : set) });
    this.persist();
    return true;
  }

  updateDuration(index: number, seconds: number): boolean {
    const workout = this.activeWorkout();
    if (!workout || !Number.isInteger(index) || workout.sets[index]?.durationSeconds === undefined
      || !Number.isInteger(seconds) || seconds < 1 || seconds > 36000) return this.fail('Ingresá una duración entre 1 segundo y 600 minutos.');
    this.activeWorkout.set({ ...workout, sets: workout.sets.map((set, position) => position === index ? { ...set, durationSeconds: seconds } : set) });
    this.persist();
    return true;
  }

  toggleSet(index: number): boolean {
    const workout = this.activeWorkout();
    if (!workout || !Number.isInteger(index) || !workout.sets[index]) return this.fail('No encontramos esa serie.');
    // La hora se anota al completar y se borra al desmarcar: nunca queda una hora en una serie pendiente.
    this.activeWorkout.set({ ...workout, sets: workout.sets.map((set, position) => position !== index ? set
      : orderedSet(set, !set.completed, set.completed ? undefined : new Date().toISOString(), set.note)) });
    this.persist();
    return true;
  }

  /** Comentario corto de una serie de la sesión en curso. En blanco lo borra. */
  setSetNote(index: number, note: string): boolean {
    const workout = this.activeWorkout();
    if (!workout || !Number.isInteger(index) || !workout.sets[index]) return this.fail('No encontramos esa serie.');
    if (typeof note !== 'string' || note.length > SET_NOTE_MAX) return this.fail(`El comentario puede tener hasta ${SET_NOTE_MAX} caracteres.`);
    const text = cleanSetNote(note);
    // Abrir y cerrar el campo sin cambiar nada no cuenta como un cambio (no hay nada que enviar a la cuenta).
    if (text === (workout.sets[index].note ?? '')) { this.actionError.set(null); return true; }
    this.activeWorkout.set({ ...workout, sets: workout.sets.map((set, position) => position !== index ? set
      : orderedSet(set, set.completed, set.completedAt, text || undefined)) });
    this.persist();
    return true;
  }

  /** Adds one more set to an exercise of the session, copying its last set's load and reps. */
  addSet(exerciseId: string): boolean {
    const workout = this.activeWorkout();
    if (!workout) return this.fail('No hay una sesión en curso.');
    const ofExercise = workout.sets.map((set, index) => ({ set, index })).filter(({ set }) => set.exerciseId === exerciseId);
    if (!ofExercise.length) return this.fail('No encontramos ese ejercicio en la sesión.');
    if (ofExercise.length >= 30 || workout.sets.length >= 500) return this.fail('Llegaste al máximo de series para este ejercicio.');
    const last = ofExercise.at(-1)!;
    // Campo por campo: la serie nueva no hereda la hora ni el comentario de la que copia.
    const added: WorkoutSet = {
      exerciseId: last.set.exerciseId, exerciseName: last.set.exerciseName, setNumber: ofExercise.length + 1,
      reps: last.set.reps, weight: last.set.weight, completed: false,
      ...(last.set.durationSeconds === undefined ? {} : { durationSeconds: last.set.durationSeconds }),
    };
    const sets = [...workout.sets.slice(0, last.index + 1), added, ...workout.sets.slice(last.index + 1)];
    this.activeWorkout.set({ ...workout, sets });
    this.persist();
    return true;
  }

  /** Removes a set and renumbers the rest of that exercise. The session keeps at least one set. */
  removeSet(index: number): boolean {
    const workout = this.activeWorkout();
    if (!workout || !Number.isInteger(index) || !workout.sets[index]) return this.fail('No encontramos esa serie.');
    if (workout.sets.length <= 1) return this.fail('La sesión necesita al menos una serie.');
    const exerciseId = workout.sets[index].exerciseId;
    let number = 0;
    const sets = workout.sets.filter((_, position) => position !== index)
      .map((set) => set.exerciseId === exerciseId ? { ...set, setNumber: ++number } : set);
    // Misma garantía que al cambiar un ejercicio: lo renumerado se valida antes de escribir.
    const checked = validateWorkout({ ...workout, sets }, true);
    if (!checked) return this.fail('No se pudo quitar la serie.');
    this.activeWorkout.set(checked);
    this.persist();
    return true;
  }

  /**
   * Cambia un ejercicio por otro en las series que faltan de la sesión. La rutina no cambia y las series ya
   * completadas quedan con el ejercicio original.
   */
  substituteExercise(fromId: string, toId: string): boolean {
    const workout = this.activeWorkout();
    if (!workout) return this.fail('No hay una sesión en curso.');
    if (!this.exercises().some((exercise) => exercise.id === toId)) return this.fail('No encontramos ese ejercicio.');
    if (fromId === toId) return this.fail('Elegí un ejercicio distinto.');
    if (workout.sets.some((set) => set.exerciseId === toId)) return this.fail('Ese ejercicio ya está en la sesión.');
    if (!workout.sets.some((set) => set.exerciseId === fromId && !set.completed)) return this.fail('No quedan series pendientes de ese ejercicio.');
    const next = substituteExercise(workout, fromId, toId, this.history());
    // Renumerar puede dejar una serie fuera de rango si la sesión llegó con más de 30 series de un ejercicio
    // (importada o de la cuenta): se valida antes de escribir, para no guardar algo que después no carga.
    const checked = next && validateWorkout(next, true);
    if (!checked) return this.fail('No se pudo cambiar el ejercicio.');
    this.activeWorkout.set(checked);
    this.persist();
    return true;
  }

  canUndoSubstitution(change: WorkoutSubstitution): boolean {
    return this.restoredSubstitution(change) !== null;
  }

  undoSubstitution(change: WorkoutSubstitution): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    const restored = this.restoredSubstitution(change);
    if (!restored) return this.fail('Las series de esos ejercicios cambiaron. No se pudo deshacer.');
    this.activeWorkout.set(restored);
    this.persist();
    return true;
  }

  /** Compare only the affected exercises and leave subsequent edits elsewhere in the session intact. */
  private restoredSubstitution({before, after, fromId, toId}: WorkoutSubstitution): Workout | null {
    const workout = this.activeWorkout();
    if (!workout || before.id !== workout.id || after.id !== workout.id
      || before.startedAt !== workout.startedAt || after.startedAt !== workout.startedAt) return null;
    const affected = (set: WorkoutSet) => set.exerciseId === fromId || set.exerciseId === toId;
    const original = before.sets.filter(affected);
    const expected = after.sets.filter(affected);
    const current = workout.sets.filter(affected);
    if (fromId === toId || original.length !== expected.length
      || original.some(set => set.exerciseId !== fromId) || !expected.some(set => set.exerciseId === toId)
      || JSON.stringify(current) !== JSON.stringify(expected)) return null;
    let index = 0;
    return validateWorkout({ ...workout, sets: workout.sets.map(set => affected(set) ? original[index++] : set) }, true);
  }

  /** Free-text notes for the session in progress (kept when it is saved). */
  setNotes(notes: string): boolean {
    const workout = this.activeWorkout();
    if (!workout) return this.fail('No hay una sesión en curso.');
    if (notes.length > 4000) return this.fail('Las notas pueden tener hasta 4.000 caracteres.');
    const { notes: _previous, ...rest } = workout;
    this.activeWorkout.set(notes.trim() ? { ...rest, notes } : rest);
    this.persist();
    return true;
  }

  finishWorkout(): Workout | null {
    if (this.frozen) { this.fail(NEWER_VERSION); return null; }
    if (this.history().length >= 10_000) {
      this.fail('Alcanzaste el límite de entrenamientos guardados. Exportá una copia de tus datos.');
      return null;
    }
    const active = this.activeWorkout();
    const completed = active ? completeWorkout(active) : null;
    if (!completed) {
      this.fail('Completá al menos una serie para guardar el entrenamiento.');
      return null;
    }
    this.history.update((entries) => [completed, ...entries]);
    this.program.set(advanceProgram(this.program(),completed));
    this.activeWorkout.set(null);
    this.persist();
    return completed;
  }

  discardWorkout(): void {
    this.activeWorkout.set(null);
    this.persist();
  }

  addWeight(value: number, date = localDate()): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    if (!Number.isFinite(value) || value < BODY_WEIGHT.min || value > BODY_WEIGHT.max || !parseLocalDate(date)) return this.fail('Ingresá un peso entre 1 y 500 kg y una fecha válida.');
    const previous = this.weights().find((entry) => entry.date === date);
    if (!previous && this.weights().length >= 10_000) return this.fail('Alcanzaste el límite de registros de peso.');
    this.weights.update((entries) => [...entries.filter((entry) => entry.date !== date), { id: previous?.id ?? this.id('weight'), date, weight: value }].sort((a, b) => a.date.localeCompare(b.date)));
    const latest = this.weights().at(-1);
    if (latest) this.profile.update((profile) => ({ ...profile, weight: latest.weight }));
    this.persist();
    return true;
  }

  /** Add performed reps as one change; already-completed sets are never overwritten. */
  recordExerciseSets(exerciseId: string, reps: readonly number[], weight?: number, seconds?:number, warm=false): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    const exercise = this.exercises().find(entry => entry.id === exerciseId);
    if (!exercise || !reps.length || reps.length > 30 || (exercise.tracking === 'duration'
      ? !Number.isInteger(seconds)||!seconds||seconds<1||seconds>36000||reps.some(r=>r!==0)||!!weight
      : seconds!==undefined||reps.some(value => !validSetValues(value, weight ?? 0)))) return this.fail('Revisá el ejercicio, las repeticiones y la carga.');

    const now = new Date().toISOString();
    const workout = this.activeWorkout() ?? {
      id: this.id('workout'), routineId: 'chat-workout', routineName: 'Entrenamiento por chat', startedAt: now, finishedAt: null, sets: [],
    };
    const forExercise = workout.sets.filter(set => set.exerciseId === exerciseId);
    if (forExercise.some(set => (set.durationSeconds !== undefined)!==(seconds!==undefined))) return this.fail('La unidad de la sesión cambió.');
    const pending = forExercise.filter(set => !set.completed).length;
    const additional = Math.max(reps.length - pending, 0);
    let number = Math.max(0, ...forExercise.map(set => set.setNumber));
    if (number + additional > 30 || workout.sets.length + additional > 500) {
      return this.fail('La sesión admite hasta 30 series por ejercicio y 500 en total.');
    }

    let index = 0;
    let last = -1;
    const sets = workout.sets.map((set, position) => {
      if (set.exerciseId !== exerciseId) return set;
      last = position;
      if (set.completed || index >= reps.length) return set;
      return orderedSet({ ...set, reps: reps[index++], weight: weight ?? set.weight, durationSeconds:seconds }, true, now, warm?cleanSetNote(['Calentamiento',set.note].filter(Boolean).join(' · ')):set.note);
    });
    const extra = reps.slice(index).map(value => orderedSet({
      exerciseId, exerciseName: exercise.name, setNumber: ++number, reps: value, weight: weight ?? 0, completed: true,
      durationSeconds:seconds,
    }, true, now, warm?'Calentamiento':undefined));
    sets.splice(last < 0 ? sets.length : last + 1, 0, ...extra);
    return this.coachChange({activeWorkout:{...workout,sets}});
  }

  /** Commit only the fields visible in the preview. A failed device write rolls back the entire edit. */
  coachChange(patch:Partial<Pick<FitAppState,'activeWorkout'|'routines'|'weeklyPlan'|'program'|'weights'|'profile'>>):boolean {
    if(this.frozen)return this.fail(NEWER_VERSION);
    const before=this.state(),meta=this.sync;
    const candidate=validateState({...before,...patch});
    if(!candidate)return this.fail('La propuesta no es compatible con tus datos actuales.');
    if(patch.weeklyPlan)this.replaceWeek(candidate.weeklyPlan);
    if(patch.routines)this.routines.set(candidate.routines);
    if('activeWorkout' in patch)this.activeWorkout.set(candidate.activeWorkout);
    if('program' in patch)this.program.set(candidate.program??null);
    if(patch.weights)this.weights.set(candidate.weights);
    if(patch.profile)this.profile.set(candidate.profile);
    this.persist(true,true);
    if(!this.storageError())return true;
    this.applyState(before);this.sync=meta;
    return this.fail('No se pudo guardar en este dispositivo. Conservamos el borrador.');
  }

  exportJson(): string {
    return serializeState(this.state());
  }

  importJson(json: string): boolean {
    if (this.frozen) return this.fail(NEWER_VERSION);
    const validated = deserializeState(json);
    if (!validated) return this.fail('La copia de seguridad no tiene un formato válido. Tus datos actuales siguen intactos.');
    this.applyState(validated);
    this.persist();
    return true;
  }

  /** Called after every user change is persisted locally (not for replaceState). Used by SyncService. */
  onChange: (() => void) | null = null;
  /** Called when another tab changed the stored data and this tab reloaded it. */
  onExternalChange: (() => void) | null = null;

  /** Current data as a FitAppState snapshot (current version). */
  snapshot(): FitAppState {
    return this.state();
  }

  /**
   * Sync bookkeeping lives in the same localStorage entry as the data, so both are written in one
   * setItem: they can never disagree after a quota error or a crash between two writes.
   */
  syncMeta(): SyncMeta | null {
    return this.sync ? { ...this.sync } : null;
  }

  setSyncMeta(meta: SyncMeta | null): void {
    this.sync = meta ? { ...meta } : null;
    this.persist(false);
  }

  /** Applies data that already lives on the server (or a reset) together with its sync metadata, in one write. */
  replaceState(state: unknown, meta: SyncMeta | null): boolean {
    const validated = validateState(state);
    if (!validated) return this.fail('Los datos de tu cuenta no tienen un formato válido. Tus datos locales siguen intactos.');
    this.applyState(validated);
    this.sync = meta ? { ...meta } : null;
    this.persist(false);
    return true;
  }

  /** Another tab wrote STORAGE_KEY: adopt its data and metadata without writing back. */
  private reloadFrom(raw: string | null): void {
    if (raw === null) return;
    const parsed = parseStored(raw);
    if (!parsed) {
      // La otra pestaña ya corre una versión más nueva: esta deja de escribir para no pisar lo que guarde.
      if (storedByNewerVersion(raw)) { this.frozen = true; this.storageError.set(NEWER_VERSION); }
      return;
    }
    this.applyState(parsed.state);
    this.sync = parsed.sync;
    this.onExternalChange?.();
  }

  private state(): FitAppState {
    return {
      version: STATE_VERSION, profile: this.profile(), routines: this.routines(), history: this.history(),
      schedule: this.schedule(), weeklyPlan: this.weeklyPlan(), weights: this.weights(), activeWorkout: this.activeWorkout(),
      favoriteExerciseIds: this.favoriteExerciseIds(), program: this.program(),
      ...(this.previousWeeks().length ? {previousWeeks:this.previousWeeks()} : {}),
    };
  }

  private applyState(state: FitAppState): void {
    this.profile.set(state.profile);
    this.routines.set(state.routines);
    this.history.set(state.history);
    this.schedule.set(state.schedule);
    this.weeklyPlan.set(state.weeklyPlan);
    this.previousWeeks.set(state.previousWeeks ?? []);
    this.weights.set(state.weights);
    this.activeWorkout.set(state.activeWorkout);
    this.favoriteExerciseIds.set(state.favoriteExerciseIds);
    this.program.set(state.program);
  }

  /** notify = a user change: it is marked pending for sync in the same write. */
  private persist(notify = true, requireStorage = false): void {
    this.actionError.set(null);
    // Nada se escribe ni se envía a la cuenta: lo guardado es de una versión que esta app no sabe leer.
    if (this.frozen) { this.storageError.set(NEWER_VERSION); return; }
    if (notify && this.sync && !this.sync.dirty) this.sync = { ...this.sync, dirty: true };
    try {
      if (typeof localStorage === 'undefined') throw new Error('Storage unavailable');
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.sync ? { ...this.state(), sync: this.sync } : this.state()));
      this.storageError.set(null);
    } catch {
      this.storageError.set('No se pudieron guardar los cambios en este navegador. Exportá una copia antes de cerrar la página.');
    }
    if (notify && (!requireStorage || !this.storageError())) this.onChange?.();
  }

  private fail(message: string): false {
    this.actionError.set(message);
    return false;
  }

  newRoutineId(): string { return this.id('custom'); }

  private id(prefix: string): string {
    const unique = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return `${prefix}-${unique}`;
  }
}
