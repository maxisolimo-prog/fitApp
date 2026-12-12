import {Component,inject,output} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {WorkoutStore} from '../core/workout-store';
import {SyncService} from '../core/sync.service';
import {adapt,adaptWorkout,available,describe,normalize,resolveExercise,title,token,type Equipment} from '../core/coach-actions';
import {artDate,evidence,planFor,progression,units,weekly,type Feedback,type Effort} from '../core/coach-engine';
import {estimateRoutineMinutes,validateRoutine} from '../core/workout-utils';
import type {Exercise,Routine,Workout} from '../core/models';

const days=['lunes','martes','miercoles','jueves','viernes','sabado','domingo'];
type Patch=Parameters<WorkoutStore['coachChange']>[0];
type Proposal={id:string;kind:'today'|'future'|'week'|'program';routine?:Routine;week?:(string|null)[];before:string;detail:string;base:string;date:string;source:string};
export const deskHeaders={'Content-Type':'application/json','X-FitBox-Brand':'fitapp'};

@Component({
 selector:'app-coach-plans',standalone:true,imports:[FormsModule],
 templateUrl:'./coach-plans.component.html',
 styles:'.tools{display:flex;flex-wrap:wrap;gap:8px}.tools button{white-space:normal}.panel{display:grid;gap:12px;margin-top:12px}.fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,155px),1fr));gap:10px}.fields>*{min-width:0}.fields select,.fields input{max-width:100%;min-width:0}.compare{white-space:pre-line;overflow-wrap:anywhere;font-size:14px}.card{padding:14px}.panel p{margin:0}summary{min-height:44px;cursor:pointer;padding:10px 0;font-weight:600}button{min-height:44px}h2{font-size:19px}.panel .link{text-align:left}.muted{font-size:14px} .tools .btn{padding-inline:12px}'
})
export class CoachPlansComponent{
 readonly store=inject(WorkoutStore);
 readonly sync=inject(SyncService);
 changed=output<void>();
 session=output<Workout>();
 notify=output<string>();
 readonly days=days;
 readonly title=title;
 readonly units=units;
 readonly today=()=>artDate(new Date().toISOString());
 tab='';
 minutes=25;
 equipment:Equipment='all';
 effort:Effort='normal';
 scope:'today'|'future'='today';
 feedback:Feedback[]=[];
 proposal?:Proposal;
 log:{date:string;reason:string;state:string;id:string;detail:string}[]=[];
 routineId=this.store.activeWorkout()?.routineId??planFor(this.store.snapshot(),this.today())??this.store.routines()[0]?.id??'';
 exerciseId=this.store.history()[0]?.sets[0]?.exerciseId??'bench-press';
 step=0;
 reason='';
 weeks=4;
 day=0;
 week=[...this.store.weeklyPlan()];
 oldId='';
 newId='';
 status='';
 needsFeedback=false;
 private undo?:{before:Patch;base:string};
 get current(){return this.store.routines().find(x=>x.id===this.routineId);}
 get selected(){return this.store.exercises().find(e=>e.id===this.exerciseId)??this.store.exercises()[0];}
 get report(){return weekly(this.store.snapshot(),this.today(),this.feedback);}
 get metric(){return evidence(this.store.history(),this.selected);}
 get load(){return progression(this.store.history(),this.selected,this.current,this.effort,this.step,this.store.profile().focus,this.today());}
 get weeklyExercise(){
   const first=this.report.sessions.map(x=>this.store.history().find(w=>w.id===x.id)).find(Boolean);
   const ex=this.store.exercises().find(e=>e.id===first?.sets.find(s=>s.completed&&!s.durationSeconds)?.exerciseId);
   return ex?evidence(this.store.history().filter(w=>w.finishedAt&&artDate(w.finishedAt!)<=this.report.until),ex):null;
 }
 get canUndo(){return !!this.undo;}
 toggle(name:string){this.tab=this.tab===name?'':name;this.status='';if(name==='week')this.week=[...this.store.weeklyPlan()];}
 open(id:string){const w=this.store.history().find(w=>w.id===id);if(w)this.session.emit(w);}
 get memory(){return {proposal:this.proposal,feedback:this.feedback,needsFeedback:this.needsFeedback,week:this.week,weeks:this.weeks,log:this.log,tab:this.tab,routineId:this.routineId,exerciseId:this.exerciseId,effort:this.effort,minutes:this.minutes,equipment:this.equipment,scope:this.scope,step:this.step};}
 restore(value:any){
   this.proposal=undefined;this.tab='';
   if(!value||typeof value!=='object')return;
   this.needsFeedback=value.needsFeedback===true;
   if(Array.isArray(value.week)&&value.week.length===7&&value.week.every((v:unknown)=>v===null||typeof v==='string'))this.week=value.week;
   if(Number.isInteger(value.weeks))this.weeks=value.weeks;
   if(value.proposal&&typeof value.proposal.base==='string'&&(!value.proposal.routine||validateRoutine(value.proposal.routine))&&(!value.proposal.week||Array.isArray(value.proposal.week)))this.proposal=value.proposal;
   if(Array.isArray(value.feedback))this.feedback=value.feedback.slice(0,60);
   if(Array.isArray(value.log))this.log=value.log.slice(0,20);
   for(const key of ['routineId','exerciseId','equipment','scope','minutes','step','tab','effort'] as const)
     if(typeof value[key]===typeof this[key])Object.assign(this,{[key]:value[key]});
 }
 setFeedback(){
   const workout=this.store.activeWorkout()??this.store.history()[0];
   if(!workout){this.status='Tu respuesta se usa para la propuesta de hoy. Abrí una sesión para asociarla.';return;}
   const item={date:this.today(),effort:this.effort,workoutId:workout.id,minutes:this.minutes};
   this.feedback=[item,...this.feedback.filter(f=>f.workoutId!==workout.id)].slice(0,60);
   this.status='Percepción guardada en este dispositivo.';this.needsFeedback=true;this.changed.emit();void this.sendFeedback();
 }
 async sendFeedback(){
   if(!this.sync.account()||!this.needsFeedback||!this.feedback[0])return;
   const item=this.feedback[0];
   try{
     await this.sync.syncNow();
     const res=await fetch('/api/coach/desk/feedback',{method:'POST',headers:deskHeaders,body:JSON.stringify(item)});
     if(!res.ok)throw Error();
     if(this.feedback[0]===item){this.needsFeedback=false;this.status='Percepción sincronizada.';this.changed.emit();}
   }catch{this.status='Percepción pendiente de sincronizar.';}
 }
 route(raw:string,focus?:Exercise){
   const text=normalize(raw);
   if(/(dolor|me duele|molestia|lesion)/.test(text)){
     this.effort='molestia';this.proposal=undefined;this.tab='adapt';
     return 'Dejé los cambios en pausa. Consultá a un profesional y revisá el plan con tu profe.';
   }
   if(/informe semanal|reporte semanal|como (?:voy|vengo) esta semana|resumen semanal|como (?:fue|estuvo) mi semana|como me fue esta semana|balance de (?:la|mi) semana/.test(text)){
     this.tab='report';const r=this.report;
     const plan=r.planned.length?'Completaste '+r.completed+' de '+r.planned.length+' días del plan. ':'';
     return 'Esta semana registraste '+r.sessions.length+(r.sessions.length===1?' sesión. ':' sesiones. ')+plan+r.next;
   }
   if(/me costo (mas|mucho)|poca energia|muy dificil|muy facil/.test(text)){
     this.effort=text.includes('energia')?'baja':text.includes('facil')?'facil':'dificil';this.tab='adapt';
     return 'Tomé tu percepción para la propuesta. Podés guardarla en la sesión o cambiarla.';
   }
   const duration=text.match(/(?:tengo|dispongo de|solo tengo) (\d+) min/);
   if(duration){
     this.minutes=Number(duration[1]);this.equipment=text.includes('mancuerna')?'dumbbells':/sin equipo|sin material/.test(text)?'body':'all';
     this.tab='adapt';this.scope='today';this.prepare();return this.status||'Revisá la propuesta antes de aplicarla.';
   }
   if(/(?:cambia|reemplaza|modifica|edita)/.test(text)){
     const day=days.findIndex(d=>text.includes(d));
     if(day>=0){
       this.day=day;this.routineId=this.store.weeklyPlan()[day]??'';
       this.tab='replace';this.oldId='';this.newId='';
       if(!this.current)return 'Ese día no tiene rutina fija. Elegí la que querés editar.';
       return 'Encontré «'+this.current.name+'». ¿Qué ejercicio querés cambiar y por cuál?';
     }
   }
   if(/(?:pasa|cambia|baja|reduci).*a \d dias/.test(text)){
     this.tab='week';this.week=[...this.store.weeklyPlan()];return 'Elegí qué días querés conservar y revisá la distribución antes de confirmar.';
   }
   if(/cuanto (?:cargo|subo|deberia cargar|peso (?:uso|le pongo|levanto))|proxima carga|que carga|cuantas repeticiones|que peso uso|progresion|que peso me recomendas/.test(text)){
     const followUp=/^(?:y )?(?:cuanto (?:cargo|subo|deberia cargar)|que (?:carga|peso uso)|cuantas repeticiones)(?: (?:para )?la proxima(?: vez)?)?$/.test(text.replace(/[¿?]/g,'').trim());
     const ex=resolveExercise(text)??(followUp?focus:undefined);
     if(!ex){this.tab='';return '¿Para qué ejercicio? Por ejemplo, «¿cuánto debería cargar en press de banca?»';}
     this.tab='load';
     this.exerciseId=ex.id;
     const options=this.store.routines().filter(r=>r.exercises.some(e=>e.exerciseId===ex.id));
     if(!options.some(r=>r.id===this.routineId))this.routineId=options.length===1?options[0].id:'';
     if(!options.length)return ex.name+' · No figura en tus rutinas. '+this.metric.text;
     if(!this.current)return ex.name+' · Elegí la rutina para ver el objetivo correcto. '+this.metric.text;
     return ex.name+' · '+this.current.name+'. '+this.load.reason+' '+this.metric.text;
   }
   if(/record|mi mejor serie|mi volumen|mi fuerza/.test(text)){
     const ex=resolveExercise(text);if(ex)this.exerciseId=ex.id;
     this.tab='stats';return this.metric.text;
   }
   return '';
 }
 version(){
   const active=this.store.activeWorkout();
   const data=JSON.stringify([this.store.routines(),this.store.weeklyPlan(),this.store.program(),active,this.store.history().slice(0,3)]);
   let n=2166136261;
   for(let i=0;i<data.length;i++)n=Math.imul(n^data.charCodeAt(i),16777619);
   return String(n>>>0);
 }
 prepare(){
   this.status='';this.proposal=undefined;
   const current=this.current,active=this.store.activeWorkout();
   const base={id:token(),base:this.version(),date:this.today(),source:this.routineId};
   if(this.effort==='molestia'){this.status='Hay una molestia pendiente de revisión. Se conserva el plan.';return;}
   if(this.tab==='week'||this.tab==='program'){
     if(this.week.some((r,i)=>r!==this.store.weeklyPlan()[i]&&(this.store.weeklyPlan()[i]?.startsWith('asignada-')||r?.startsWith('asignada-')))){this.status='Pedí la revisión de tu profesor para cambiar días asignados.';return;}
     if(this.tab==='program'&&(this.store.program()||this.week.every(x=>!x)||!Number.isInteger(this.weeks)||this.weeks<1||this.weeks>12||this.week.filter(Boolean).length*this.weeks>100)){this.status='Revisá los días y semanas. No se reemplaza un programa activo.';return;}
     const summary=(week:(string|null)[])=>week.map((r,i)=>days[i]+' · '+(this.store.routines().find(x=>x.id===r)?.name??'Descanso')).join('\n');
     this.proposal={...base,kind:this.tab,week:[...this.week],before:summary(this.store.weeklyPlan()),detail:summary(this.week)+(this.tab==='program'?'\n'+this.weeks+' semanas':'')};
     this.changed.emit();return;
   }
   if(!current){this.status='Elegí una rutina guardada.';return;}
   if(current.id.startsWith('asignada-')||active?.routineId.startsWith('asignada-')){
     this.status='Es una asignación. Pedí revisión en Mis entrenadores. El objetivo queda intacto.';return;
   }
   let routine:Routine={...current,exercises:current.exercises.map(x=>({...x}))};
   let before=describe(current),note='',kind:Proposal['kind']='future';
   if(this.tab==='adapt'){
     kind=this.scope;
     if(active&&kind==='today'&&active.routineId!==current.id){this.status='Elegí la rutina de la sesión abierta o cambiá el alcance.';return;}
     const adapted=adapt(routine,kind==='today'?active:null,this.minutes,this.equipment,this.effort);
     if(typeof adapted==='string'){this.status=adapted;return;}
     routine=adapted.routine;before=adapted.before;
     note='Estimación de '+adapted.minutes+' min disponibles de '+this.minutes+'. 45 s por serie de repeticiones, 60 s de preparación y descansos indicados. Esfuerzo informado o valor inicial · '+this.effort+'.';
   }else if(this.tab==='replace'){
     const replacement=this.store.exercises().find(e=>e.id===this.newId);
     const row=routine.exercises.find(e=>e.exerciseId===this.oldId);
     if(!replacement||!row||!available(replacement,this.equipment)||routine.exercises.some(e=>e.exerciseId===this.newId)||!!row.durationSeconds!==(replacement.tracking==='duration')){this.status='Elegí una variante compatible con el equipo y el tipo de registro, sin repetirla.';return;}
     row.exerciseId=replacement.id;row.weight=0;note='Se reinicia la carga del ejercicio reemplazado.';
   }else{
     const target=routine.exercises.find(e=>e.exerciseId===this.exerciseId);
     if(!target||this.load.review||target.durationSeconds){this.status='Elegí un ejercicio de la rutina que admita ajustes, o pedí revisión.';return;}
     target.weight=this.load.weight;note=this.load.rule+' · '+this.load.reason+' '+this.load.dates.join(' · ');
   }
   routine.duration=estimateRoutineMinutes(routine);
   this.proposal={...base,kind,routine,before,detail:note};this.changed.emit();
 }
 decide(accept:boolean){
   const p=this.proposal;if(!p)return;
   if(accept){
     if(p.base!==this.version()||p.date!==this.today()||this.sync.conflict()){this.status='La versión cambió. Prepará de nuevo la propuesta.';return;}
     const original=this.store.routines().find(r=>r.id===p.source);
     let before:Patch,after:Patch;
     if(p.kind==='week'&&p.week){
       if(p.week.some((r,i)=>r!==this.store.weeklyPlan()[i]&&(r?.startsWith('asignada-')||this.store.weeklyPlan()[i]?.startsWith('asignada-')))){this.status='Requiere revisión.';return;}
       before={weeklyPlan:this.store.weeklyPlan()};after={weeklyPlan:p.week};
     }else if(p.kind==='program'&&p.week&&!this.store.program()){
       const weeks=Number(p.detail.match(/(\d+) semanas$/)?.[1]);
       if(!(weeks>=1&&weeks<=12))return;
       before={program:null};after={program:{id:token(),name:'Programa de '+weeks+' semanas',routineIds:Array(weeks).fill(p.week.filter(Boolean)).flat(),position:0,paused:false}};
     }else if(p.routine&&original&&original.id===p.routine.id&&!original.id.startsWith('asignada-')){
       const checked=validateRoutine({...p.routine,duration:estimateRoutineMinutes(p.routine)});
       if(!checked){this.status='Revisá las series, repeticiones y descansos.';return;}
       if(p.kind==='today'){
         const active=this.store.activeWorkout();
         if(active&&active.routineId!==original.id){this.status='Cambió la sesión activa.';return;}
         const next=adaptWorkout(active,checked);if(!next){this.status='No se pudo adaptar sin perder series.';return;}
         before={activeWorkout:active};after={activeWorkout:next};
       }else{
         before={routines:this.store.routines()};after={routines:this.store.routines().map(r=>r.id===original.id?{...checked,custom:true}:r)};
       }
     }else{this.status='Revisá la rutina de origen.';return;}
     if(!this.store.coachChange(after)){this.status=this.store.actionError()??'No se aplicó.';return;}
     this.undo={before,base:this.version()};
   }
   this.log=[{date:this.today(),reason:this.reason.slice(0,140),detail:p.detail+(p.routine?'\n'+describe(p.routine):''),state:accept?'Aplicada':'Rechazada',id:p.id},...this.log].slice(0,20);
   this.reason='';this.proposal=undefined;this.status=accept?'Aplicada. Se conservó el historial.':'Rechazada. Se conservó el plan.';this.changed.emit();
 }
 revert(){
   if(!this.undo)return;
   if(this.undo.base!==this.version()||this.sync.conflict()){this.status='Hubo otra edición. No se puede deshacer automáticamente.';return;}
   if(this.store.coachChange(this.undo.before)){this.undo=undefined;
       const prior=this.log.find(x=>x.state==='Aplicada');
       if(prior)prior.state='Deshecha';
       this.status='Cambio deshecho.';this.changed.emit();}
 }
 duration=estimateRoutineMinutes;
 describe=describe;
}
