import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seedExercises} from '../src/app/core/seed';
import {buildWorkout,createInitialState,completeWorkout} from '../src/app/core/workout-utils';
import {coachTurn} from '../src/app/core/coach-dialogue';
import {adapt,adaptWorkout,available,prepareBatch} from '../src/app/core/coach-actions';
import {allowed,artDate,evidence,progression,shift,units,weekly,type Policy} from '../src/app/core/coach-engine';
import type {Routine} from '../src/app/core/models';

const ex=(id:string)=>seedExercises.find(e=>e.id===id)!;
const press=ex('bench-press');
const plan:Routine={...createInitialState().routines[0],exercises:[{exerciseId:press.id,weight:20,sets:1,reps:8,restSeconds:60}]};
const today='2026-01-09';
function session(n:number,reps=8){
  const date=shift(today,-n);
  const w=buildWorkout(plan,'case-'+n,date+'T12:00:00.000Z');
  w.sets[0].completed=true;w.sets[0].reps=reps;
  return completeWorkout(w,date+'T12:10:00.000Z')!;
}
test('B-80/88 · corpus español v1. Correcciones y dudas permanecen pendientes',()=>{
  const first=coachTurn('Hice pre banca con veinte kilos máximo',seedExercises,{});
  assert.ok(first?.kind==='draft'&&first.draft.maximum&&!first.draft.reps&&first.draft.weight===20);
  const draft={...first.draft,reps:8};
  const turn=(text:string)=>coachTurn(text,seedExercises,{draft});
  assert.equal(turn('¿Cómo vengo?')?.kind,'insight');
  assert.equal(turn('cancelá')?.kind,'cancel');
  const correction=turn('Eran 22,5');
  assert.ok(correction?.kind==='draft'&&correction.draft.weight===22.5);
  for(const text of ['sí pero no','¿sí?','ya veremos','otra igual','no sé'])assert.notEqual(turn(text)?.kind,'confirm');
  assert.equal(turn('confirmo')?.kind,'confirm');
  const batch=prepareBatch('3 series de 10, 20 kg totales en todas',press);
  assert.ok(batch&&typeof batch!=='string');
  assert.deepEqual(batch.reps,[10,10,10]);assert.equal(batch.weight,20);
  const timed=prepareBatch('Cinta 5 minutos y 30 segundos');
  assert.ok(timed&&typeof timed!=='string'&&timed.seconds===330);
  assert.equal(prepareBatch('¿Hice 3x10 con 20 kg?',press),undefined);
  assert.match(String(prepareBatch('ayer hice pre banca 3x8 con 20 kg')),/fecha/);
  assert.match(String(prepareBatch('press de banca 3x8 con 10 kg por lado')),/barra/);
  assert.match(String(prepareBatch('press de hombros 3x8 con 20 kg totales')),/por mancuerna/);
  assert.match(String(prepareBatch('press de banca 3x10 con 20 kg y 25 kg')),/varias/);
  assert.match(String(prepareBatch('31 series de 10, 20 kg',press)),/Revisá/);
});

test('B-81 · mismas repeticiones o carga, unidades, corrección y eliminación',()=>{
  const history=[session(1,10),session(2)];
  const metric=()=>evidence(history,press);
  assert.match(metric().text,/8 rep el 2026-01-07 y 10 el 2026-01-08/);
  assert.match(metric().text,/200 kg/);assert.equal(metric().plateau,false);
  assert.match(units(ex('assisted-pull-up')),/asistencia/);
  assert.match(units(ex('shoulder-press')),/por mancuerna/);
  assert.match(evidence(history,ex('treadmill')).text,/tiempo/);
  history[0].sets[0].reps=8;history.push(session(3));
  assert.equal(metric().plateau,true);
  history[0].sets[0].note='Calentamiento';
  history[2].sets[0].exerciseId='shoulder-press';
  assert.deepEqual(metric().ids,['case-2']);
  history.splice(1,1);assert.deepEqual(metric().ids,[]);
});

test('B-82 · dos días, paso, esfuerzo, pausa, parcial y prioridad del docente',()=>{
  const history=[session(1),session(2)];
  const load=(step=1,p=plan)=>progression(history,press,p,'facil',step,'fuerza',today);
  assert.equal(load().weight,21);assert.equal(load(2).weight,20);assert.equal(load(0).weight,20);
  assert.ok(load(1,{...plan,id:'asignada-demo-1'}).review);
  assert.equal(progression(history,press,plan,'dificil',1,'fuerza',today).weight,19);
  history.pop();assert.equal(load().weight,20);
  history[0].partial=true;assert.ok(load().review);
  history[0]=session(16);assert.ok(load().review);
});
test('B-83 · solo pendientes, tiempo insuficiente y equipo incompatible',()=>{
  const r=createInitialState().routines[0];
  const active=buildWorkout(r,'demo');
  active.sets[0].completed=true;active.sets[0].note='marca privada';
  const adapted=adapt(r,active,25,'dumbbells','baja');
  assert.ok(typeof adapted!=='string'&&adapted.minutes<=25);
  assert.ok(adapted.routine.exercises.every(e=>available(ex(e.exerciseId),'dumbbells')));
  const next=adaptWorkout(active,adapted.routine);
  assert.deepEqual(next?.sets.filter(s=>s.completed),[active.sets[0]]);
  assert.equal(typeof adapt(r,null,1,'all','normal'),'string');
  assert.equal(typeof adapt(r,null,25,'all','molestia'),'string');
  const treadmill={exerciseId:'treadmill',sets:1,weight:0,reps:0,restSeconds:0,durationSeconds:120};
  assert.equal(typeof adapt({...r,exercises:[treadmill]},null,25,'body','normal'),'string');
});
test('B-85 · período ART, cambio de calendario, corrección, parcial y privacidad',()=>{
  assert.equal(artDate('2026-01-06T02:59:00Z'),'2026-01-05');
  const s=createInitialState();s.weeklyPlan=[plan.id,plan.id,null,null,null,null,null];
  assert.equal(weekly(s,today,[]).completed,0);
  s.history=[session(4),session(3),session(2)];s.history[1].partial=true;
  const f=[{date:today,workoutId:'case-3',effort:'dificil' as const}];
  const report=()=>weekly(s,today,f);
  assert.equal(report().completed,1);assert.equal(report().partial,1);
  assert.equal(report().sessions.length,3);assert.ok(report().difficult);
  s.history[1].partial=false;assert.equal(report().completed,2);
  s.schedule=[{id:'test',date:'2026-01-05',routineId:null}];assert.equal(report().completed,1);
  assert.equal(weekly(s,today,f,new Set()).feedback.length,0);
});
test('B-87 · límites de ejercicio, paso, vigencia, versión y revocación',()=>{
  const p:Policy={mode:'auto',routineId:plan.id,exerciseId:press.id,min:19,max:21,step:1,until:today,version:2};
  const change={exerciseId:press.id,routineId:plan.id,before:20,after:21,version:2};
  assert.ok(allowed(p,change,today));
  for(const diff of [{exerciseId:'other'},{version:1},{after:22},{after:20.5},{routineId:'other'}])
    assert.equal(allowed(p,{...change,...diff},today),false);
  assert.equal(allowed(p,change,shift(today,1)),false);
  assert.equal(allowed({...p,mode:'suggest'},change,today),false);
});
test('B-88 · microbenchmark de interpretación local v1 sin red ni persistencia',()=>{
  const input=['3 series de 10, 20 kg totales en todas','Cinta 5 minutos','Hice pre banca con 20 kilos máximo','¿Cómo vengo?'];
  const samples=Array.from({length:200},(_,i)=>{
    const text=input[i%input.length],start=performance.now();
    prepareBatch(text,press)??coachTurn(text,seedExercises,{focus:press});
    return performance.now()-start;
  }).sort((a,b)=>a-b);
  console.log('Coach local n=200 p50='+samples[99].toFixed(3)+'ms p95='+samples[189].toFixed(3)+'ms');
});
