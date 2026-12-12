import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQaState } from '../scripts/qa-state';
import { plannedRoutineId, validateState } from '../src/app/core/workout-utils';

test('la muestra QA carga historial, lastre, cardio, peso y un programa vigente con fechas relativas', () => {
  const state = createQaState(new Date(2026, 0, 1, 12));
  assert.deepEqual(validateState(state), state);
  assert.equal(state.profile.name, 'Atleta QA');
  assert.equal(state.activeWorkout, null);
  assert.equal(plannedRoutineId(state, '2026-01-01'), 'qa-dominadas');
  assert.equal(plannedRoutineId(state, '2026-01-02'), null);
  assert.equal(state.weights.at(-1)?.date, '2026-01-01');
  assert.equal(state.program?.routineIds[state.program.position], 'qa-fuerza');
  assert.deepEqual(state.history.filter(workout => workout.routineId === 'qa-dominadas')
    .map(workout => workout.sets[0].weight), [6.25, 2.5, 0]);
  assert.equal(state.history.find(workout => workout.routineId === 'qa-cinta')?.sets[0].durationSeconds, 1200);
});
