import type { Routine } from '../src/app/core/models';
import { buildWorkout, completeWorkout, createInitialState, estimateRoutineMinutes, localDate, validateState } from '../src/app/core/workout-utils';

export { STORAGE_KEY } from '../src/app/core/workout-utils';

/** Synthetic data for the dedicated QA preview. Dates move with the day the preview is opened. */
export function createQaState(today = new Date()) {
  const state = createInitialState();
  const pull: Routine = {
    id: 'qa-dominadas', name: 'QA · Dominadas y remo', description: '', category: 'Fuerza', level: 'Intermedio',
    duration: 5, custom: true, exercises: [
      { exerciseId: 'pull-up', sets: 3, reps: 8, weight: 2.5, restSeconds: 90 },
      { exerciseId: 'one-arm-row', sets: 2, reps: 10, weight: 14, restSeconds: 60 },
    ],
  };
  const strength: Routine = {
    id: 'qa-fuerza', name: 'QA · Fuerza general', description: '', category: 'Fuerza', level: 'Intermedio',
    duration: 5, custom: true, exercises: [
      { exerciseId: 'bench-press', sets: 3, reps: 8, weight: 35, restSeconds: 90 },
      { exerciseId: 'goblet-squat', sets: 3, reps: 10, weight: 12, restSeconds: 60 },
    ],
  };
  const cardio: Routine = {
    id: 'qa-cinta', name: 'QA · Caminata en cinta', description: '', category: 'Resistencia', level: 'Principiante',
    duration: 5, custom: true, exercises: [
      { exerciseId: 'treadmill', sets: 1, reps: 0, weight: 0, restSeconds: 0, durationSeconds: 1200 },
    ],
  };
  const dateAt = (offset: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset, 12);

  state.profile = { ...state.profile, name: 'Atleta QA', goal: 'Datos ficticios para revisar FitBox', level: 'Intermedio', weeklyGoal: 3, weight: 75.2 };
  state.routines.push(...[pull, strength, cardio].map(routine => ({ ...routine, duration: estimateRoutineMinutes(routine) })));
  state.weeklyPlan = [pull.id, null, strength.id, null, cardio.id, null, null];
  state.schedule = [
    { id: 'qa-hoy', date: localDate(dateAt(0)), routineId: pull.id },
    { id: 'qa-manana', date: localDate(dateAt(1)), routineId: null },
  ];
  state.weights = [76.6, 76.1, 75.8, 75.5, 75.2].map((weight, index) => ({
    id: `qa-peso-${index}`, date: localDate(dateAt(-7 * (4 - index))), weight,
  }));
  state.favoriteExerciseIds = ['bench-press', 'pull-up', 'treadmill'];
  state.program = { id: 'qa-programa', name: 'QA · 4 sesiones', routineIds: [pull.id, strength.id, cardio.id, pull.id], position: 1, paused: false };

  const sessions = [
    { routine: pull, offset: -25, load: 0, reps: 5 },
    { routine: strength, offset: -18, load: 32.5, reps: 8 },
    { routine: pull, offset: -14, load: 2.5, reps: 6 },
    { routine: cardio, offset: -8, load: 0, reps: 0 },
    { routine: strength, offset: -5, load: 37.5, reps: 8 },
    { routine: pull, offset: -2, load: 6.25, reps: 8 },
  ];
  state.history = sessions.map(({ routine, offset, load, reps }, index) => {
    const start = dateAt(offset);
    const workout = buildWorkout(routine, `qa-sesion-${index}`, start.toISOString());
    workout.sets = workout.sets.map((set, position) => ({
      ...set,
      ...(position < routine.exercises[0].sets ? { weight: load, reps } : {}),
      completed: true,
      completedAt: new Date(+start + (set.durationSeconds ?? (position + 1) * 120) * 1000).toISOString(),
      ...(position === 0 && routine.id === pull.id ? { note: 'Serie de prueba de QA' } : {}),
    }));
    if (index === sessions.length - 1) workout.programStep = { programId: 'qa-programa', position: 0 };
    const finished = completeWorkout(workout, new Date(+start + 25 * 60_000).toISOString());
    if (!finished) throw new Error('La sesión de QA debe tener series completas.');
    return finished;
  }).reverse();

  const verified = validateState(state);
  if (!verified) throw new Error('La muestra de QA debe cumplir el esquema de FitApp.');
  return verified;
}
