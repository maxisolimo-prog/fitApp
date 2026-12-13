import { seedExercises } from './seed';
import { normalizeProgressNumbers } from './progress-speech-numbers';
import { normalizeSearch } from './routine-library';

const variations = [
  { family:/\bremos?\b/, options:[
    ['seated-row','polea','cable'], ['barbell-row','barra'], ['one-arm-row','mancuerna','mancuernas','una mano']
  ] },
  { family:/\bpress\b/, options:[
    ['bench-press','banca','banco plano'], ['incline-press','inclinado'], ['shoulder-press','hombros','hombro'],
    ['overhead-press','militar'], ['chest-press-machine','maquina'], ['pallof-press','pallof']
  ] },
  { family:/\bsentadillas?\b/, options:[
    ['goblet-squat','goblet','copa'], ['back-squat','barra'], ['bulgarian-split-squat','bulgara','bulgaras']
  ] },
  { family:/\bpeso muerto\b/, options:[
    ['romanian-deadlift','rumano'], ['deadlift','barra','convencional']
  ] },
  { family:/\bcurls?\b/, options:[
    ['biceps-curl','biceps','mancuernas'], ['barbell-curl','barra'], ['hammer-curl','martillo'], ['leg-curl','femoral']
  ] }
];

const plain=(raw:string)=>normalizeSearch(raw).replace(/[¿?¡!.,]/g,' ').replace(/\s+/g,' ').trim();
const exercise=(id:string)=>seedExercises.find(e=>e.id===id)!;

/** The catalog, never the model or the previous set, determines the available variants. */
export function variantQuestion(raw:string){
  const text=plain(raw);
  if(/\b(dolor|duele|molestia|lesion)\b/.test(text))return;
  const group=variations.find(g=>g.family.test(text));
  if(!group)return;
  const choices=group.options.map(([id])=>exercise(id));
  if(choices.some(e=>text.includes(plain(e.name))))return;
  if(group.options.some(([, ...terms])=>terms.some(s=>(' '+text+' ').includes(' '+s+' '))))return;
  return {raw,choices};
}

/** Only a unique answer can resume the original sentence, preserving its numbers and intent. */
export function withVariant(raw:string,answer:string){
  const question=variantQuestion(raw);
  const group=variations.find(g=>g.family.test(plain(raw)));
  if(!group||!question)return;
  // Only attach sets to an explicit log entry. Never turn a history query into a new log.
  const detail=normalizeProgressNumbers(normalizeSearch(answer).replace(/\s+/g,' ').trim())
    .match(/^(.+?)(?:, *| +)(\d+) *(?:series? de |x *|por )(\d+)(?: (?:reps?|repeticiones))?\.?$/);
  let suffix='';
  if(detail){
    const entry=normalizeProgressNumbers(normalizeSearch(raw)).replace(group.family,'@');
    if(!/^(?:hoy )?(?:hice |meti |anota |anotame |registre )?@ (?:con |a )?\d+(?:[.,]\d+)? *(?:kg|kilos?|kilogramos?)\.?$/.test(entry))return;
    suffix=' '+detail[2]+'x'+detail[3];
  }
  const response=plain(detail?.[1]??answer).replace(/^(?:era |fue |la |el )/,'').replace(/^(?:en |con |de )/,'');
  const matches=group.options.filter(([id,...terms])=>plain(exercise(id).name)===response||terms.includes(response));
  if(matches.length!==1)return;
  return normalizeSearch(raw).replace(group.family,exercise(matches[0][0]).name)+suffix;
}
