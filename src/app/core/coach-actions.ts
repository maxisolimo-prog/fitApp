import type { Exercise, Routine, Workout, WorkoutSet } from './models';
import { seedExercises } from './seed';
import { buildWorkout, estimateRoutineMinutes, validSetValues, validateRoutine, validateWorkout } from './workout-utils';
import { normalizeProgressNumbers } from './progress-speech-numbers';
import { normalizeSearch } from './routine-library';
import { units, num, type Effort } from './coach-engine';

export interface Batch {id:string;exerciseId:string;reps:number[];weight?:number;seconds?:number;warm?:boolean;date:string;session:string}
export interface Adaptation {routine:Routine;minutes:number;before:string;after:string}
export type Equipment='all'|'dumbbells'|'body';
export const title=(id:string)=>seedExercises.find(e=>e.id===id)?.name??'Ejercicio';
export const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
export function normalize(raw:string){return normalizeProgressNumbers(normalizeSearch(raw).replace(/[.!]+$/,'').replace(/\s+/g,' '));}
export function resolveExercise(text:string){
  const names=seedExercises.map(e=>({e,name:normalizeSearch(e.name)})).sort((a,b)=>b.name.length-a.name.length);
  return names.find(x=>text.includes(x.name))?.e??seedExercises.find(e=>
    (e.id==='bench-press'&&/\b(?:pre|pres|press) (?:de )?banca\b/.test(text))||
    (e.id==='treadmill'&&/\bcinta\b/.test(text))||(e.id==='stair-climber'&&/\bescaladora\b/.test(text)));
}
export function prepareBatch(raw:string,focus?:Exercise):Partial<Batch>|string|undefined {
  const text=normalize(raw);
  if(/[?¿]|^(?:no |si |como |que |cuanto |voy a |quiero saber |puedo |podria )/.test(text))return;
  const match=resolveExercise(text);
  const exercise=match??focus;
  if(!exercise)return;
  if(/\b(?:ayer|anteayer|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b|\d+\/\d+/.test(text)){
    return '¿Querés cargarlo en la sesión de hoy? Repetí el registro sin la fecha si es para hoy. No modifiqué otra fecha.';
  }
  if(exercise.tracking==='duration'){
    const d=text.match(/(\d+)\s*(minutos?|min|segundos?|s)\b(?: y (\d+) segundos?)?/);
    if(!d||(!match&&!/^\d/.test(text)))return;
    const seconds=Number(d[1])*(d[2].startsWith('m')?60:1)+Number(d[3]??0);
    return seconds>0&&seconds<=36000?{exerciseId:exercise.id,seconds,reps:[0],weight:0}:'Indicá una duración entre 1 segundo y 600 minutos.';
  }
  const many=text.match(/\b(\d+)\s*(?:series? de |x\s*)(\d+)(?: (?:reps|repeticiones))?(?=,? (?:con |\d+(?:[.,]\d+)?\s*(?:kg|kilos?)|en todas|$)|$)/);
  const kg=text.match(/(\d+(?:[.,]\d+)?)\s*(?:kg|kilos?|kilogramos?)\b/);
  if(!many&&!kg)return;
  if((text.match(/\d+\s*(?:kg|kilos?)\b/g)??[]).length>1)return 'Hay varias cargas. Decime las series de una carga por vez.';
  if(!match&&!many&&!/^\d+(?:[.,]\d+)?\s*(?:kg|kilos?)\s+(?:total|por mancuerna)/.test(text))return;
  if(kg&&/mancuerna/i.test(exercise.equipment)&&/\b(?:totales|en total|ambas|las dos)\b/.test(text))return '¿Cuántos kg usaste por mancuerna? Necesito la carga de una sola.';
  if(kg&&/barra/i.test(exercise.equipment)&&/\b(?:discos|por lado|sin contar la barra|sin la barra|sin barra)\b/.test(text))return 'Indicá el total en kg, incluida la barra. No voy a suponer cuánto pesa.';
  if(!many)return;
  if(!match&&!/^\d+\s*(?:series?|x)/.test(text))return '¿Qué ejercicio hiciste? Usá el nombre de la Biblioteca para esta carga.';
  const count=Number(many[1]),reps=Number(many[2]),weight=kg?Number(kg[1].replace(',','.')):undefined;
  if(count<1||count>30||!validSetValues(reps,weight??0))return 'Revisá la cantidad de series, repeticiones y carga.';
  return {exerciseId:exercise.id,reps:Array(count).fill(reps),weight,warm:/calentamiento/.test(text)};
}

export function batchLabel(batch:Batch,session:string){
  const ex=seedExercises.find(e=>e.id===batch.exerciseId)!;
  const detail=batch.seconds?batch.seconds+' s':batch.reps.join(' · ')+' rep con '+num(batch.weight??0)+' '+units(ex);
  return [batch.date,session,ex.name,batch.reps.length===1?'1 serie':batch.reps.length+' series',detail,batch.warm?'Calentamiento':''].filter(Boolean).join(' · ');
}
export function operationBase(active:Workout|null){
  return JSON.stringify(active?[active.id,active.sets.map(s=>[s.exerciseId,s.setNumber,s.weight,s.reps,s.durationSeconds,s.completed,s.completedAt])]:null);
}
export function available(ex:Exercise,equipment:Equipment){
  return equipment==='all'||ex.equipment==='Peso corporal'||(equipment==='dumbbells'&&/mancuerna/i.test(ex.equipment));
}
export function describe(r:Routine){
  return r.exercises.map(e=>title(e.exerciseId)+' '+e.sets+' × '+(e.durationSeconds?e.durationSeconds+' s':e.reps+' rep')+(e.weight?' · '+e.weight+' kg':'')+' · descanso '+e.restSeconds+' s').join('\n');
}
export function adapt(r:Routine,active:Workout|null,minutes:number,equipment:Equipment,effort:Effort):Adaptation|string {
  if(!Number.isInteger(minutes)||minutes<1||minutes>600)return 'Indicá los minutos disponibles.';
  if(effort==='molestia')return 'No apliqué ajustes. Revisá la molestia con un profesional antes de continuar.';
  const used=new Set<string>();
  const exercises:Routine['exercises']=[];
  let time=minutes*60;
  const source=active?[...new Set(active.sets.filter(s=>!s.completed).map(s=>s.exerciseId))].map(id=>{
    const sets=active.sets.filter(s=>s.exerciseId===id&&!s.completed),s=sets[0];
    return {exerciseId:id,sets:sets.length,reps:s.reps,weight:s.weight,durationSeconds:s.durationSeconds,restSeconds:r.exercises.find(e=>e.exerciseId===id)?.restSeconds??60};
  }):r.exercises;
  for(const entry of source){
    const ex=seedExercises.find(e=>e.id===entry.exerciseId);
    if(!ex)continue;
    const target=available(ex,equipment)?ex:seedExercises.find(e=>e.movement===ex.movement&&e.tracking===ex.tracking&&available(e,equipment)&&!used.has(e.id)&&!source.some(x=>x.exerciseId===e.id));
    if(!target||used.has(target.id))continue;
    const seconds=(entry.durationSeconds??45)+entry.restSeconds;
    const sets=Math.min(Math.max(1,entry.sets-(['baja','dificil'].includes(effort)?1:0)),Math.floor((time-60)/seconds));
    if(sets<1)continue;
    time-=60+sets*seconds;
    used.add(target.id);
    exercises.push({...entry,sets,exerciseId:target.id,weight:target===ex?entry.weight:0});
  }
  const routine=validateRoutine({...r,exercises,duration:estimateRoutineMinutes({exercises})});
  if(!routine||!exercises.length)return 'No hay una combinación compatible con ese tiempo y equipo. Probá con más minutos o elegí otro equipo.';
  return {routine,before:describe({...r,exercises:source}),after:describe(routine),minutes:Math.ceil((minutes*60-time)/60)};
}
export function adaptWorkout(active:Workout|null,routine:Routine):Workout|null {
  if(!active)return buildWorkout(routine,'workout-'+token());
  const done=active.sets.filter(s=>s.completed);
  const next:WorkoutSet[]=[...done];
  for(const e of routine.exercises){
    const pending=active.sets.filter(s=>!s.completed&&s.exerciseId===e.exerciseId);
    let n=Math.max(0,...done.filter(s=>s.exerciseId===e.exerciseId).map(s=>s.setNumber));
    for(let i=0;i<e.sets;i++){
      const previous=pending[i];
      next.push({...previous,exerciseId:e.exerciseId,exerciseName:title(e.exerciseId),setNumber:++n,reps:e.reps,weight:e.weight,
        completed:false,...(e.durationSeconds?{durationSeconds:e.durationSeconds}:{})});
    }
  }
  return validateWorkout({...active,sets:next},true);
}