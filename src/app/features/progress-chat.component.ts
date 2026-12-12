import { Component, DestroyRef, afterNextRender, computed, inject, output, signal, viewChild, type ElementRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BRAND } from '../brands/brand.token';
import type { Workout } from '../core/models';
import { correctProgressDictation, parseProgressMessage, type PendingSeries } from '../core/progress-chat';
import { coachTurn, draftPrompt, trainingInsight, type Dialogue, type DraftSet } from '../core/coach-dialogue';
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
  imports: [FormsModule, IconComponent],
  template: `
    <section class="page coach-page" aria-labelledby="progress-chat-title">
      <button type="button" class="back" (click)="closed.emit()"><app-icon name="left" />Mi progreso</button>
      <header class="page-head">
        <h1 id="progress-chat-title" tabindex="-1">Coach IA</h1>
        <p class="lead">Consultá tu historial, revisá tu plan o registrá una serie.</p>
        @if (!aiEnabled()) { <p class="small muted">Modo local · Uso tus registros de FitBox en este dispositivo.</p> }
      </header>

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
                <button type="button" class="link" [disabled]="waiting()" (click)="askAi(question)">Consultar con IA</button>
              }
            </div>
          }
          @if (waiting()) { <p class="small muted">El coach está respondiendo…</p> }
        </div>

        @if (dialogue.draft; as draft) {
          <div class="chat-session">
            <span class="small">Pendiente · {{draft.exercise.name}}</span>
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
          <input #composer id="progress-chat-message" type="text" name="message" [(ngModel)]="draft"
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
    </section>
  `,
  styles: `
    .coach-page { max-width: 830px; }
    .chat { padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; }
    .chat-session, .chat-form { padding: 14px 18px; display: flex; align-items: center; gap: 12px; }
    .chat-session { justify-content: space-between; flex-wrap: wrap; border-bottom: 1px solid var(--line); }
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
  private readonly sync = inject(SyncService);
  private readonly brand = inject(BRAND);
  private readonly destroy = inject(DestroyRef);
  private readonly requests = new AbortController();
  private readonly log = viewChild<ElementRef<HTMLDivElement>>('log');
  private readonly composer = viewChild<ElementRef<HTMLInputElement>>('composer');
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

  constructor() {
    afterNextRender(()=>document.getElementById('progress-chat-title')?.focus({ preventScroll:true }));
    this.destroy.onDestroy(() => {
      this.requests.abort();
      const recognition = this.recognition;
      this.recognition = undefined;
      recognition?.abort();
    });
    void fetch('/api/coach/progress?brand=' + encodeURIComponent(this.brand.id), { signal: this.requests.signal })
      .then(async response => { if (response.ok) this.aiEnabled.set((await response.json()).enabled === true); })
      .catch(() => undefined);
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
    this.draft=draft;
  }

  private handleDialogue(raw:string):boolean {
    const turn=coachTurn(raw,this.store.exercises(),this.dialogue);
    if(turn?.kind==='insight'){
      const date=localDate();
      const schedule=this.store.schedule(), weeklyPlan=this.store.weeklyPlan();
      const id=plannedRoutineId({schedule,weeklyPlan,previousWeeks:this.store.previousWeeks()},date);
      const plan=this.store.routines().find(r=>r.id===id);
      if(turn.exercise)this.dialogue.focus=turn.exercise;
      const pending=this.dialogue.draft||this.pendingSeries;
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
        this.dialogue.draft=turn.draft;
        this.dialogue.focus=turn.draft.exercise;
        this.reply(draftPrompt(turn.draft));
        break;
      case 'reply':this.reply(turn.text);break;
      case 'cancel':
        this.dialogue.draft=undefined;
        this.reply('Cancelé la serie. No se modificó tu sesión.');
        break;
      case 'confirm':
        this.recordSets(turn.draft,[turn.draft.reps]);
        break;
    }
    return true;
  }

  private recordSets({exercise,weight}:Pick<DraftSet,'exercise'|'weight'>,reps:number[]){
    if(!this.store.recordExerciseSets(exercise.id,reps,weight)){
      this.reply(this.store.actionError() ?? 'No pude registrar las series.');
      return;
    }
    this.dialogue.draft=undefined;
    this.dialogue.focus=exercise;
    this.dialogue.last={exercise,weight,reps:reps.at(-1)};
    if(this.pendingSeries?.exercise.id===exercise.id)this.pendingSeries=undefined;
    this.reply(`Sumé ${exercise.name.toLowerCase()} a tu sesión: ${reps.join(' · ')} ${reps.length === 1 ? 'repeticiones en una serie' : 'repeticiones por serie'}${weight === undefined ? '' : ` con ${this.format.format(weight)} kg`}. Cuando termines, tocá Guardar sesión.`);
  }

  send(): void {
    const raw = this.draft.trim();
    if (!raw || this.waiting() || this.dictating() || this.transcribing()) return;
    this.draft = '';
    this.dictationStatus.set('');
    this.append({ from: 'user', text: raw });
    if(this.handleDialogue(raw)){
      this.composer()?.nativeElement.focus();
      return;
    }
    const message = parseProgressMessage(raw, this.store.exercises(), this.pendingSeries);
    switch (message.kind) {
      case 'weight': {
        const today = localDate();
        const existed = this.store.weights().some(record => record.date === today);
        if (this.store.addWeight(message.weight, today)) {
          this.reply(`${existed ? 'Actualicé' : 'Registré'} tu peso de hoy: ${this.format.format(message.weight)} kg.`, 'weight');
        } else this.reply(this.store.actionError() ?? 'No pude registrar el peso.');
        break;
      }
      case 'sets': {
        this.recordSets(message,message.reps);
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
        this.endDictation('Revisá el texto antes de enviarlo.');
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
    if(this.dialogue.draft){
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
    this.dialogue.last=undefined;
    this.sessionFinished.emit();
    this.append({
      from: 'coach',
      text: `Guardé la sesión en tu historial con ${workout.sets.length} ${workout.sets.length === 1 ? 'serie completa' : 'series completas'}.`,
      workout,
    });
    this.composer()?.nativeElement.focus();
  }

  async askAi(prompt: string): Promise<void> {
    if (this.waiting() || !this.aiEnabled() || !this.sync.account()) return;
    this.waiting.set(true);
    try {
      const response = await fetch('/api/coach/progress', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ prompt, brand: this.brand.id }), signal: this.requests.signal,
      });
      const result = await response.json();
      this.reply(response.ok && typeof result.answer === 'string' ? result.answer
        : typeof result.error === 'string' ? result.error : 'La IA no pudo responder.');
    } catch {
      if (!this.requests.signal.aborted) this.reply('La IA no está disponible en este momento.');
    } finally {
      this.waiting.set(false);
      if (!this.requests.signal.aborted) this.composer()?.nativeElement.focus();
    }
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
    this.messages.update(messages => [...messages, line]);
    requestAnimationFrame(() => {
      const log = this.log()?.nativeElement;
      if (log) log.scrollTop = log.scrollHeight;
    });
  }
}
