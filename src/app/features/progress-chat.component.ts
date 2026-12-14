import { Component, DestroyRef, HostListener, afterNextRender, computed, inject, output, signal, viewChild, type ElementRef } from '@angular/core';
import { CoachPlansComponent,deskHeaders } from './coach-plans.component';
import { batchLabel,normalize,operationBase,prepareBatch,token,type Batch } from '../core/coach-actions';
import { variantQuestion, withVariant } from '../core/coach-variants';
import { artDate, units } from '../core/coach-engine';
import { FormsModule } from '@angular/forms';
import { BRAND } from '../brands/brand.token';
import type { Workout } from '../core/models';
import { correctProgressDictation, parseProgressMessage, type PendingSeries } from '../core/progress-chat';
import { coachTurn, draftPrompt, trainingInsight, type Dialogue } from '../core/coach-dialogue';
import { SyncService } from '../core/sync.service';
import { WorkoutStore } from '../core/workout-store';
import { localDate, plannedRoutineId } from '../core/workout-utils';
import { IconComponent } from '../icon.component';

interface ChatLine {
  from: 'user' | 'coach';
  text: string;
  action?: 'weight';
  question?: string;
  workout?: Workout;
}

interface ChatSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechConstructor = new () => ChatSpeechRecognition;

const dictationError = 'El dictado no está disponible en este momento. Probá el micrófono del teclado.';

@Component({
  selector: 'app-progress-chat',
  imports: [CoachPlansComponent,FormsModule, IconComponent],
  template: `
    <section class="page coach-page" aria-labelledby="progress-chat-title">
      <button type="button" class="back" (click)="closed.emit()"><app-icon name="left" />Mi progreso</button>
      <header class="page-head">
        <h1 id="progress-chat-title" tabindex="-1">Coach IA</h1>
        <p class="lead">Consultá tu historial, revisá tu plan o registrá una serie.</p>
        <p class="small muted">{{mode()==='external'?provider()+' disponible para interpretar consultas con tu permiso.':mode()==='exhausted'?'Cupo agotado · Seguís en modo local.':mode()==='error'?'Error del proveedor · Seguís en modo local.':'Modo local · Uso tus registros de este dispositivo. Entiendo ejercicios y frases habituales.'}}</p>
      </header>

      <app-coach-plans (changed)="remember()" (session)="openWorkout.emit($event)" />
      <div class="card chat" aria-labelledby="progress-chat-title">
        @if (store.activeWorkout(); as active) {
          <div class="chat-session">
            <div><strong>{{ active.routineName }}</strong><p class="small muted">{{ completedSets() }} {{ completedSets() === 1 ? 'serie completa' : 'series completas' }}</p></div>
            <div class="actions">
              <button type="button" class="btn btn-secondary" (click)="openSession.emit()">Ver sesión</button>
              <button type="button" class="btn btn-primary" [disabled]="!completedSets()" (click)="finish()">Guardar sesión</button>
            </div>
          </div>
        }
        <div class="chat-log" #log role="log" aria-label="Conversación" aria-live="polite" tabindex="0">
          @if (!messages().length) {
            <div class="chat-welcome">
              <app-icon name="chat" />
              <p>¿En qué te ayudo hoy?</p>
              <div class="actions">
                @for (example of examples; track example) {
                  <button type="button" class="btn btn-secondary" (click)="fill(example)">{{ example }}</button>
                }
              </div>
            </div>
          }
          @for (message of messages(); track $index) {
            <div class="chat-line" [class.from-user]="message.from === 'user'">
              <p class="small chat-author">{{ message.from === 'user' ? 'Vos' : 'Coach' }}</p>
              <p class="chat-text">{{ message.text }}</p>
              @if (message.action === 'weight') {
                <button type="button" class="link" (click)="openWeight.emit()">Ver evolución del peso</button>
              }
              @if (message.workout; as workout) {
                <button type="button" class="link" (click)="openWorkout.emit(workout)">Ver sesión guardada</button>
              }
              @if (message.question; as question) {
                <p class="small">Se comparte la pregunta y un resumen de tu entrenamiento sin notas ni peso corporal.</p>
                <button type="button" class="link" [disabled]="waiting()" (click)="askAi(question)">Interpretar con {{provider()}}</button>
              }
            </div>
          }
          @if (social()) {
            <div class="chat-line" role="status"><strong>Coach · GymBro</strong><p class="chat-text">{{social()}}</p>
            <button type="button" class="link" (click)="openGym.emit()">Mis GymBros</button></div>
          }
          @if (waiting()) { <p class="small muted">El coach está respondiendo…</p><button class="link" (click)="stopAi()">Cancelar consulta</button> }
        </div>

        @if (variant; as v) {
          <div class="variant-picker" role="group" aria-label="Elegí la variante">
            @for (ex of v.choices; track ex.id) {
              <button type="button" class="btn btn-secondary btn-small" (click)="answer(ex.name)">{{ex.name}}</button>
            }
            <button type="button" class="link" (click)="answer('Cancelá')">Cancelar</button>
          </div>
        }
        @if (prepared || pendingBody!==undefined) {
          <div class="chat-session">
           <span class="small">Preparado · {{prepared?label(prepared,currentName):'Peso corporal de hoy · '+pendingBody+' kg'}}</span>
           <div class="actions">
             <button class="btn btn-secondary" (click)="answer('Cancelá')">Cancelar</button>
             <button class="btn btn-primary" (click)="answer('Sí')">{{prepared?'Confirmar serie':'Confirmar peso'}}</button>
           </div>
          </div>
        }
        @if (dialogue.draft; as draft) {
          <div class="chat-session">
            <span class="small">Pendiente · {{today()}} · {{currentName}} · {{draft.exercise.name}}</span>
            <div class="actions">
              <button type="button" class="btn btn-secondary" (click)="answer('Cancelá')">Cancelar</button>
              @if (draft.reps && draft.weight!==undefined && !draft.needsTotal) {
                <button type="button" class="btn btn-primary" (click)="answer('Sí')">Confirmar serie</button>
              }
            </div>
          </div>
        }
        <form class="chat-form" (ngSubmit)="send()">
          <label class="sr-only" for="progress-chat-message">Tu mensaje</label>
          <input #composer id="progress-chat-message" type="text" name="message" [(ngModel)]="draft" (ngModelChange)="remember()"
            maxlength="1000" autocomplete="off" placeholder="Escribí tu mensaje">
          @if (speechConstructor) {
            <button type="button" class="btn btn-secondary chat-mic" [class.is-listening]="dictating()"
              [attr.aria-label]="dictating() ? 'Detener dictado' : 'Dictar mensaje'"
              [attr.title]="dictating() ? 'Detener dictado' : 'Dictar mensaje'"
              [disabled]="waiting() || transcribing()" (click)="toggleDictation()">
              <app-icon [name]="dictating() ? 'stop' : 'mic'" />
            </button>
          }
          <button type="submit" class="btn btn-primary chat-send" [disabled]="!draft.trim() || waiting() || dictating() || transcribing()">Enviar <app-icon name="arrow" /></button>
        </form>
        <p class="chat-dictation-status small muted" role="status" [class.has-status]="!!dictationStatus()">{{ dictationStatus() }}</p>
        @if (store.storageError(); as error) { <p class="form-error small" role="alert">{{ error }}</p> }
      </div>
      <div class="small muted" role="status">{{stateLabel}} · {{memoryStatus}}</div>
      @if (conflict) {<button class="link" (click)="reloadConversation()">Descartar borrador local y recuperar el chat de mi cuenta</button>}
      <div class="actions">
        @if(hasUndo){<button class="btn btn-secondary" (click)="answer('Deshacer')">Deshacer última carga</button>}
        @if(messages().length){<button class="link" (click)="clearChat()">Borrar conversación</button>}
      </div>
      <p class="small muted">Se conservan hasta 16 mensajes durante 30 días desde el último cambio. Borrar el chat conserva los entrenamientos. También podés escribir sin usar el micrófono.</p>
    </section>
  `,
  styles: `
    .coach-page { max-width: 830px; }
    .chat { padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; }
    .chat-session, .chat-form { padding: 14px 18px; display: flex; align-items: center; gap: 12px; }
    .chat-session { justify-content: space-between; flex-wrap: wrap; border-bottom: 1px solid var(--line); }
    .variant-picker { display:flex; flex-wrap:wrap; gap:8px; padding:12px; border-top:1px solid var(--line); }
    .variant-picker button { white-space:normal; min-height:44px; max-width:100%; padding:8px 12px; }
    .chat-session p { margin: 2px 0 0; }
    .chat-session .actions, .chat-welcome .actions { margin: 0; }
    .chat-log { max-height: clamp(220px, 46dvh, 460px); min-height: 190px; overflow: auto; display: flex; flex-direction: column; gap: 12px; padding: 18px; }
    .chat-welcome > app-icon { color: var(--strong); }
    .chat-welcome > p { margin: 8px 0 12px; font-weight: 650; }
    .chat-welcome button { white-space: normal; text-align: left; }
    .chat-line { max-width: min(90%, 60ch); flex-shrink: 0; align-self: flex-start; padding: 10px 14px; background: var(--bg); border: 1px solid var(--line); border-radius: 4px 14px 14px; }
    .chat-line.from-user { align-self: flex-end; background: color-mix(in srgb, var(--accent) 22%, var(--surface)); border-color: transparent; border-radius: 14px 4px 14px 14px; }
    .chat-author { color: var(--ink-2); font-weight: 650; margin: 0 0 4px; }
    .chat-text { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
    .chat-line .link { min-height: 44px; text-align: left; }
    .chat-form { border-top: 1px solid var(--line); }
    .chat-form input { flex: 1; min-width: 0; min-height: 46px; padding: 8px 12px; border: 1px solid var(--line); border-radius: var(--radius-btn); color: var(--ink); background: var(--surface); font: inherit; font-size: 16px; }
    .chat-mic { flex: 0 0 46px; padding: 0; }
    .chat-mic.is-listening { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
    .chat .chat-dictation-status.has-status { margin: 0 18px 14px; }
    .chat .form-error { margin: 0 18px 14px; }
    @media (max-width: 520px) {
      .chat-session, .chat-log, .chat-form { padding: 12px; }
      .chat-line { max-width: 94%; }
      .chat-form { gap: 8px; }
    }
    @media (max-width: 380px) {
      .chat-send app-icon { display: none; }
    }
  `,
})
export class ProgressChatComponent {
  readonly store = inject(WorkoutStore);

  private readonly brand = inject(BRAND);
  private readonly destroy = inject(DestroyRef);
  private readonly requests = new AbortController();
  private readonly log = viewChild<ElementRef<HTMLDivElement>>('log');
  private readonly composer = viewChild<ElementRef<HTMLInputElement>>('composer');
  readonly openGym = output<void>();
  readonly social = signal('');
  private lookup=0;
  private async gymAnswer(text:string){
    const serial=++this.lookup;
    if(!this.cloud){this.social.set('Ingresá para consultar tus retos.');return;}
    try{
      const response=await fetch('/api/gym',{method:'POST',headers:deskHeaders,body:JSON.stringify({action:'list'}),signal:this.requests.signal});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(!this.cloud||this.lookup!==serial)return;
      const lines:string[]=[];
      for(const friend of data.list){
        if(friend.blocked)continue;
        for(const e of friend.events){
          if(!e.active||e.done)continue;
          const a=e.mine.count,b=e.other.count;
          if(e.kind==='team')lines.push(friend.name+' · '+(a+b)+' de '+e.details.goal+' días. '+(a+b>=e.details.goal?'¡Meta cumplida!':'Les faltan '+(e.details.goal-a-b)+'.'));
          if(e.kind==='duel')lines.push(friend.name+' · Llevás '+a+' días y tu compañero '+b+'. Te faltan '+Math.max(0,e.details.goal-a)+' para tu meta.');
          if(e.kind==='session')lines.push(friend.name+' · '+e.other.status+' · '+b+' series completadas.');
          if(['gain','reps','streak'].includes(e.kind))lines.push(friend.name+' · '+(e.mine.status||e.other.status||('Vos '+a+' y tu compañero '+b+' '+(e.kind==='gain'?'% de mejora':e.kind==='streak'?'semanas':'repeticiones')))+'.');
        }
      }
      const contacts=data.list.filter((f:{blocked:boolean})=>!f.blocked);
      const recent=this.store.history().filter(w=>!w.partial&&w.finishedAt&&Date.parse(w.finishedAt)>Date.now()-28*86400000);
      const habits=new Set(recent.map(w=>artDate(w.finishedAt!))).size;
      const target=Math.min(7,Math.max(1,Math.round(habits/4)));
      const candidate=this.store.routines().filter(r=>!r.id.startsWith('asignada-')).sort((a,b)=>
        recent.filter(w=>w.routineId===b.id).length-recent.filter(w=>w.routineId===a.id).length||a.duration-b.duration)[0];
      const shared=contacts.flatMap((f:typeof data.list[number])=>f.events).find((e:{kind:string;active:boolean;done:boolean})=>e.kind==='session'&&e.active&&!e.done);
      const idea=shared?'Ya tienen una sesión aceptada de '+shared.details.routine.name+'. Pueden retomarla en Mis GymBros.':
        candidate?'Podés proponer «'+candidate.name+'» ('+candidate.duration+' min). '+(recent.some(w=>w.routineId===candidate.id)?'Está entre tus rutinas más repetidas este mes.':'Es una de tus rutinas más cortas.')+' Confirmá si les sirven el tiempo y el equipo.':'Acuerden el equipo y el tiempo antes de compartir una rutina.';
      const challenge=habits?'En 28 días entrenaste '+habits+' días. Como referencia, podés proponer '+target+' días en una semana y acordarlo con tu compañero.':'Todavía faltan sesiones propias para sugerir una meta. ¿Cuántos días tienen disponibles?';
      for(const g of data.groups)if(g.active&&!g.done){
        const total=g.board.reduce((sum:number,m:{count:number})=>sum+m.count,0);
        const remaining=Math.max(0,g.target-total);
        const unit=g.metric==='sessions'?'sesiones':'días de entrenamiento';
        const detail=g.cooperative?(remaining?'Faltan '+remaining+' de '+g.target+' '+unit+' entre todos.':'¡Meta conjunta cumplida!'):g.board.map((m:{name:string;count:number})=>m.name+' '+m.count).join(', ')+'.';
        lines.unshift('Grupo de '+g.host+' · '+detail+' Cierra el '+new Date(g.ends).toLocaleDateString('es-AR',{timeZone:'America/Argentina/Buenos_Aires'})+'.');
      }
      const paired:string[]=[];
      for(const f of data.list){
        if(!f.common||f.blocked)continue;
        const days=['lunes','martes','miércoles','jueves','viernes','sábado','domingo'].filter((_,i)=>f.common.days&(1<<i));
        if(!days.length){paired.push(f.name+' · No hay días en común. ¿Pueden revisar la disponibilidad?');continue;}
        const now=new Date(artDate(new Date().toISOString())+'T12:00:00Z');
        const offset=Array.from({length:7},(_,i)=>i).find(i=>f.common.days&(1<<((now.getUTCDay()+6+i)%7)))!;
        now.setUTCDate(now.getUTCDate()+offset);
        const next=now.toLocaleDateString('es-AR',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'});
        const frequency=Math.min(days.length,target);
        const why=f.name+' · Coinciden '+days.join(', ')+'. Próximo día en común: '+next+'. ';

        const together=f.events.find((e:{kind:string;active:boolean;done:boolean})=>e.kind==='session'&&e.active&&!e.done);
        const option=f.common.objective==='progress'?'Los dos eligieron superación. Pueden comparar su mejora en un ejercicio que ambos conozcan.':
          f.common.objective==='habit'?(habits?'En los últimos 28 días entrenaste '+habits+' días. Para mantener tu ritmo, propongo '+frequency+(frequency===1?' día por semana.':' días por semana.'):'¿Cuántos de esos días quieren entrenar juntos?'):
          f.common.objective==='routine'?(together?'Pueden retomar «'+together.details.routine.name+'».':candidate?'Proponele «'+candidate.name+'» ('+candidate.duration+' min) y confirmen el equipo disponible.':'Acuerden el tiempo y el equipo disponible.'):'Tienen objetivos distintos. ¿Prefieren una rutina compartida o un reto de constancia?';
        paired.push(why+option);
      }
      const suggestion=paired.length?paired.slice(0,3).join(' '):challenge+' Para cruzar disponibilidad, ambos pueden completar Preferencias para entrenar juntos en Mis GymBros.';
      this.social.set(!contacts.length?'Primero invitá a un compañero en Mis GymBros.':/rutina|entrenar juntos/.test(text)?(shared||!paired.length?idea:suggestion):/sugeri|recomenda|propon/.test(text)?suggestion:lines.slice(0,4).join(' ')||suggestion);
      setTimeout(()=>{if(this.lookup===serial)this.social.set('');},30000);
    }catch{if(this.lookup===serial)this.social.set('No pude actualizar los retos. Volvé a probar con conexión.');}
  }
  readonly closed = output<void>();
  readonly openWeight = output<void>();
  readonly openSession = output<void>();
  readonly openWorkout = output<Workout>();
  readonly sessionFinished = output<void>();
  readonly examples = ['¿Qué me toca hoy?', '¿Cómo vengo en press de banca?', 'Hice press banca con 20 kg', 'Peso 62 kilos'];
  readonly dialogue:Dialogue = {};
  readonly messages = signal<ChatLine[]>([]);
  readonly waiting = signal(false);
  readonly completedSets = computed(() => this.store.activeWorkout()?.sets.filter(set => set.completed).length ?? 0);
  readonly dictating = signal(false);
  readonly transcribing = signal(false);
  readonly dictationStatus = signal('');
  readonly speechConstructor = (() => {
    const browser = window as Window & { SpeechRecognition?: SpeechConstructor; webkitSpeechRecognition?: SpeechConstructor };
    return browser.isSecureContext ? browser.SpeechRecognition ?? browser.webkitSpeechRecognition : undefined;
  })();
  private recognition?: ChatSpeechRecognition;
  readonly aiEnabled = signal(false);
  private readonly format = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 });
  private pendingSeries?: PendingSeries;
  draft = '';


  readonly plans=viewChild(CoachPlansComponent);
  readonly sync=inject(SyncService);
  readonly mode=signal('local');
  readonly provider=signal('IA externa');
  readonly owner=this.sync.account();
  readonly memoryKey='fitbox-chat-v1:'+this.brand.id+':'+(this.owner??'guest');
  memoryStatus='';
  private version=0;
  private ready=false;
  private dirty=false;
  private writing=false;
  private blocked=false;
  private requestAi?:AbortController;
  variant?:ReturnType<typeof variantQuestion>;
  private batch?:Batch;
  private pendingWeight?:number;
  private seriesBase?:string;
  private lastBatch?:Batch;
  private undo?:{before:Workout|null;after:string;owner:string|null};
  private applied:string[]=[];
  private timer?:ReturnType<typeof setTimeout>;
  readonly label=batchLabel;
  readonly today=()=>artDate(new Date().toISOString());
  get hasUndo(){return !!this.undo;}
  get prepared(){return this.batch;}
  get pendingBody(){return this.pendingWeight;}
  get currentName(){return this.store.activeWorkout()?.routineName??'Entrenamiento por chat';}
  get currentSession(){return operationBase(this.store.activeWorkout());}
  get cloud(){return !!this.owner&&this.brand.id==='fitapp'&&this.owner===this.sync.account();}
  get stateLabel(){
    if(this.store.storageError())return 'Error al guardar en el dispositivo';
    if(this.sync.conflict())return 'Conflicto de sincronización. Revisá Perfil y datos.';
    if(this.cloud && (this.store.syncMeta()?.dirty||this.sync.status()==='offline'))return 'Guardado en el dispositivo · Pendiente de sincronizar';
    return this.cloud?'Sesión sincronizada':'Guardado en este dispositivo';
  }
  private snapshot(){
    return {messages:this.messages().slice(-16).map(m=>({text:m.text.slice(0,2400),from:m.from})),
      variant:this.variant?.raw,dialogue:this.dialogue,pending:this.pendingSeries,batch:this.batch,lastBatch:this.lastBatch,body:this.pendingWeight,
      seriesBase:this.seriesBase,applied:this.applied.slice(-12),draft:this.draft,plans:this.plans()?.memory};
  }
  private restore(content:any){
    if(!content||!Array.isArray(content.messages))return;
    this.messages.set(content.messages.filter((m:any)=>m&&typeof m.text==='string').map((m:any)=>({from:m.from==='user'?'user':'coach',text:m.text})));
    const ex=(id:string)=>this.store.exercises().find(e=>e.id===id);
    const safe=(b?:Batch)=>b&&ex(b.exerciseId)&&Array.isArray(b.reps)&&b.reps.length<=30?b:undefined;
    this.batch=safe(content.batch);this.lastBatch=safe(content.lastBatch);
    this.pendingWeight=typeof content.body==='number'?content.body:undefined;
    this.seriesBase=content.seriesBase;
    this.variant=typeof content.variant==='string'&&content.variant.length<=1000?variantQuestion(content.variant):undefined;
    this.applied=Array.isArray(content.applied)?content.applied.filter((k:any)=>typeof k==='string'):[];
    this.draft=typeof content.draft==='string'?content.draft.slice(0,1000):'';
    const dialog=content.dialogue??{};
    this.dialogue.focus=ex(dialog.focus?.id);
    for(const k of ['draft','last'] as const){
      const exercise=ex(dialog[k]?.exercise?.id);
      this.dialogue[k]=exercise?{...dialog[k],exercise}:undefined;
    }
    this.pendingSeries=ex(content.pending?.exercise?.id)&&Number.isInteger(content.pending?.count)&&content.pending.count>0&&content.pending.count<=30?content.pending:undefined;
    this.plans()?.restore(content.plans);
  }
  @HostListener('window:online')
  async resume(){
    if(!this.ready&&!this.dirty){
      try{
        const cache=JSON.parse(localStorage.getItem(this.memoryKey)??'null');
        if(cache&&Date.now()-cache.at<30*86400000){
          this.restore(cache.content);
          if(cache.undo?.owner===this.owner&&cache.undo.after===JSON.stringify(this.store.activeWorkout()))this.undo=cache.undo;this.version=cache.version;this.dirty=!!cache.dirty;
        }else localStorage.removeItem(this.memoryKey);
      }catch{this.memoryStatus='No se pudo recuperar el borrador local.';}
    }
    if(!this.cloud){this.ready=true;return;}
    try{
      const [memory,status]=await Promise.all(['memory','mode'].map(path=>fetch('/api/coach/desk/'+path,{headers:deskHeaders,signal:this.requests.signal})));
      if(!memory.ok||!this.cloud)throw Error();
      const data=await memory.json();
      if(status.ok){
        const info=await status.json();
        this.provider.set(info.provider??'IA externa');
        this.mode.set(info.mode);
        this.aiEnabled.set(this.mode()==='external');
      }
      if(this.dirty&&data.version!==this.version){this.blocked=true;this.memoryStatus='Hay otra versión en tu cuenta. Tu borrador local sigue disponible.';}
      else if(!this.dirty){
        this.version=data.version;
        this.restore(data.content??{messages:[]});
        const plans=this.plans();
        if(plans&&Array.isArray(data.feedback)&&!plans.needsFeedback)plans.feedback=data.feedback;
        this.cache(false);
      }
      this.ready=true;
      if(this.dirty&&!this.blocked)void this.upload();
      if(this.plans()?.needsFeedback)void this.plans()?.sendFeedback();
    }catch{this.ready=true;this.memoryStatus='Chat local. Sincronización pendiente.';}
  }
  get conflict(){return this.blocked;}
  reloadConversation(){
    this.dirty=false;this.blocked=false;this.memoryStatus='';void this.resume();
  }
  private cache(dirty:boolean){
    if(this.sync.account()!==this.owner)return;
    try{localStorage.setItem(this.memoryKey,JSON.stringify({at:Date.now(),version:this.version,dirty,undo:this.undo,content:this.snapshot()}));}
    catch{this.memoryStatus='No se pudo guardar la conversación en este dispositivo.';}
  }
  @HostListener('window:pagehide')
  flush(){
    clearTimeout(this.timer);
    if(this.dirty)void this.upload();
  }
  remember(){
    if(this.owner!==this.sync.account())return;
    this.dirty=this.cloud;
    this.cache(this.dirty);
    clearTimeout(this.timer);
    if(this.cloud)this.timer=setTimeout(()=>void this.upload(),350);
  }
  private async upload(){
    if(!this.cloud||!this.ready||this.blocked||this.writing||!this.dirty)return;
    this.writing=true;
    this.dirty=false;
    const content=this.snapshot();
    try{
      const r=await fetch('/api/coach/desk/memory',{method:'PUT',headers:deskHeaders,body:JSON.stringify({version:this.version,content})});
      if(!this.cloud)return;
      if(r.status===409){this.blocked=true;this.dirty=true;this.memoryStatus='El chat cambió en otro dispositivo. Conservamos tu borrador.';return;}
      if(!r.ok)throw Error();
      this.version=(await r.json()).version;
      this.cache(this.dirty);this.memoryStatus='';
    }catch{this.dirty=true;this.memoryStatus='Chat pendiente de sincronizar.';}
    finally{this.writing=false;}
    if(this.dirty&&!this.memoryStatus)void this.upload();
  }
  clearChat(){
    this.lookup++;this.social.set('');
    this.requestAi?.abort();this.undo=undefined;
    this.restore({messages:[]});this.draft='';this.messages.set([]);
    const plans=this.plans();if(plans){plans.proposal=undefined;plans.tab='';plans.status='';}
    this.remember();
  }
  private makeBatch(input:Partial<Batch>){
    const ex=this.store.exercises().find(e=>e.id===input.exerciseId);
    if(!ex||!input.reps)return;
    const existing=this.store.activeWorkout()?.sets.find(s=>s.exerciseId===ex.id&&!s.completed);
    this.batch={...input,id:token(),date:this.today(),session:this.currentSession,exerciseId:ex.id,reps:input.reps,weight:input.weight??existing?.weight??0};
    this.dialogue.focus=ex;this.dialogue.draft=undefined;this.pendingSeries=undefined;
    this.reply('Preparado · '+batchLabel(this.batch,this.currentName)+'. Confirmá o corregí antes de guardar.');
  }
  private applyBatch(){
    const b=this.batch;if(!b)return;
    if(this.applied.includes(b.id)){this.batch=undefined;this.reply('Esta operación ya se aplicó.');return;}
    if(this.blocked){this.reply('Hay dos versiones del chat. Recuperá la de tu cuenta antes de registrar.');return;}
    if(this.sync.conflict()||this.owner!==this.sync.account()||this.currentSession!==b.session||b.date!==this.today()){
      this.reply('Cambió la sesión o la fecha. Cancelá y prepará el registro de nuevo.');return;
    }
    const before=this.store.activeWorkout();
    if(!this.store.recordExerciseSets(b.exerciseId,b.reps,b.weight,b.seconds,b.warm)){this.reply(this.store.actionError()??'Error al guardar.');return;}
    this.undo={before,after:JSON.stringify(this.store.activeWorkout()),owner:this.owner};
    this.applied.push(b.id);this.batch=undefined;this.lastBatch=b;
    const recorded=this.store.exercises().find(e=>e.id===b.exerciseId);
    this.dialogue.focus=recorded;
    this.dialogue.last=recorded?{exercise:recorded,weight:b.weight,reps:b.reps.at(-1)}:undefined;
    this.reply('Sumé '+batchLabel(b,this.currentName)+'. Operación '+b.id.slice(0,6)+'. Al terminar, guardá la sesión.');
  }
  private undoSets(){
    if(!this.undo||this.undo.owner!==this.sync.account()||this.undo.after!==JSON.stringify(this.store.activeWorkout())||this.sync.conflict()){
      this.reply('La sesión cambió o ya se guardó. No puedo deshacer sin pisar otros cambios.');return;
    }
    if(this.store.coachChange({activeWorkout:this.undo.before})){
      this.undo=undefined;this.lastBatch=undefined;this.dialogue.last=undefined;
      this.reply('Deshice la última carga. El historial guardado queda intacto.');
    }
  }
  private action(raw:string):boolean{
    const text=normalize(raw);
    if(this.owner!==this.sync.account()){this.reply('Cambió la cuenta. Volvé a abrir el coach.');return true;}
    if(text==='deshacer'){this.undoSets();return true;}
    const pending=this.variant||this.batch||this.pendingWeight!==undefined||this.dialogue.draft||this.pendingSeries;
    if(pending&&/^(?:cancela(?:r)?(?: la carga)?|no|descartar)$/.test(text)){
      this.variant=undefined;this.pendingWeight=undefined;this.batch=undefined;this.dialogue.draft=undefined;this.pendingSeries=undefined;this.seriesBase=undefined;
      this.reply('Cancelé el borrador. No cambié tus registros.');return true;
    }
    if(/^(si|confirmo|confirmar|dale|ok|guardala)$/.test(text)){
      if(this.batch){this.applyBatch();return true;}
      if(this.pendingWeight!==undefined){
        if(this.blocked||this.seriesBase!==JSON.stringify([this.today(),this.store.weights().at(-1)])||this.sync.conflict())this.reply('Cambió la fecha o la medición. Cancelá este borrador y revisá tu peso.');
        else if(this.store.addWeight(this.pendingWeight,localDate())){this.reply('Registré tu peso de hoy · '+this.pendingWeight+' kg.','weight');this.pendingWeight=undefined;}
        else this.reply(this.store.actionError()??'No pude guardar el peso.');
        return true;
      }
    }
    if(this.variant&&/(dolor|me duele|molestia|lesion)/.test(text))this.variant=undefined;
    if(this.variant){
      if(this.seriesBase!==this.today()+this.currentSession){
        this.reply('Cambió la fecha o sesión. Cancelá y volvé a pedir el ejercicio.');return true;
      }
      const full=withVariant(this.variant.raw,raw);
      if(!full){this.reply('Elegí una de las variantes o tocá Cancelar. Todavía no guardé nada.');return true;}
      this.variant=undefined;
      this.interpret(full);
      return true;
    }
    const ambiguity=variantQuestion(raw);
    if(ambiguity&&!pending){
      this.variant=ambiguity;this.seriesBase=this.today()+this.currentSession;
      this.reply('¿A qué variante te referís? Elegila y sigo con tu mensaje.');return true;
    }
    const panel=this.plans();
    const info=panel?.route(raw,this.dialogue.focus);
    if(info){
      if(panel?.tab==='load')this.dialogue.focus=panel.selected;
      this.reply(info);return true;
    }
    if(!pending&&/^otra(?: serie)? igual$/.test(text)&&this.lastBatch){this.makeBatch(this.lastBatch);return true;}
    const correction=text.match(/^(?:no,? )?(?:eran|era|son) (\d+(?:[.,]\d+)?)\s*(?:kg|kilos?)?$/);
    if(correction&&this.pendingWeight!==undefined){this.pendingWeight=Number(correction[1].replace(',','.'));this.reply('Peso corregido. Confirmá para guardar.');return true;}
    if(correction&&this.batch&&!this.batch.seconds){
      if(this.batch.date!==this.today()||this.batch.session!==this.currentSession){this.reply('La sesión cambió. Volvé a preparar la carga.');return true;}
      this.makeBatch({...this.batch,weight:Number(correction[1].replace(',','.'))});return true;
    }
    if(!pending&&correction&&this.lastBatch&&this.undo?.after===JSON.stringify(this.store.activeWorkout())){
      this.reply('Primero tocá Deshacer para quitar la serie anterior. Después indicá la carga corregida.');return true;
    }
    if(this.batch&&!this.batch.seconds){
      const reps=text.match(/^(?:eran|fueron|hice) (\d+) (?:reps?|repeticiones)(?: en (?:todas|cada una))?$/);
      if(reps){
        if(this.batch.session!==this.currentSession||this.batch.date!==this.today()){this.reply('La sesión cambió. Cancelá el borrador.');return true;}
        if(Number(reps[1])<1||Number(reps[1])>999){this.reply('Revisá la cantidad de repeticiones.');return true;}
        this.makeBatch({...this.batch,reps:this.batch.reps.map(()=>Number(reps[1]))});return true;
      }
    }
    if(this.batch||this.pendingWeight!==undefined){
      if(/[¿?]|^como |^que /.test(text)){if(!this.handleDialogue(raw))this.reply('Tu consulta no cambió el borrador.');}
      else this.reply('Confirmá o cancelá el registro preparado. Para cambiar los kilos, escribí «eran 22,5».');
      return true;
    }
    const prepared=prepareBatch(raw,this.dialogue.draft?.exercise??this.pendingSeries?.exercise??this.dialogue.focus);
    if(typeof prepared==='string'){this.reply(prepared);return true;}
    if(prepared){
      if(this.dialogue.draft&&this.seriesBase!==this.today()+this.currentSession){this.reply('Cambió la sesión o la fecha. Cancelá el borrador y volvé a prepararlo.');return true;}
      if((this.dialogue.draft||this.pendingSeries)&&(this.dialogue.draft??this.pendingSeries)?.exercise.id!==prepared.exerciseId){this.reply('Hay otro ejercicio pendiente. Cancelalo antes de cambiar.');return true;}
      this.makeBatch({...prepared,weight:prepared.weight??this.dialogue.draft?.weight??this.pendingSeries?.weight});return true;
    }
    return false;
  }

  constructor() {
    afterNextRender(()=>void this.resume());
    afterNextRender(()=>document.getElementById('progress-chat-title')?.focus({ preventScroll:true }));
    this.destroy.onDestroy(() => {
      clearTimeout(this.timer);void this.upload();this.requestAi?.abort();this.requests.abort();
      const recognition = this.recognition;
      this.recognition = undefined;
      recognition?.abort();
    });

  }

  fill(example: string): void {
    this.draft = example;
    this.composer()?.nativeElement.focus();
  }

  answer(text:string){
    if(this.waiting() || this.dictating() || this.transcribing())return;
    const draft=this.draft;
    this.draft=text;
    this.send();
    this.draft=draft;this.remember();
  }

  private handleDialogue(raw:string):boolean {
    const turn=coachTurn(raw,this.store.exercises(),this.dialogue);
    if(turn?.kind==='insight'){
      const date=localDate();
      const schedule=this.store.schedule(), weeklyPlan=this.store.weeklyPlan();
      const id=plannedRoutineId({schedule,weeklyPlan,previousWeeks:this.store.previousWeeks()},date);
      const plan=this.store.routines().find(r=>r.id===id);
      if(turn.exercise)this.dialogue.focus=turn.exercise;
      const pending=this.dialogue.draft||this.pendingSeries||this.batch;
      const panel=this.plans();
      if(panel&&turn.exercise)panel.exerciseId=turn.exercise.id;
      const text=trainingInsight({history:this.store.history(),active:this.store.activeWorkout(),exercise:turn.exercise,plan,
        hasPlan:weeklyPlan.some(Boolean)||schedule.some(s=>s.date>=date),today:turn.today});
      const weight=!turn.exercise&&!turn.today?this.store.weights().at(-1):undefined;
      this.reply(text+(pending?' La carga pendiente todavía no se incluyó.':'')+
        (weight?' Tu último peso registrado fue de '+this.format.format(weight.weight)+' kg.':''),weight?'weight':undefined);
      return true;
    }
    if(this.pendingSeries)return false;
    if(!turn) {
      if(!this.dialogue.draft)return false;
      this.reply(draftPrompt(this.dialogue.draft)+' También podés cancelar.');
      return true;
    }
    switch(turn.kind){
      case 'draft':
        if(!this.dialogue.draft)this.seriesBase=this.today()+this.currentSession;
        this.dialogue.draft=turn.draft;
        this.dialogue.focus=turn.draft.exercise;
        this.reply(draftPrompt(turn.draft)+(turn.draft.reps?' '+this.today()+' · '+this.currentName+' · '+units(turn.draft.exercise):''));
        break;
      case 'reply':this.reply(turn.text);break;
      case 'cancel':
        this.dialogue.draft=undefined;
        this.reply('Cancelé la serie. No se modificó tu sesión.');
        break;
      case 'confirm':
        if(this.seriesBase!==this.today()+this.currentSession){this.reply('Cambió la sesión. Cancelá el borrador y revisá los datos.');break;}
        this.makeBatch({exerciseId:turn.draft.exercise.id,reps:[turn.draft.reps],weight:turn.draft.weight});
        this.applyBatch();
        break;
    }
    return true;
  }

  send(): void {
    const raw = this.draft.trim();
    if (!raw || this.waiting() || this.dictating() || this.transcribing()) return;
    this.draft = '';
    this.dictationStatus.set('');
    this.append({ from: 'user', text: raw });
    this.interpret(raw);
  }

  private interpret(raw:string):void {
    this.lookup++;this.social.set('');
    const prompt=normalize(raw);
    if(this.brand.id==='fitapp'&&/gym ?bros?|cuanto nos falta|nuestro (?:reto|desafio)|reto en grupo|entrenar juntos|como vamos en el reto/.test(prompt)&&!/(dolor|duele|molestia|lesion)/.test(prompt)){
      void this.gymAnswer(prompt);return;
    }
    if(this.action(raw)||this.handleDialogue(raw)){
      this.composer()?.nativeElement.focus();
      return;
    }
    const message = parseProgressMessage(raw, this.store.exercises(), this.pendingSeries);
    switch (message.kind) {
      case 'weight': {
        this.pendingWeight=message.weight;this.seriesBase=JSON.stringify([this.today(),this.store.weights().at(-1)]);
        this.reply('Preparé tu peso corporal de hoy. Confirmá para guardar.');
        break;
      }
      case 'sets': {
        this.makeBatch({exerciseId:message.exercise.id,weight:message.weight,reps:message.reps,warm:/calentamiento/i.test(raw)});
        break;
      }
      case 'missing-reps':
        if (this.pendingSeries && this.pendingSeries.exercise.id !== message.exercise.id) {
          this.reply(`Todavía faltan las repeticiones de ${this.pendingSeries.exercise.name.toLowerCase()}. Completalas o escribí «cancelá la carga».`);
        } else {
          this.pendingSeries = message;
          this.askForReps(message);
        }
        break;
      case 'cancel-series':
        this.pendingSeries = undefined;
        this.reply('Cancelé esa carga pendiente.');
        break;
      case 'finish': this.finish(); break;
      case 'summary': this.summarize(); break;
      case 'error': this.reply(message.message); break;
      case 'question':
        if (this.pendingSeries) {
          this.askForReps(this.pendingSeries);
        } else if (this.aiEnabled() && this.sync.account()) {
          this.append({ from: 'coach', text: 'Podés enviar esta pregunta al servicio de IA para obtener una respuesta.', question: raw });
        } else {
          this.reply('¿Querés registrar una serie o comparar tu progreso? Decime el ejercicio, por ejemplo «¿cómo vengo en press banca?».');
        }
        break;
    }
    this.composer()?.nativeElement.focus();
  }

  toggleDictation(): void {
    if (this.waiting() || this.transcribing()) return;
    if (this.recognition && this.dictating()) {
      this.transcribing.set(true);
      this.dictating.set(false);
      this.dictationStatus.set('Preparando el texto…');
      try { this.recognition.stop(); }
      catch { this.endDictation(dictationError); }
      return;
    }
    if (!this.speechConstructor) return;
    try {
      const recognition = new this.speechConstructor();
      this.recognition = recognition;
      recognition.lang = 'es-AR';
      recognition.continuous = false;
      recognition.interimResults = false;
      this.dictating.set(true);
      this.dictationStatus.set('Abriendo el micrófono…');
      recognition.onstart = () => {
        if (this.recognition === recognition && this.dictating()) this.dictationStatus.set('Escuchando…');
      };
      recognition.onresult = event => {
        if (this.recognition !== recognition) return;
        const spoken = Array.from(event.results, result => result[0]?.transcript ?? '').join(' ').trim();
        if (!spoken) return;
        const text = [this.draft.trim(), spoken].filter(Boolean).join(' ').slice(0, 1000);
        this.draft = correctProgressDictation(text, this.store.exercises(), this.pendingSeries);
        this.remember();this.endDictation('Revisá el texto antes de enviarlo.');
      };
      recognition.onerror = event => {
        if (this.recognition !== recognition) return;
        const messages: Record<string, string> = {
          'not-allowed': 'Habilitá el micrófono en tu navegador o usá el micrófono del teclado.',
          'service-not-allowed': 'Habilitá el reconocimiento de voz o usá el micrófono del teclado.',
          'no-speech': 'No se detectó voz. Podés volver a dictar.',
          'audio-capture': 'El navegador no encontró un micrófono. Probá el micrófono del teclado.',
        };
        this.endDictation(messages[event.error] ?? dictationError);
      };
      recognition.onend = () => {
        if (this.recognition === recognition) this.endDictation('No se obtuvo una transcripción. Podés volver a dictar.');
      };
      recognition.start();
    } catch {
      this.endDictation(dictationError);
    }
  }

  private endDictation(status: string): void {
    this.recognition = undefined;
    this.dictating.set(false);
    this.transcribing.set(false);
    this.dictationStatus.set(status);
  }

  finish(): void {
    if(this.variant||this.dialogue.draft||this.batch||this.pendingWeight!==undefined){
      this.reply('Confirmá o cancelá la serie pendiente antes de guardar la sesión.');
      return;
    }
    if (this.pendingSeries) {
      this.reply(`Antes de guardar, completá las repeticiones de ${this.pendingSeries.exercise.name.toLowerCase()} o escribí «cancelá la carga».`);
      this.composer()?.nativeElement.focus();
      return;
    }
    const workout = this.store.finishWorkout();
    if (!workout) {
      this.reply(this.store.actionError() ?? 'No pude guardar la sesión.');
      return;
    }
    this.dialogue.last=undefined;this.undo=undefined;this.lastBatch=undefined;
    this.sessionFinished.emit();
    this.append({
      from: 'coach',
      text: `Guardé la sesión en tu historial con ${workout.sets.length} ${workout.sets.length === 1 ? 'serie completa' : 'series completas'}.`,
      workout,
    });
    this.composer()?.nativeElement.focus();
  }

  stopAi(){this.requestAi?.abort();}
  async askAi(prompt:string){
    if(!this.cloud||!this.aiEnabled()||this.waiting())return;
    this.requestAi=new AbortController();
    this.waiting.set(true);
    try{
      const response=await fetch('/api/coach/desk/interpret',{method:'POST',headers:deskHeaders,body:JSON.stringify({prompt}),
        signal:this.requestAi.signal});
      const data=await response.json();
      if(!this.cloud||this.requestAi.signal.aborted)return;
      if(!response.ok){
        this.aiEnabled.set(false);
        this.mode.set(response.status===429?'exhausted':'error');this.reply(data.error??'No se pudo interpretar.');return;
      }
      const exercise=this.store.exercises().find(e=>e.id===data.exerciseId);
      if(exercise)this.dialogue.focus=exercise;
      const panel=this.plans();
      if(panel&&exercise)panel.exerciseId=exercise.id;
      if(data.facts)this.reply(this.provider()+' interpretó la consulta. FitBox calculó lo siguiente. '+data.facts);
      else if(data.action==='today')this.handleDialogue('¿Qué me toca hoy?');
      else if(data.action==='adjust'&&panel){panel.tab='load';this.reply('Revisá la propuesta de FitBox.');}
      else if(data.action==='prepare'&&exercise)this.reply('¿Querés registrar '+exercise.name+'? Indicá las series y repeticiones o la duración.');
      else this.reply('Necesito el nombre del ejercicio o el período que querés consultar.');
    }catch{this.reply(this.requestAi.signal.aborted?'Consulta cancelada.':'Sin respuesta. Conservé tu borrador.');}
    finally{this.waiting.set(false);}
  }

  private summarize(): void {
    const count = this.store.history().length;
    const weight = this.store.weights().at(-1);
    const active = this.store.activeWorkout();
    const pieces = [`Tenés ${count} ${count === 1 ? 'sesión guardada' : 'sesiones guardadas'}.`];
    if (weight) pieces.push(`Tu última medición fue de ${this.format.format(weight.weight)} kg.`);
    if (active) pieces.push(`La sesión en curso lleva ${this.completedSets()} ${this.completedSets() === 1 ? 'serie completa' : 'series completas'}.`);
    this.reply(pieces.join(' '), weight ? 'weight' : undefined);
  }

  private askForReps({ exercise, count, weight }: PendingSeries): void {
    const plan = `${count} ${count === 1 ? 'serie' : 'series'} de ${exercise.name.toLowerCase()}${weight === undefined ? '' : ` con ${this.format.format(weight)} kg`}`;
    this.reply(count === 1
      ? `Entendí: ${plan}. ¿Cuántas repeticiones hiciste?`
      : `Entendí: ${plan}. ¿Cuántas repeticiones hiciste en cada una? Si fueron iguales, podés responder «8 en cada una».`);
  }

  private reply(text: string, action?: ChatLine['action']): void {
    this.append({ from: 'coach', text, action });
  }

  private append(line: ChatLine): void {
    this.messages.update(messages => [...messages, line]);this.remember();
    requestAnimationFrame(() => {
      const log = this.log()?.nativeElement;
      if (log) log.scrollTop = log.scrollHeight;
    });
  }
}
