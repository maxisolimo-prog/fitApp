import {Component,inject,input,signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {SyncService} from '../core/sync.service';
import type {TrainingTeam} from '../core/training-team';
import {artDate,shift,type Policy,type weekly} from '../core/coach-engine';
import {title,token} from '../core/coach-actions';

interface Metric {timed:boolean;routineId:string;exerciseId:string;weight:number;text:string}
interface Review {
  id:string;version:number;revision:number;state:string;
  proposal:{policyVersion:number;automatic?:boolean;evidence?:{date:string;partial:boolean;sets:{weight:number;reps:number}[]}[];exerciseId:string;routineId:string;before:number;after:number;rule:string;reason:string;dates:string[]};
  audit:{actor:number;at:string;action:string;after:number}[];
}
interface Group {
  student:number;trainer:number;revision:number;report:ReturnType<typeof weekly>;alerts:string[];
  metrics:Metric[];reviews:Review[];plans:{id:string;name:string}[];policies:Policy[];
}
const headers={'Content-Type':'application/json','X-FitBox-Brand':'fitapp'};
@Component({
 selector:'app-coach-board',imports:[FormsModule],
 template:`
 <details class="card" #board (toggle)="board.open && load()">
  <summary>Revisión del coach · {{teacher()?'Mis alumnos':'Mis entrenadores'}}</summary>
  <div class="stack">
   <p class="muted">Solo planes asignados y aceptados en este vínculo. Los cambios de carga afectan próximas sesiones.</p>
   <button class="btn btn-secondary" [disabled]="busy()" (click)="load()">Actualizar bandeja</button>
   @if(status()){<p role="status">{{status()}}</p>}
   @if(!busy()&&!groups().length){<p>Todavía no hay planes vinculados para revisar.</p>}
   @if(teacher()&&groups().length>1){
    <details><summary>Comparar cumplimiento semanal</summary>
     @for(g of groups();track g.student){
       <p>{{person(g)}} · {{g.report.completed}} de {{g.report.planned.length}} completos · {{g.report.partial}} parciales</p>
     }
    </details>
   }
   @for(g of groups();track g.student+'-'+g.trainer){
    <details><summary>{{person(g)}} · {{g.alerts.length}} señales · {{pending(g)}} pendientes</summary>
     <div class="stack">
      <p>{{g.report.from}} al {{g.report.until}} · Hora argentina</p>
      <p>{{g.report.completed}} de {{g.report.planned.length}} días completos · {{g.report.partial}} parciales</p>
      @for(a of g.alerts;track a){<strong>{{a}}</strong>}
      <p>{{g.report.next}}</p>
      @for(s of g.report.sessions;track s.id){<small>{{s.date}} · {{s.partial?'Parcial':'Completa'}} · {{plan(g,s.routineId)}}</small>}
      @for(f of g.report.feedback;track f.workoutId){<small>Percepción del {{f.date}} · {{f.effort}}</small>}
      <button class="btn btn-secondary" (click)="select(g)">Consultar o proponer ajuste</button>
      @if(selected===g){
        <label class="field">Consultar sobre este plan<select [(ngModel)]="question"><option value="sets">¿Cómo vienen sus marcas?</option><option value="week">¿Qué falta esta semana?</option></select></label>
        @if(question==='week'){<p>{{g.report.next}}</p>}
        <label class="field">Plan y ejercicio<select [(ngModel)]="metric" (ngModelChange)="settings(g)">
          @for(m of g.metrics;track m){<option [ngValue]="m">{{plan(g,m.routineId)}} · {{title(m.exerciseId)}}</option>}
        </select></label>
        @if(metric;as m){
          @if(question==='sets'){<p class="fact">{{m.text}}</p>}
          @if(!m.timed){
          <label class="field">Carga propuesta en kg · actual {{m.weight}}<input type="number" min="0" max="2000" [(ngModel)]="after"></label>
          <button class="btn btn-primary" [disabled]="busy()||after===m.weight" (click)="decide(g,'propose')">{{teacher()?'Proponer al alumno':automatic&&mode==='auto'?'Aplicar si cumple los límites o pedir revisión':'Pedir revisión al profesor'}}</button>
          @if(teacher()){
            <details>
              <summary>Permisos de ajuste de carga</summary>
              <p>Estos permisos se aplican solo a {{title(m.exerciseId)}} en este plan. Cada ejercicio empieza en modo de sugerencias.</p>
              @if(!automatic){<p>Aplicación automática deshabilitada hasta la revisión profesional y el piloto.</p>}
              <div class="fields">
                <label class="field">Modo<select [(ngModel)]="mode"><option value="suggest">Solo sugerir</option><option value="review">Revisión del profesor</option><option value="auto" [disabled]="!automatic">Ajustes permitidos</option></select></label>
                <label class="field">Mínimo (kg)<input type="number" min="0" [(ngModel)]="min"></label>
                <label class="field">Máximo (kg)<input type="number" min="0" [(ngModel)]="max"></label>
                <label class="field">Paso máximo (kg)<select [(ngModel)]="step">@for(n of [0.5,1,1.25,2,2.5,5];track n){<option [ngValue]="n">{{n}}</option>}</select></label>
                <label class="field">Hasta (máximo 90 días)<input type="date" [(ngModel)]="until"></label>
              </div>
              <div class="actions">
                <button class="btn btn-secondary" [disabled]="busy()" (click)="decide(g,'policy')">Guardar permisos</button>
                <button class="link" [disabled]="busy()" (click)="mode='suggest';until=today;decide(g,'policy')">Revocar permisos</button>
              </div>
            </details>
          }
          }
        }
      }
      @for(r of g.reviews;track r.id){
        <article class="stack">
          <strong>{{title(r.proposal.exerciseId)}} · {{r.proposal.before}} → {{r.proposal.after}} kg</strong>
          <small>{{plan(g,r.proposal.routineId)}} · {{r.proposal.rule}} · {{r.proposal.reason}} {{r.proposal.dates.join(' · ')}}</small>
          <p>{{states[r.state]}} {{r.proposal.automatic?'· Por permiso del profesor':''}}</p>
          @if(r.proposal.evidence?.length){
            <details><summary>Ver series utilizadas</summary>
              @for(row of r.proposal.evidence;track $index){
                <p>{{row.date}} {{row.partial?'· Parcial':''}}</p>
                @for(s of row.sets;track $index){<small>{{s.weight}} kg × {{s.reps}} rep · </small>}
              }
            </details>
          }
          @if(!current(g,r)&&['pending','deferred','approved','applied'].includes(r.state)){
            <p>El plan, los registros o los permisos cambiaron. Prepará una versión nueva.</p>
          }
          @if(current(g,r)){
            @if(teacher()&&['pending','deferred'].includes(r.state)){
              <div class="actions">
               <button class="btn btn-primary" [disabled]="busy()" (click)="decide(g,'approve',r)">Aprobar</button>
               <button class="btn btn-secondary" [disabled]="busy()" (click)="decide(g,'reject',r)">Rechazar</button>
               <button class="link" [disabled]="busy()" (click)="decide(g,'defer',r)">Posponer</button>
              </div>
              <label class="field">Editar kg<input #kg type="number" [value]="r.proposal.after"></label>
              <button class="link" [disabled]="busy()" (click)="decide(g,'edit',r,kg.valueAsNumber)">Aprobar con edición</button>
            }
            @if(!teacher()&&r.state==='approved'){<button class="btn btn-primary" [disabled]="busy()" (click)="decide(g,'accept',r)">Aplicar a mi plan</button>}
            @if(r.state==='applied'){<button class="link" [disabled]="busy()" (click)="decide(g,'undo',r)">Deshacer ajuste</button>}
          }
          @for(a of r.audit;track $index){<small>{{a.actor===g.trainer?'Profesor':'Alumno'}} · {{a.at.slice(0,10)}} · {{actions[a.action]}} · {{a.after}} kg</small>}
        </article>
      }
     </div>
    </details>
   }
  </div>
 </details>
 `,
 styles:`summary{padding:12px 0;min-height:44px;cursor:pointer;font-weight:600}.stack,.fields{display:grid;gap:12px;grid-template-columns:minmax(0,1fr)}.fields{grid-template-columns:repeat(auto-fit,minmax(min(100%,155px),1fr))}.stack p{margin:0}article,details details{border-top:1px solid var(--line);padding:8px 0}.stack .btn{white-space:normal}label,input,select{min-width:0;max-width:100%}.fact{white-space:pre-line}.stack button{min-height:44px}`
})
export class CoachBoardComponent {
 readonly team=input.required<TrainingTeam>();
 readonly teacher=input.required<boolean>();
 readonly sync=inject(SyncService);
 readonly title=title;
 readonly today=artDate(new Date().toISOString());
 readonly states:Record<string,string>={pending:'Pendiente',deferred:'Pospuesta',rejected:'Rechazada',approved:'Aprobada, pendiente del alumno',applied:'Aplicada',undone:'Revertida'};
 readonly actions:Record<string,string>={propose:'Propuesta',approve:'Aprobó',reject:'Rechazó',defer:'Pospuso',edit:'Editó',accept:'Aceptó',undo:'Revirtió'};
 readonly groups=signal<Group[]>([]);
 readonly busy=signal(false);
 readonly status=signal('');
 automatic=false;
 selected?:Group;
 metric?:Metric;
 after=0;min=0;max=0;step=1;until=this.today;mode='suggest';question='sets';
 person(g:Group){return (this.teacher()?this.team().students:this.team().trainers).find(x=>x.id===(this.teacher()?g.student:g.trainer))?.name??'Vínculo';}
 plan(g:Group,id:string){return g.plans.find(x=>x.id===id)?.name;}
 current(g:Group,r:Review){
   const p=g.policies.find(x=>x.routineId===r.proposal.routineId&&x.exerciseId===r.proposal.exerciseId);
   return r.revision===g.revision&&(r.state==='applied'||r.proposal.policyVersion===(p?.version??0));
 }
 pending(g:Group){return g.reviews.filter(x=>this.current(g,x)&&['pending','deferred','approved'].includes(x.state)).length;}
 select(g:Group){this.selected=g;this.metric=g.metrics[0];this.settings(g);}
 settings(g:Group){
   const p=g.policies.find(x=>x.routineId===this.metric?.routineId&&x.exerciseId===this.metric?.exerciseId);
   this.after=this.metric?.weight??0;this.min=p?.min??0;this.max=p?.max??this.after;this.step=p?.step??1;
   this.mode=p?.mode??'suggest';this.until=p?.until??shift(this.today,7);
 }
 async load(){
   this.busy.set(true);this.selected=undefined;this.groups.set([]);
   try{
     const r=await fetch('/api/coach/desk/team',{headers});
     if(!r.ok)throw Error();
     const result=await r.json();this.automatic=result.auto===true;
     this.groups.set(result.groups.filter((g:Group)=>(this.teacher()?g.trainer:g.student)===this.team().myId));
   }catch{this.status.set('No se pudo actualizar la bandeja. Revisá la sesión y la conexión.');}
   finally{this.busy.set(false);}
 }
 async decide(g:Group,action:string,review?:Review,edit?:number){
   if(this.busy())return;
   this.busy.set(true);
   const target=review?.proposal??this.metric!;
   const p=g.policies.find(x=>x.routineId===target.routineId&&x.exerciseId===target.exerciseId);
   try{
     if(!this.teacher()){
       await this.sync.syncNow();
       if(this.sync.status()!=='synced')throw Error('Sincronizá tu cuenta antes de aplicar.');
     }
     const body={trainer:g.trainer,student:g.student,revision:g.revision,action,id:review?.id??token(),
       exerciseId:target.exerciseId,routineId:target.routineId,version:review?.version??(action==='policy'?p?.version??0:0),
       mode:this.mode,until:this.until,step:this.step,min:this.min,max:this.max,after:edit??this.after,
       auto:this.automatic&&p?.mode==='auto'&&p.exerciseId===target.exerciseId,policyVersion:p?.version};
     const response=await fetch('/api/coach/desk/decision',{method:'POST',headers,body:JSON.stringify(body)});
     const result=await response.json();
     if(!response.ok)throw Error(result.error??'No se pudo guardar.');
     if(!this.teacher())await this.sync.syncNow();
     this.status.set(action==='policy'?'Permisos guardados.':this.states[result.state]);
   }catch(e){this.status.set(e instanceof Error?e.message:'No se pudo guardar.');}
   finally{await this.load();}
 }
}
