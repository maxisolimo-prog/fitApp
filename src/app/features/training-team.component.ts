import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SyncService } from '../core/sync.service';
import { assignmentWeek, trainingAssignmentTitle, WEEKDAY_NAMES, type TrainingAssignment, type TrainingPerson, type TrainingProgress, type TrainingStudent, type TrainingTeam } from '../core/training-team';
import { WorkoutStore } from '../core/workout-store';
import type { WeeklyPlan, RoutineExercise } from '../core/models';
import { validateRoutine, weekdayIndex, localDate } from '../core/workout-utils';
import { IconComponent } from '../icon.component';
import { CoachBoardComponent } from './coach-board.component';

type TeamTab = 'students' | 'trainers';
type StudentView = 'progress' | 'assign';

@Component({
  selector: 'app-training-team',
  standalone: true,
  imports: [FormsModule, IconComponent,CoachBoardComponent],
  templateUrl: './training-team.component.html',
  styleUrl: './training-team.component.css',
})
export class TrainingTeamComponent {
  readonly store = inject(WorkoutStore);
  readonly sync = inject(SyncService);
  readonly invitation = input('');
  readonly studentsRequest = input(0);
  readonly reviewId = input('');
  readonly reviewed = output<void>();
  readonly later = output<void>();
  assignedName(plan:TrainingAssignment,id:string|null) {return plan.routines.find(r=>r.id===id)?.name ?? 'Descanso';}
  readonly openedPlan = signal('');
  readonly accountRequested = output<'login' | 'register'>();
  readonly invitationClosed = output<boolean>();
  readonly libraryRequested = output<void>();
  readonly calendarRequested = output<void>();
  readonly weightRequested = output<void>();

  readonly team = signal<TrainingTeam | null>(null);
  readonly tab = signal<TeamTab>('students');
  readonly student = signal<TrainingStudent | null>(null);
  readonly studentView = signal<StudentView>('progress');
  readonly progress = signal<TrainingProgress | null>(null);
  readonly inviteDetails = signal<Pick<TrainingPerson, 'name' | 'email'> | null>(null);
  readonly inviteError = signal('');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly inviteOpen = signal(false);
  readonly inviteLink = signal('');
  readonly canShare = typeof navigator.share === 'function';
  readonly inviteMessage = 'Te invito a entrenar conmigo. Creá tu cuenta de alumno o ingresá y aceptá la invitación. El enlace dura 7 días y es de un solo uso.';
  readonly whatsappUrl = computed(() => 'https://wa.me/?text=' + encodeURIComponent(this.inviteMessage + '\n' + this.inviteLink()));
  readonly unlinkConfirmation = signal<{ role: 'student' | 'trainer'; person: TrainingPerson } | null>(null);
  readonly replaceConfirmation = signal<{ id: string; baseline: WeeklyPlan } | null>(null);
  readonly hasWeek = computed(() => this.store.weeklyPlan().some(Boolean));
  readonly assignmentTitle = trainingAssignmentTitle;
  readonly weekdayNames = WEEKDAY_NAMES;
  readonly assignmentWeekdays = signal<number[]>([]);
  inviteEmail = '';
  assignmentKind: 'routine' | 'recurring' | 'week' = 'recurring';
  routineId = '';
  readonly filter = signal('all');
  readonly roster = computed(() => (this.team()?.students ?? []).filter(person => {
    const week = person.weekly;
    switch (this.filter()) {
      case 'pending':return week.pending>0;
      case 'inactive':return !week.completed && !week.partial;
      case 'questions':return this.queries(person.id).some(q=>!q.reply);
      default:return true;
    }
  }));
  readonly drafts = new Map<number,RoutineExercise[]>();
  extraStudents = new Set<number>();
  private attempts = new Map<number,{key:string;id:string;sent:boolean}>();
  replies:Record<number,string> = {};
  failed: string[] = [];
  queries(studentId:number) {
    const team = this.team();
    return team?.questions.filter(q=>q.studentId===studentId && q.trainerId===team.myId) ?? [];
  }
  unanswered(studentId:number) {return this.queries(studentId).filter(q=>!q.reply).length;}
  messages(trainerId:number) {
    const team=this.team();
    return team?.questions.filter(q=>q.trainerId===trainerId && q.studentId===team.myId) ?? [];
  }
  answer(id:number) {
    const reply=this.replies[id]?.trim();
    if (!reply) return;
    void this.run(async()=>{
      await this.request('/questions/'+id+'/reply',{method:'PUT',body:JSON.stringify({reply})});
      delete this.replies[id];
      this.notice.set('Respuesta enviada.');
      await this.refresh();
    });
  }
  exerciseName(id:string) {return this.store.exercises().find(ex=>ex.id===id)?.name ?? id;}
  routineName(id:string|null) {return this.store.routines().find(r=>r.id===id)?.name ?? 'Descanso';}
  exceptions(plan:TrainingAssignment) {
    return this.store.schedule().filter(s=>s.date>=localDate() && (plan.weekMode!=='merge' || plan.week?.[weekdayIndex(s.date)]));
  }
  changeTemplate() {
    this.drafts.clear();
    this.extraStudents.clear();
    this.attempts.clear();
    this.failed=[];
    this.notice.set('');
  }
  selectExtra(id:number,selected:boolean) {
    if (selected) this.extraStudents.add(id);
    else this.extraStudents.delete(id);
  }
  recipients() {
    return this.team()?.students.filter(s=>s.id===this.student()?.id || this.extraStudents.has(s.id)) ?? [];
  }
  entries(id:number) {
    if (!this.drafts.has(id)) {
      const routine=this.store.routines().find(r=>r.id===this.routineId);
      if (routine) this.drafts.set(id,routine.exercises.map(entry=>({...entry})));
    }
    return this.drafts.get(id) ?? [];
  }
  changeExercise(entry:RoutineExercise,id:string) {
    const timed=this.store.exercises().find(ex=>ex.id===id)?.tracking==='duration';
    entry.exerciseId=id;
    entry.weight=0;
    entry.reps=timed?0:10;
    if(timed) entry.durationSeconds=60;
    else delete entry.durationSeconds;
  }
  addExercise(studentId:number) {
    const entries=this.entries(studentId);
    const next=this.store.exercises().find(ex=>!entries.some(e=>e.exerciseId===ex.id));
    if(!next) return;
    const entry={exerciseId:next.id,sets:3,reps:10,weight:0,restSeconds:60};
    this.changeExercise(entry,next.id);
    entries.push(entry);
  }

  constructor() {
    effect(() => {
      if (this.studentsRequest()) this.showTab('students');
    });
    effect(onCleanup => {
      const account = this.sync.account();
      const invitation = this.invitation();
      this.inviteDetails.set(null);
      this.inviteError.set('');
      const controller = new AbortController();
      if (account && invitation) {
        void this.request<Pick<TrainingPerson, 'name' | 'email'>>(`/invites/${encodeURIComponent(invitation)}`, { signal: controller.signal })
          .then(person => { if (!controller.signal.aborted) this.inviteDetails.set(person); })
          .catch(error => { if (!controller.signal.aborted) this.inviteError.set(this.message(error)); });
      }
      onCleanup(() => controller.abort());
    });
    effect(onCleanup => {
      const account = this.sync.account();
      this.team.set(null);
      this.changeTemplate();
      this.replies={};
      this.student.set(null);
      this.inviteLink.set('');
      if (!account) return;
      const controller = new AbortController();
      void this.refresh(true, controller.signal).catch(error => {
        if (!controller.signal.aborted) this.error.set(this.message(error));
      });
      onCleanup(() => controller.abort());
    });
  }

  initials(name: string): string {
    return name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase('es');
  }

  date(value: string): string {
    const date = value.includes('T') ? value : `${value}T12:00:00`;
    return new Intl.DateTimeFormat('es-AR', { dateStyle: 'medium' }).format(new Date(date));
  }

  number(value: number): string {
    return new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(value);
  }

  showTab(tab: TeamTab): void {
    this.tab.set(tab);
    this.student.set(null);
    this.unlinkConfirmation.set(null);
    this.error.set('');
    this.notice.set('');
  }

  inviteWhatsApp(): void {
    if (this.busy()) return;
    this.showTab('students');
    this.inviteEmail = '';
    this.inviteLink.set('');
    this.inviteOpen.set(true);
    void this.createInvite(true);
  }

  async createInvite(whatsapp = false): Promise<void> {
    if (this.inviteLink()) return;
    await this.run(async () => {
      const account = this.sync.account();
      const email = this.inviteEmail.trim();
      const { token } = await this.request<{ token: string }>('/invites', { method: 'POST', body: JSON.stringify(email ? { email } : { mode: 'link' }) });
      if (!account || this.sync.account() !== account) return;
      const url = new URL(location.pathname, location.origin);
      url.hash = `invitacion=${token}`;
      this.inviteLink.set(url.href);
      if (whatsapp) window.open(this.whatsappUrl(), '_blank', 'noopener,noreferrer');
    });
  }

  async shareInvite(): Promise<void> {
    try {
      await navigator.share({ text: this.inviteMessage, url: this.inviteLink() });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) this.notice.set('Copiá el enlace para compartirlo.');
    }
  }

  async copyInvite(field: HTMLInputElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.inviteLink());
      this.notice.set('Enlace copiado.');
    } catch {
      field.focus();
      field.select();
      this.notice.set('Copiá el enlace seleccionado para compartirlo.');
    }
  }

  acceptInvite(): void {
    void this.run(async () => {
      await this.request('/invites/accept', { method: 'POST', body: JSON.stringify({ token: this.invitation() }) });
      this.tab.set('trainers');
      this.notice.set('Vinculación aceptada.');
      this.invitationClosed.emit(true);
      await this.refresh();
    });
  }

  openStudent(student: TrainingStudent, view: StudentView): void {
    if (this.student()?.id!==student.id) {
      this.changeTemplate();
      this.routineId='';
      this.assignmentWeekdays.set([]);
      this.assignmentKind='recurring';
    }
    this.student.set(student);
    this.studentView.set(view);
    this.progress.set(null);
    this.unlinkConfirmation.set(null);
    this.error.set('');
    this.notice.set('');
    if (view === 'progress') {
      void this.run(async () => {
        const progress = await this.request<TrainingProgress>(`/students/${student.id}/progress`);
        if (this.student()?.id === student.id) this.progress.set(progress);
      });
    }
  }

  sendAssignment(student: TrainingStudent): void {
    void this.run(async () => {
      await this.sync.syncNow();
      if (this.sync.status() !== 'synced') throw new Error('Sincronizá tus rutinas antes de asignarlas.');
      const payload = this.assignmentKind === 'week' ? { kind: 'week' } : {
        kind: this.assignmentKind, routineId: this.routineId,
        ...(this.assignmentKind === 'recurring' ? { weekdays: this.assignmentWeekdays() } : {}),
      };
      const people = this.assignmentKind==='week' ? [student] : this.recipients();
      const template = this.store.routines().find(r=>r.id===this.routineId);
      const batch = people.map(person=>{
        const exercises = this.assignmentKind==='week' ? undefined : this.entries(person.id);
        if (exercises && (!template || !validateRoutine({...template,exercises}) || exercises.reduce((sum,e)=>sum+e.sets,0)>500))
          throw new Error('Revisá los ejercicios y valores de '+person.name+'.');
        return {person, body:{ ...payload,exercises }};
      });
      this.failed=[];
      let title='', reason='';
      for(const {person,body} of batch) {
        const key=JSON.stringify(body);
        let attempt=this.attempts.get(person.id);
        if(!attempt || attempt.key!==key) {
          const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
          attempt={key,id,sent:false};
          this.attempts.set(person.id,attempt);
        }
        if(attempt.sent) continue;
        try {
          const assigned=await this.request<{title:string}>('/students/'+person.id+'/assignments',{
            method:'POST',body:JSON.stringify({...body,requestId:attempt.id}),
          });
          attempt.sent=true;
          title=assigned.title;
        } catch(error) {
          this.failed.push(person.name);
          reason=this.message(error);
        }
      }
      if (this.failed.length) throw new Error('Pendientes de envío · '+this.failed.join(', ')+'. '+reason);
      this.notice.set('Asignaste '+(title || 'la rutina')+' a '+people.map(p=>p.name).join(', ')+'.');
      await this.refresh();
    });
  }

  toggleAssignmentDay(day: number, checked: boolean): void {
    this.assignmentWeekdays.update(days => checked ? [...new Set([...days, day])].sort((a, b) => a - b) : days.filter(value => value !== day));
  }

  setWeightSharing(trainer: TrainingPerson): void {
    void this.run(async () => {
      const shareWeight = !trainer.sharesWeight;
      await this.request(`/trainers/${trainer.id}/weight`, { method: 'PUT', body: JSON.stringify({ shareWeight }) });
      this.notice.set(shareWeight ? 'Compartís tu medición de peso más reciente.' : 'Dejaste de compartir tu peso.');
      await this.refresh();
    });
  }

  unlink(): void {
    const current = this.unlinkConfirmation();
    if (!current) return;
    void this.run(async () => {
      await this.request(`/links/${current.role}/${current.person.id}`, { method: 'DELETE', body: '{}' });
      this.unlinkConfirmation.set(null);
      this.student.set(null);
      this.notice.set('Vínculo eliminado.');
      await this.refresh();
    });
  }

  saved(assignment: TrainingAssignment): boolean {
    return !!assignment.acceptedAt || assignment.routines.every(routine => this.store.routines().some(entry => routine.id === entry.id));
  }

  scheduledDays(assignment: TrainingAssignment): string {
    return WEEKDAY_NAMES.filter((_, index) => assignment.week?.[index]).join(' · ');
  }

  assignmentsFor(trainerId: number): TrainingAssignment[] {
    return this.team()?.assignments.filter(assignment => assignment.trainerId === trainerId) ?? [];
  }

  saveAssignment(assignment: TrainingAssignment): void {
    const baseline = [...this.store.weeklyPlan()];
    const week = assignmentWeek(assignment, baseline);
    const confirmation = this.replaceConfirmation();
    if (week && baseline.some((slot, index) => slot !== null && slot !== week[index]) && confirmation?.id !== assignment.id) {
      this.replaceConfirmation.set({ id: assignment.id, baseline });
      return;
    }
    this.replaceConfirmation.set(null);
    void this.run(async () => {
      await this.sync.syncNow();
      if (this.sync.status() !== 'synced') throw new Error('Sincronizá tu cuenta antes de guardar la asignación.');
      if (!this.store.importTrainingAssignment(assignment, confirmation?.id === assignment.id ? confirmation.baseline : undefined)) {
        throw new Error(this.store.actionError() ?? 'No pudimos guardar la asignación.');
      }
      await this.sync.syncNow();
      this.notice.set(this.sync.status() === 'synced' ? 'Asignación guardada en tu cuenta.' : 'Asignación guardada en el dispositivo. Revisá la sincronización en Perfil.');
    });
  }

  async refresh(preferTrainers = false, signal?: AbortSignal): Promise<void> {
    const teams = await this.request<TrainingTeam>('', { signal });
    if (signal?.aborted) return;
    this.team.set(teams);
    const review = this.reviewId();
    if (review && teams.assignments.some(a=>a.id===review)) {
      this.tab.set('trainers');
      this.openedPlan.set(review);
      this.reviewed.emit();
      setTimeout(()=>document.getElementById('plan-'+review)?.scrollIntoView({block:'center'}));
    }
    if (preferTrainers && !this.studentsRequest() && teams.trainers.length && !teams.students.length) this.tab.set('trainers');
    const selectedId = this.student()?.id;
    if (selectedId) this.student.set(teams.students.find(student => student.id === selectedId) ?? null);
  }

  reload(): void { void this.run(() => this.refresh()); }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try { await action(); }
    catch (error) { this.error.set(this.message(error)); }
    finally { this.busy.set(false); }
  }

  private async request<T = void>(path: string, options?: RequestInit): Promise<T> {
    const response = await fetch(`/api/training${path}`, { ...options, credentials: 'same-origin',
      headers: options?.body ? { 'Content-Type': 'application/json' } : undefined });
    if (response.status === 401) void this.sync.init();
    if (!response.ok) {
      const details = await response.json().catch(() => null);
      throw new Error(details?.error ?? 'No pudimos conectar con el servidor.');
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  private message(error: unknown): string {
    return error instanceof Error && error.message !== 'Failed to fetch' ? error.message : 'No pudimos conectar con el servidor.';
  }
}
