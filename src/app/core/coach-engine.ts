import type { Exercise, Routine, Workout, WorkoutSet, TrainingFocus } from './models';
import type { FitAppState } from './workout-utils';

export const RULE='fitbox-1';
export type Effort='normal'|'facil'|'dificil'|'molestia'|'baja';
export interface Feedback {date:string; workoutId:string; effort:Effort; minutes?:number}
export interface Policy {
  mode:'suggest'|'review'|'auto'; exerciseId:string; routineId:string;
  min:number; max:number; step:number; until:string; version:number;
}
export function allowed(p:Policy,change:{exerciseId:string;routineId:string;before:number;after:number;version:number},today:string) {
  return p.mode==='auto' && p.version===change.version && p.until>=today &&
    p.exerciseId===change.exerciseId && p.routineId===change.routineId &&
    Number.isFinite(change.before) && Number.isFinite(change.after) && change.before>=p.min && change.before<=p.max &&
    change.after>=p.min && change.after<=p.max && p.step>0 &&
    Math.abs(Math.abs(change.after-change.before)-p.step)<1e-9;
}

export const artDate=(iso:string)=>new Date(Date.parse(iso)-10800000).toISOString().slice(0,10);
export const shift=(date:string,n:number)=>new Date(Date.parse(date+'T12:00Z')+n*86400000).toISOString().slice(0,10);
export const weekday=(date:string)=>(new Date(date+'T12:00Z').getUTCDay()+6)%7;
export function planFor(state:FitAppState,date:string) {
  const explicit=state.schedule.find(x=>x.date===date);
  const week=state.previousWeeks?.find(x=>date<x.until)?.plan??state.weeklyPlan;
  return explicit?explicit.routineId:week[weekday(date)];
}
export const warm=(s:WorkoutSet)=>/^\s*(?:#?calentamiento|entrada en calor|aproximaci[oó]n|warmup)\b/i.test(s.note??'');
export const num=(n:number)=>n.toLocaleString('es-AR',{maximumFractionDigits:2});
export function units(ex:Exercise){
  if(ex.id==='assisted-pull-up')return 'kg de asistencia';
  if(/mancuerna/i.test(ex.equipment))return 'kg por mancuerna';
  if(/barra/i.test(ex.equipment))return 'kg totales con barra';
  if(/peso corporal|paralelas|banco/i.test(ex.equipment))return 'kg de lastre';
  return 'kg';
}
export function comparable(history:Workout[],exerciseId:string,now=Date.now()){
  return history.filter(w=>w.finishedAt && Date.parse(w.finishedAt)<=now)
    .map(w=>({id:w.id,date:artDate(w.finishedAt!),stamp:w.finishedAt!,partial:!!w.partial,
      sets:w.sets.filter(s=>s.completed && s.exerciseId===exerciseId && !warm(s) && !s.durationSeconds && s.reps>0)
        .map(s=>({weight:s.weight,reps:s.reps}))}))
    .filter(x=>x.sets.length).sort((a,b)=>b.stamp.localeCompare(a.stamp));
}

export function evidence(history:Workout[],ex:Exercise,now=Date.now()){
  const records=comparable(history,ex.id,now);
  const latest=records[0];
  if(!latest)return {text:ex.tracking==='duration'?'Los ejercicios por tiempo se comparan en minutos, sin volumen en kg.':'Todavía faltan series efectivas guardadas de esta variante.',ids:[],plateau:false};
  const assisted=ex.id==='assisted-pull-up';
  const best=latest.sets.reduce((a,b)=>a.weight===b.weight?(a.reps>=b.reps?a:b):((assisted?a.weight<b.weight:a.weight>b.weight)?a:b));
  const previous=records.slice(1).find(r=>r.sets.some(s=>s.weight===best.weight));
  const amount=(weight:number)=>num(weight)+' '+units(ex);
  const lines=[ex.name+' · '+latest.date, 'Carga utilizada y mejor serie por carga, '+amount(best.weight)+' × '+best.reps+'.'];
  const ids=[latest.id];
  if(!assisted && best.weight>0){
    const volume=latest.sets.reduce((sum,s)=>sum+s.reps*s.weight,0);
    lines.push('Volumen registrado '+num(volume)+' kg'+(/mancuerna/i.test(ex.equipment)?' por mancuerna':'')+'. El volumen por sí solo no mide fuerza.');
    const record=records.flatMap(r=>r.sets.filter(s=>s.reps===best.reps).map(s=>({...s,date:r.date,id:r.id}))).reduce((a,b)=>a.weight>b.weight?a:b);
    lines.push('Máxima carga registrada para '+best.reps+' rep, '+amount(record.weight)+' el '+record.date+'.');
    ids.push(record.id);
  }
  const recent=records.slice(0,3);
  const plateau=recent.length===3 && new Set(recent.map(r=>r.date)).size===3 && recent.every(r=>!r.partial &&
    Math.max(...r.sets.filter(s=>s.weight===best.weight).map(s=>s.reps))===best.reps);
  if(previous){
    const reps=Math.max(...previous.sets.filter(s=>s.weight===best.weight).map(s=>s.reps));
    lines.push('A igual carga, '+reps+' rep el '+previous.date+' y '+best.reps+' el '+latest.date+' ('+(best.reps>reps?'+':'')+(best.reps-reps)+').');
    ids.push(previous.id);
  }else lines.push('Falta otra sesión con la misma carga para comparar.');
  if(plateau)ids.push(recent[2].id);
  return {text:lines.join('\n'),ids:[...new Set(ids)],plateau};
}

export function progression(history:Workout[],ex:Exercise,plan:Routine|undefined,effort:Effort|undefined,step:number,focus:TrainingFocus,today:string){
  const records=comparable(history,ex.id);
  const last=records[0],target=plan?.exercises.find(e=>e.exerciseId===ex.id);
  const load=target?.weight??last?.sets[0].weight??0;
  const reps=target?.reps??last?.sets[0].reps??0;
  const explicit=plan?.id.startsWith('asignada-') && !!target;
  const result=(weight:number,reason:string,review=false)=>({weight,reps,load,review,explicit:!!explicit,rule:RULE,reason,
    dates:records.slice(0,2).map(r=>r.date),ids:records.slice(0,2).map(r=>r.id)});
  if(effort==='molestia')return result(load,'Hay una molestia informada. Dejá el ajuste en revisión.',true);
  if(explicit)return result(load,'Se mantiene el objetivo indicado por tu profe. Cualquier ajuste requiere su autorización.',true);
  if(!last||!reps||!load||ex.id==='assisted-pull-up'||ex.tracking==='duration')return result(load,'Faltan series comparables con carga externa para proponer un cambio.');
  if(last.partial||last.date<shift(today,-14))return result(load,'La sesión fue parcial o pasaron más de 14 días. Revisá la carga antes de cambiarla.',true);
  if(![0.5,1,1.25,2,2.5,5].includes(step))return result(load,'Indicá un incremento disponible en tu equipo.');
  if(effort==='baja'||effort==='dificil')return load>step?result(load-step,'Informaste dificultad o energía baja. Propuesta de un paso menos para revisar.'):result(load,'No hay un paso inferior válido.');
  const ready=records.length>=2&&last.date!==records[1].date&&records.slice(0,2).every(r=>!r.partial&&r.date>=shift(today,-14)
    && r.sets.length>=(target?.sets??1)&&r.sets.every(s=>s.weight===load&&s.reps>=reps));
  if(ready && effort==='facil' && (focus==='fuerza'||focus==='musculo') && step<=load*0.05 && load+step<=2000)
    return result(load+step,'Cumpliste el objetivo en dos fechas e informaste que fue fácil. Se propone un solo incremento disponible.');
  return result(load,'Mantener la referencia. Para revisar un aumento faltan dos fechas comparables, esfuerzo fácil, objetivo de fuerza o músculo e incremento de hasta 5 %.');
}

export function weekly(state:FitAppState,today:string,feedback:Feedback[],allowedIds?:Set<string>){
  const from=shift(today,-weekday(today)),until=shift(from,6);
  const dates=Array.from({length:7},(_,i)=>shift(from,i));
  const planned=dates.flatMap(date=>{
    const id=planFor(state,date);
    return id&&(!allowedIds||allowedIds.has(id))?[{date,id}]:[];
  });
  const sessions=state.history.filter(w=>w.finishedAt && Date.parse(w.finishedAt)<=Date.now() &&
    (!allowedIds||allowedIds.has(w.routineId)) && dates.includes(artDate(w.finishedAt!)) && artDate(w.finishedAt!)<=today)
    .map(w=>({date:artDate(w.finishedAt!),id:w.id,routineId:w.routineId,partial:!!w.partial}));
  const completed=planned.filter(p=>sessions.some(s=>s.routineId===p.id&&s.date===p.date&&!s.partial)).length;
  const partial=sessions.filter(w=>w.partial).length;
  const feedbackThisWeek=feedback.filter(f=>f.date>=from && f.date<=today && sessions.some(w=>w.id===f.workoutId));
  const difficult=feedbackThisWeek.some(f=>['dificil','baja','molestia'].includes(f.effort));
  const next=difficult?'Revisar el esfuerzo informado con el profesor.':!sessions.length?'Sin registros esta semana. Revisar el calendario o cargar una sesión.':partial?'Revisar las sesiones parciales y el tiempo disponible.':'Continuar con el calendario y comparar la próxima sesión.';
  return {from,until,planned,completed,sessions,partial,feedback:feedbackThisWeek,next,difficult};
}
