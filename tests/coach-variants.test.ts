import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedExercises } from '../src/app/core/seed';
import { variantQuestion, withVariant } from '../src/app/core/coach-variants';
import { prepareBatch } from '../src/app/core/coach-actions';
import { coachTurn } from '../src/app/core/coach-dialogue';
import { allowed, type Policy } from '../src/app/core/coach-engine';

test('B-88 · el catálogo desambigua sin perder carga, máximos ni decimales',()=>{
  for(const [family,answer,id] of [
    ['remo','en polea','seated-row'],['remo','con barra','barbell-row'],
    ['press','banca','bench-press'],['sentadilla','copa','goblet-squat'],
    ['peso muerto','rumano','romanian-deadlift'],['curl','martillo','hammer-curl']
  ]){
    const raw='Hice '+family+' con 22,5 kilos máximo';
    const q=variantQuestion(raw);
    assert.ok(q?.choices.some(ex=>ex.id===id));
    assert.equal(withVariant(raw,'sí'),undefined);
    for(const ex of q.choices){
      const full=withVariant(raw,ex.name);
      assert.ok(full);
      assert.equal(variantQuestion(full),undefined);
    }
    const resumed=withVariant(raw,answer)!;
    const result=coachTurn(resumed,seedExercises,{});
    assert.equal(result?.kind,'draft',resumed);
    assert.equal(result.draft.exercise.id,id);
    assert.equal(result.draft.weight,22.5);
    assert.equal(result.draft.maximum,true);
    assert.equal(result.draft.reps,undefined);
  }
  assert.equal(variantQuestion('Me duele al hacer remo'),undefined);
  assert.equal(variantQuestion('Hice remo en polea con 10 kg'),undefined);
});

test('B-88 · se puede aclarar la variante y dictar las series en el mismo mensaje',()=>{
  for(const answer of ['En polea, 3 series de 10','polea 3x10','en polea tres series de diez repeticiones']){
    const full=withVariant('Hice remo con 22,5 kg',answer);
    assert.ok(full);
    const batch=prepareBatch(full);
    assert.ok(batch&&typeof batch!=='string');
    assert.equal(batch.exerciseId,'seated-row');
    assert.equal(batch.weight,22.5);
    assert.deepEqual(batch.reps,[10,10,10]);
  }
  for(const msg of ['¿Mejoré en remo?','Hice remo 2x8 con 20 kg','Hice remo con 20 kg por lado','Ayer hice remo con 20 kg']){
    assert.equal(withVariant(msg,'polea, 3 series de 10'),undefined);
  }
  assert.equal(withVariant('Hice remo con 20 kg','polea o barra, 3x10'),undefined);
});

test('B-88 · preguntas y comparaciones mantienen la intención de lectura',()=>{
  for(const [msg,id] of [
    [withVariant('¿Mejoré en remo?','en polea')!,'seated-row'],
    ['¿Y en press de banca?','bench-press'],['¿Mejoré en jalón al pecho?','lat-pulldown']
  ]){
    const result=coachTurn(msg,seedExercises,{});
    assert.equal(result?.kind,'insight',msg);
    assert.equal(result.exercise?.id,id);
  }
});

test('B-87 · aplicar solo el paso acordado y dentro de ambos extremos',()=>{
  const p:Policy={exerciseId:'seated-row',routineId:'plan',mode:'auto',min:20,max:25,step:1.25,version:3,until:'2026-12-12'};
  for(const [before,after,ok] of [[20,21.25,true],[25,23.75,true],[20,20,false],[20,21.2499,false],[18.75,20,false],[25,26.25,false]] as const){
    assert.equal(allowed(p,{...p,before,after},p.until),ok);
  }
});
