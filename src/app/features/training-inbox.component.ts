import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SyncService } from '../core/sync.service';
import { trainingAssignmentTitle, WEEKDAY_NAMES, type TrainingTeam } from '../core/training-team';
import type { Workout } from '../core/models';

@Component({
  selector:'app-training-inbox',
  imports:[FormsModule],
  template:`
    @if (team(); as data) {
      @if (workout(); as session) {
        @if (data.trainers.length) {
          <details class="card inbox" [open]="threads().length > 0">
            <summary>Consultar a mi profe</summary>
            @for (q of threads(); track q.id) {
              <p><strong>{{ trainer(q.trainerId) }}</strong> · {{q.question}}</p>
              <p class="muted">{{q.reply || 'Esperando respuesta'}}</p>
            }
            <form (ngSubmit)="ask(session)">
              <label class="field"><span>Destinatario</span>
                <select name="recipient" [(ngModel)]="recipient" required>
                  <option [ngValue]="0">Elegí un entrenador</option>
                  @for (person of data.trainers; track person.id) { <option [ngValue]="person.id">{{ person.name }} · {{ person.email }}</option> }
                </select>
              </label>
              <label class="field"><span>Tu consulta sobre {{session.routineName}}</span>
                <textarea name="question" [(ngModel)]="question" rows="2" maxlength="1000" required></textarea>
              </label>
              <p class="muted small">Solo se envía esta consulta. Tus notas personales siguen siendo privadas.</p>
              <button type="submit" class="btn btn-secondary" [disabled]="sending() || !recipient || !question.trim()">Enviar consulta{{ recipient ? ' a ' + trainer(recipient) : '' }}</button>
              @if (message()) { <p role="status">{{message()}}</p> }
            </form>
          </details>
        }
      } @else {
        @if (pending(); as plan) {
          <section class="card inbox">
            <p class="eyebrow">Plan pendiente{{ pendingCount() > 1 ? ' · ' + pendingCount() + ' propuestas' : '' }}</p>
            <h2>{{trainer(plan.trainerId)}} te envió {{title(plan)}}</h2>
            @if (plan.week) { <p>{{days(plan.week)}}</p> }
            <button type="button" class="btn btn-primary" (click)="review.emit(plan.id)">Revisar rutina</button>
          </section>
        }
        @if (latestReply(); as q) {
          <details class="card inbox">
            <summary>{{trainer(q.trainerId)}} respondió sobre {{q.routineName}}</summary>
            <p class="muted">{{q.question}}</p>
            <p>{{q.reply}}</p>
          </details>
        }
      }
    }
  `,
  styles:[`
    :host {display:contents}
    .inbox {margin-bottom:16px; overflow-wrap:anywhere}
    .inbox p {margin:4px 0 10px}
    .inbox button {align-self:flex-start; white-space:normal; max-width:100%}
    .inbox summary {cursor:pointer; font-weight:600; padding-block:6px}
    .inbox form {display:grid; gap:10px; margin-top:10px; grid-template-columns:minmax(0,1fr)}
    .inbox .field {min-width:0}
  `],
})
export class TrainingInboxComponent {
  private readonly sync = inject(SyncService);
  readonly workout = input<Workout>();
  readonly review = output<string>();
  readonly team = signal<TrainingTeam|null>(null);
  readonly sending = signal(false);
  readonly message = signal('');
  readonly title = trainingAssignmentTitle;
  readonly pending = computed(()=>this.team()?.assignments.find(a=>!a.acceptedAt));
  readonly pendingCount = computed(()=>this.team()?.assignments.filter(a=>!a.acceptedAt).length ?? 0);
  readonly threads = computed(()=>this.team()?.questions.filter(q=>q.studentId===this.team()?.myId && q.workoutId===this.workout()?.id) ?? []);
  readonly latestReply = computed(()=>this.team()?.questions.find(q=>q.studentId===this.team()?.myId && q.reply));
  recipient = 0;
  question = '';
  private refresh?: () => Promise<void>;

  constructor() {
    effect(cleanup=>{
      const account = this.sync.account();
      this.workout();
      this.team.set(null);
      this.recipient = 0;
      this.question = '';
      this.message.set('');
      if (!account) return;
      const controller = new AbortController();
      let request = 0;
      const refresh = async () => {
        const sequence = ++request;
        try {
          const response = await fetch('/api/training?inbox=1',{signal:controller.signal,cache:'no-store'});
          if (!response.ok) return;
          const data:TrainingTeam = await response.json();
          if (controller.signal.aborted || sequence !== request) return;
          this.team.set(data);
          if (data.trainers.length===1) this.recipient = data.trainers[0].id;
          else if (!data.trainers.some(t=>t.id===this.recipient)) this.recipient=0;
        } catch { /* A local workout stays available offline. */ }
      };
      this.refresh = refresh;
      const check=()=>{if(!document.hidden && navigator.onLine) void refresh();};
      check();
      const timer=setInterval(check,45000);
      window.addEventListener('focus',check);
      window.addEventListener('online',check);
      cleanup(()=>{controller.abort();clearInterval(timer);window.removeEventListener('focus',check);window.removeEventListener('online',check);});
    });
  }

  trainer(id:number) {return this.team()?.trainers.find(t=>t.id===id)?.name ?? 'Tu profe';}
  days(week:(string|null)[]) {return WEEKDAY_NAMES.filter((_,i)=>week[i]).join(' · ');}

  async ask(workout:Workout) {
    const recipient=this.recipient, question=this.question.trim(), account=this.sync.account();
    if (!question || !recipient || this.sending()) return;
    this.sending.set(true);
    this.message.set('');
    try {
      await this.sync.syncNow();
      if (!account || this.sync.account()!==account || this.sync.status()!=='synced') throw new Error();
      const res=await fetch('/api/training/trainers/'+recipient+'/questions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({workoutId:workout.id,question})});
      if (!res.ok) throw new Error();
      this.question='';
      this.message.set('Consulta enviada.');
      await this.refresh?.();
    } catch { this.message.set('No se pudo enviar. Revisá tu conexión y el vínculo antes de reintentar.'); }
    finally {this.sending.set(false);}
  }
}
