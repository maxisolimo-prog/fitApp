import type { Exercise, Routine, Workout, WorkoutSet } from './models';
import { warm } from './coach-engine';
import { normalizeProgressNumbers } from './progress-speech-numbers';
import { normalizeSearch } from './routine-library';
import { localDate, validSetValues } from './workout-utils';

export interface DraftSet {
  exercise: Exercise;
  weight?: number;
  reps?: number;
  needsTotal?: boolean;
  maximum?: boolean;
}
export interface Dialogue {
  draft?: DraftSet;
  focus?: Exercise;
  last?: DraftSet;
}
type Turn =
  | { kind:'draft'; draft:DraftSet }
  | { kind:'confirm'; draft:DraftSet & { reps:number } }
  | { kind:'insight'; exercise?:Exercise; today:boolean }
  | { kind:'cancel' }
  | { kind:'reply'; text:string };

const kg = (n:number) => n.toLocaleString('es-AR',{maximumFractionDigits:3})+' kg';
const number = (value:string) => Number(value.replace(',','.'));
const aliases:Record<string,string[]> = {
  'bench-press':['pre banca','pre de banca','pres banca','pres de banca','press banca','banco plano','banca','banco'],
  'shoulder-press':['press hombros'], 'lat-pulldown':['jalon pecho'],
  'push-up':['flexiones'], 'lateral-raise':['vuelos laterales']
};

export function draftPrompt(draft:DraftSet):string {
  const {exercise,weight,reps,needsTotal,maximum}=draft;
  const name=exercise.name.toLowerCase();
  if(needsTotal) return '¿Cuánto pesaba en total, incluida la barra? Decime el total en kg así no tengo que estimarlo.';
  if(weight===undefined) return '¿Te referís a '+name+'? ¿Cuántos kilos usaste?';
  if(!reps) return '¿Fue '+name+' con '+kg(weight)+(maximum?' como carga más alta de hoy':'')+'? ¿Cuántas repeticiones hiciste con esa carga?';
  return '¿Sumo una serie de '+name+' de '+reps+' '+(reps===1?'repetición':'repeticiones')+' con '+kg(weight)+' a tu sesión?';
}

// Corrections, shorthand and inferred exercises stay read-only until an explicit confirmation.
export function coachTurn(raw:string,exercises:readonly Exercise[],context:Dialogue):Turn|undefined {
  const text=normalizeProgressNumbers(normalizeSearch(raw).replace(/[.!]+$/,'').replace(/\s+/g,' '));
  const {draft,last}=context;
  const names=exercises.flatMap(exercise=>[normalizeSearch(exercise.name),...(aliases[exercise.id]??[])]
    .map(name=>({name,exercise}))).sort((a,b)=>b.name.length-a.name.length);
  const query=text.replace(/[¿?]/g,'').trim();
  const asksToday=/^(?:y )?(?:que (?:me recomendas|hago|entreno|me toca|toca|rutina me toca)|como sigo)(?: para)?(?: hoy)?$/.test(query);
  const question=query.match(/^(?:y )?(?:como (?:voy|vengo|ando|va mi progreso|me fue)|mejore|progrese|como evolucione|cuanto (?:hice|levante|levante la ultima vez|hice la ultima vez)|que me recomendas|mi progreso|como mejore|cual fue mi ultima marca)(?: (?:en|para|con|de) (.+))?$/);
  const followUp=query.match(/^y (?:en|con) (.+)$/);
  if(asksToday || question || followUp) {
    const requested=(question?.[1]??followUp?.[1])?.replace(/^(?:el |la )/,'');
    const match=requested && names.find(x=>x.name===requested);
    if(requested&&!match)return {kind:'reply',text:'¿Qué ejercicio querés comparar? Usá el nombre de la Biblioteca para que encuentre tus series.'};
    return {kind:'insight',today:asksToday,exercise:match?match.exercise:asksToday?undefined:draft?.exercise??context.focus};
  }
  if(/[¿?]/.test(text))return;
  if(draft){
    if(/^(?:no|cancela(?:r)?(?: la carga)?|olvidate|descartar|descarta)$/.test(text))return {kind:'cancel'};
    if(/^(?:si|dale|ok|guarda(?:la)?|confirmo|agrega(?:la)?)$/.test(text)) {
      if(draft.reps && draft.weight!==undefined && !draft.needsTotal)return {kind:'confirm',draft:{...draft,reps:draft.reps}};
      return {kind:'draft',draft};
    }
    if(/^(?:era |eran |fue )?sin (?:contar |incluir )?(?:la )?barra$/.test(text))return {kind:'draft',draft:{...draft,needsTotal:true}};
    const correction=text.match(/^(?:(?:no|si)[, ]+)?(?:(?:era|eran|son|fueron|use|total|en total) )?(\d+(?:[.,]\d+)?)\s*(kg|kilos?|kilogramos?)?(?: en total)?$/);
    const answer=text.match(/^(?:si[, ]+)?(?:hice |fueron |eran )?(\d+)(?: (?:reps?|repeticiones?))?$/);
    let next:DraftSet|undefined;
    if(correction&&(correction[2]||draft.needsTotal||draft.weight===undefined||/^(?:no[, ]+)?(?:era|eran|use|total|en total) /.test(text))){
      next={...draft,weight:number(correction[1]),needsTotal:false};
    }else if(answer && !draft.needsTotal) next={...draft,reps:Number(answer[1])};
    if(next) return validSetValues(next.reps??1,next.weight??0)?{kind:'draft',draft:next}:{kind:'reply',text:'Revisá la cantidad de repeticiones y los kilos. La serie sigue pendiente.'};
  }
  if(!draft && /^otra(?: serie)? igual$/.test(text))return last?{kind:'draft',draft:{...last}}:{kind:'reply',text:'¿Qué ejercicio, carga y repeticiones querés repetir?'};
  const entry=text.replace(/^(?:hoy )?(?:hice |registre |anota |anotame |meti |tire )/,'');
  if(/^(?:press|remo|sentadillas?)(?: |$)/.test(entry)&&!names.some(x=>entry.startsWith(x.name))) {
    const part=entry.split(' ')[0].replace(/^sentadillas$/,'sentadilla');
    const choices=exercises.filter(x=>normalizeSearch(x.name).startsWith(part)).slice(0,3);
    if(choices.length>1)return {kind:'reply',text:'¿Cuál hiciste? '+choices.map(x=>x.name).join(', ')+'. Decime el ejercicio y la carga.'};
  }
  const named=names.find(({name})=>entry===name||entry.startsWith(name+' ')||entry.startsWith(name+','));
  if(!named||named.exercise.tracking==='duration')return;
  const details=entry.slice(named.name.length).replace(/^[, ]+/,'');
  const load=details.match(/^(?:(\d+) (?:reps?|repeticiones?) )?(?:(?:con|a|de|maximo de) )?(\d+(?:[.,]\d+)?)\s*(?:kg|kilos?|kilogramos?)(?: (?:de |como )?maxim[oa])?(?: (?:sin contar la barra|sin la barra))?(?: (?:x |por )?(\d+)(?: reps?| repeticiones)?)?$/);
  if(!load && (details || !aliases[named.exercise.id]?.includes(named.name)))return;
  if(draft)return {kind:'reply',text:'Todavía hay una serie pendiente. Confirmala o escribí «cancelá» antes de empezar otra.'};
  const weight=load?number(load[2]):undefined;
  const reps=load?.[1]??load?.[3];
  if(!validSetValues(reps===undefined?1:Number(reps),weight??0))return {kind:'reply',text:'Revisá la carga y las repeticiones. No guardé la serie.'};
  return {kind:'draft',draft:{exercise:named.exercise,weight,reps:reps?Number(reps):undefined,maximum:details.includes('maxim'),needsTotal:details.includes('sin ')}};
}

interface InsightInput {
  history:readonly Workout[];
  active:Workout|null;
  exercise?:Exercise;
  plan?:Routine;
  hasPlan:boolean;
  today:boolean;
  now?:Date;
}

function showSet(set:WorkoutSet) {
  if(set.durationSeconds!==undefined)return set.durationSeconds+' s';
  return set.reps+' rep'+(set.weight?' con '+kg(set.weight):'');
}

export function trainingInsight(input:InsightInput):string {
  const {active,plan,exercise,today,hasPlan,now=new Date()}=input;
  const history=input.history.filter(w=>w.finishedAt && Date.parse(w.finishedAt)<=now.getTime())
    .sort((a,b)=>Date.parse(b.finishedAt!)-Date.parse(a.finishedAt!));
  const date=(workout:Workout)=>new Date(workout.finishedAt!).toLocaleDateString('es-AR',{day:'numeric',month:'short'});
  const lines:string[]=[];
  const next=active?.sets.find(s=>!s.completed);
  const done=active?.sets.filter(s=>s.completed)??[];
  const finished=history.find(w=>localDate(new Date(w.finishedAt!))===localDate(now));
  if(today){
    if(active)lines.push('Tenés abierta «'+active.routineName+'». '+(next?'La próxima serie pendiente es de '+next.exerciseName+'.':'Revisá las series antes de guardar.'));
    else if(finished)lines.push('Hoy ya guardaste «'+finished.routineName+'». Podés revisar esa sesión en Mi progreso.');
    else if(plan) lines.push('Hoy te toca «'+plan.name+'» según tu calendario.');
    else if(hasPlan)return 'Hoy figura descanso en tu calendario. Podés revisar la próxima rutina en Calendario.';
    else lines.push('Hoy no tenés rutina asignada. Podés armar tu semana en Calendario.');
  }
  const planned=today&&!active&&!finished?plan?.exercises[0]:undefined;
  const focus=exercise?.id??(today?next?.exerciseId??planned?.exerciseId:undefined)??done.at(-1)?.exerciseId??history[0]?.sets.find(s=>s.completed)?.exerciseId;
  if(!focus)return [...lines,'Todavía no tengo series para comparar. Decime el ejercicio que hiciste y con cuántos kilos.'].join(' ');
  const records=history.flatMap(w=>{
    const sets=w.sets.filter(s=>s.completed&&!warm(s)&&s.exerciseId===focus);
    return sets.length?[{w,sets}]:[];
  });
  const recent=records[0];
  const current=done.filter(s=>s.exerciseId===focus);
  const name=exercise?.name??current[0]?.exerciseName??recent?.sets[0].exerciseName??next?.exerciseName;
  if(name)lines.push(name+'.');
  if(planned && !planned.durationSeconds)lines.push('Tu plan indica '+planned.sets+' series de '+planned.reps+' repeticiones.');
  if(current.length)lines.push('En curso, '+current.map(showSet).join(' · ')+'.');
  if(!recent)return [...lines,'Todavía no hay sesiones guardadas de este ejercicio para comparar.'].join(' ');
  const last=recent.sets.at(-1)!;
  lines.push('El '+date(recent.w)+' registraste '+recent.sets.map(showSet).join(' · ')+'.');
  const prior=records.slice(1).find(r=>r.sets.some(s=>s.weight===last.weight && s.durationSeconds===undefined));
  if(prior && last.durationSeconds===undefined){
    const best=(sets:WorkoutSet[])=>Math.max(...sets.filter(s=>s.weight===last.weight&&s.durationSeconds===undefined).map(s=>s.reps));
    const before=best(prior.sets),after=best(recent.sets),diff=after-before;
    lines.push('Tu mejor serie '+(last.weight?'con '+kg(last.weight):'sin carga adicional')+' pasó de '+before+' rep el '+date(prior.w)+' a '+after+' ('+(diff===0?'igual':(diff>0?'+':'')+diff+' rep')+').');
  }else if(records.length===1)lines.push('Es tu primera sesión guardada de este ejercicio.');
  else if(last.durationSeconds===undefined)lines.push('Falta otra sesión con la misma carga para comparar repeticiones.');
  if(!finished && last.durationSeconds===undefined)lines.push('Usá esa serie como referencia y registrá las repeticiones con la misma carga para comparar.');
  return lines.join(' ');
}
