import assert from 'node:assert/strict';
import test from 'node:test';
import { coachTurn, draftPrompt, trainingInsight, type Dialogue } from '../src/app/core/coach-dialogue';
import { seedExercises } from '../src/app/core/seed';
import type { Workout } from '../src/app/core/models';
import { createInitialState } from '../src/app/core/workout-utils';

const exercise=seedExercises.find(e=>e.id==='bench-press')!;
const turn=(text:string,state:Dialogue={})=>coachTurn(text,seedExercises,state);
test('B-77 reconoce el dictado, pide datos y conserva el borrador hasta confirmar',()=>{
  for(const text of ['Hice pre banca con 20 kilos máximo','Hice banco con veinte kilos','Pres de banca con 20 kg','Press banca 20kg']){
    const first=turn(text);
    assert.ok(first?.kind==='draft',text);
    assert.equal(first.draft.exercise.id,exercise.id);
    assert.equal(first.draft.weight,20);
    assert.equal(first.draft.reps,undefined);
    assert.match(draftPrompt(first.draft),/repeticiones/);
    const answer=turn('Sí, hice ocho',first);
    assert.ok(answer?.kind==='draft');
    assert.equal(answer.draft.reps,8);
    assert.equal(turn('¿Y cómo vengo?',answer)?.kind,'insight');
    assert.equal(turn('¿sí?',answer),undefined);
    const correction=turn('Eran 22,5',answer);
    assert.ok(correction?.kind==='draft');
    assert.equal(correction.draft.weight,22.5);
    assert.equal(turn('Cancelá',correction)?.kind,'cancel');
    assert.equal(turn('sí',correction)?.kind,'confirm');
    assert.equal(turn('sí'),undefined);
    assert.equal(turn('Otra igual',{last:correction.draft})?.kind,'draft');
    const bar=turn('Sin contar la barra',answer);
    assert.ok(bar?.kind==='draft');
    assert.equal(turn('sí',bar)?.kind,'draft');
    const total=turn('40 en total',bar);
    assert.ok(total?.kind==='draft');
    assert.equal(total.draft.weight,40);
  }
});
test('B-77 separa peso, ambigüedades y preguntas de las cargas',()=>{
  assert.equal(turn('Peso 62 kilos'),undefined);
  assert.equal(turn('Hice press con 20 kilos')?.kind,'reply');
  assert.equal(turn('Press banca con 2001 kilos')?.kind,'reply');
  assert.equal(turn('¿Hice pre banca con 20 kilos?'),undefined);
  assert.equal(turn('¿Qué me recomendás hoy?')?.kind,'insight');
  assert.equal(turn('¿Cómo vengo en press de banca?')?.kind,'insight');
  assert.equal(turn('¿Cómo voy en remo desconocido?')?.kind,'reply');
  assert.equal(turn('¿Y cómo vengo?',{focus:exercise})?.kind,'insight');
});
const workout=(day:number,reps:number,weight=20):Workout=>{
  const iso=new Date(Date.UTC(2025,4,day,16)).toISOString();
  return {id:iso,startedAt:iso,finishedAt:iso,routineId:'test',routineName:'Día A',
    sets:[{exerciseId:exercise.id,exerciseName:exercise.name,reps,weight,completed:true,setNumber:1}]};
};
test('B-77 compara series terminadas con la misma carga y separa las pendientes',()=>{
  const current=workout(5,8);
  current.sets.push({...current.sets[0],reps:99,completed:false});
  const history=[workout(1,6),current,workout(3,15,10)];
  const args={history,active:null,today:false,exercise,hasPlan:false};
  const reply=trainingInsight(args);
  assert.match(reply,/20 kg/);
  assert.match(reply,/\+2 rep/);
  assert.doesNotMatch(reply,/99 rep|15 rep/);
  assert.match(trainingInsight({...args,history:[]}),/no hay sesiones/);
  assert.match(trainingInsight({...args,active:workout(6,9)}),/En curso, 9 rep/);
  assert.equal(history[0].sets[0].reps,6);
});
test('B-77 usa la sesión abierta, el plan y el descanso para responder sobre hoy',()=>{
  const args={today:true,active:null,history:[],hasPlan:true};
  const plan=createInitialState().routines[0];
  assert.match(trainingInsight(args),/descanso/);
  assert.ok(trainingInsight({...args,plan}).includes(plan.name));
  assert.match(trainingInsight({...args,plan,active:workout(3,7)}),/abierta/);
});
