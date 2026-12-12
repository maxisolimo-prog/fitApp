import assert from 'node:assert/strict';
import test from 'node:test';
import { correctProgressDictation, parseProgressMessage } from '../src/app/core/progress-chat';
import { seedExercises } from '../src/app/core/seed';

const parse = (message: string) => parseProgressMessage(message, seedExercises);

test('el chat registra peso de hoy con unidades pegadas y coma decimal', () => {
  assert.deepEqual(parse('peso 62kilos'), { kind: 'weight', weight: 62 });
  assert.deepEqual(parse('Hoy peso 62,5 kg.'), { kind: 'weight', weight: 62.5 });
  assert.equal(parse('¿Qué pasa si peso 62 kg?').kind, 'question');
  assert.equal(parse('Antes pesaba 62 kg').kind, 'question');
  assert.equal(parse('No peso 62 kg').kind, 'question');
});

test('el chat distingue ejercicios y guarda cada serie tal como se cargó', () => {
  for (const text of ['dominadas 3 serian 10 5 4', 'Hice dominadas, 3 series de 10, 5 y 4.']) {
    const parsed = parse(text);
    assert.equal(parsed.kind, 'sets');
    if (parsed.kind !== 'sets') throw Error('Faltan las series');
    assert.equal(parsed.exercise.id, 'pull-up');
    assert.deepEqual(parsed.reps, [10, 5, 4]);
  }
  const load = parse('Dominadas asistidas 2 series: 8 y 7 con 12,5 kg');
  assert.equal(load.kind, 'sets');
  if (load.kind !== 'sets') throw Error('Faltan las series');
  assert.equal(load.exercise.id, 'assisted-pull-up');
  assert.deepEqual(load.reps, [8, 7]);
  assert.equal(load.weight, 12.5);
});

test('el chat rechaza series incompletas o inválidas y reconoce resumen y cierre', () => {
  for (const text of ['Dominadas 3 series 10 5', 'Dominadas 10, 0', 'Dominadas 10 y después 8', 'Dominadas 5 con 2001 kg']) {
    assert.equal(parse(text).kind, 'error', text);
  }
  assert.equal(parse('¿Dominadas 8?').kind, 'question');
  assert.equal(parse('¿Cómo voy?').kind, 'summary');
  assert.equal(parse('Guardá mi sesión').kind, 'finish');
  assert.equal(parse('¿Guardá mi sesión?').kind, 'question');
});

test('press banca sin repeticiones conserva el ejercicio, la carga y la cantidad de series para la respuesta', () => {
  const pending = parse('hice press banca 3 series de 30kilos');
  assert.equal(pending.kind, 'missing-reps');
  if (pending.kind !== 'missing-reps') throw Error('Falta la pregunta de seguimiento');
  const { exercise } = pending;
  assert.equal(exercise.id, 'bench-press');
  assert.equal(pending.count, 3);
  assert.equal(pending.weight, 30);
  const answer = (text: string) => parseProgressMessage(text, seedExercises, pending);
  assert.deepEqual(answer('8, 8 y 6'), { kind: 'sets', exercise, reps: [8, 8, 6], weight: 30 });
  assert.deepEqual(answer('hice 8 por serie'), { kind: 'sets', exercise, reps: [8, 8, 8], weight: 30 });
  assert.equal(answer('8 y 6').kind, 'error');
  assert.equal(answer('0 en cada una').kind, 'error');
  assert.equal(answer('Cancelá la carga').kind, 'cancel-series');
  assert.equal(parse('8, 8 y 6').kind, 'question');
  assert.deepEqual(answer('peso 62 kg'), { kind: 'weight', weight: 62 });
  assert.deepEqual(parse('press de banca 3 series de 8 en cada una con 30,5 kg'),
    { kind: 'sets', exercise, reps: [8, 8, 8], weight: 30.5 });
  assert.equal(parse('hice press banca 31 series con 30 kilos').kind, 'error');
  assert.equal(parse('hice press banca 3 series con 3000 kilos').kind, 'error');
});

test('el dictado corrige kilos, repeticiones y el nombre del ejercicio en un borrador editable', () => {
  const correct = (text: string) => correctProgressDictation(text, seedExercises);
  assert.equal(correct('  Peso sesenta y dos kilos. '), 'Peso 62 kg');
  assert.equal(correct('Mi peso es sesenta y dos coma cinco kilos'), 'Peso 62,5 kg');
  assert.equal(correct('Hoy peso sesenta y dos kilos y medio'), 'Peso 62,5 kg');
  assert.equal(correct('hice tres series de press banca con treinta kilos'), 'Press de banca, 3 series con 30 kg');
  assert.equal(correct('Dominadas, tres series de diez, cinco y cuatro.'), 'Dominadas, 3 series de 10, 5, 4');
  assert.equal(correct('Press banca tres series de ocho repeticiones con treinta kilos'), 'Press de banca, 3 series de 8, 8, 8 con 30 kg');
  assert.equal(correct('Dominadas una serie de ocho'), 'Dominadas, 1 serie de 8');
  assert.equal(correct('¿Qué hago si antes pesaba sesenta kilos?'), '¿Qué hago si antes pesaba sesenta kilos?');
  assert.equal(parse('Press banca tres series con tres mil kilos').kind, 'error');
});

test('el dictado completa una aclaración sin cambiar la carga original', () => {
  const pending = parse('hice press banca tres series con treinta kilos');
  if (pending.kind !== 'missing-reps') throw Error('Falta la pregunta de seguimiento');
  const draft = correctProgressDictation('Ocho, ocho y seis.', seedExercises, pending);
  assert.equal(draft, 'Press de banca, 3 series de 8, 8, 6 con 30 kg');
  assert.deepEqual(parse(draft), { kind: 'sets', exercise: pending.exercise, reps: [8, 8, 6], weight: 30 });
});
