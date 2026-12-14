import {warm} from './core/coach-engine';
import { Component, computed, effect, inject, signal, untracked, viewChild, OnDestroy, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IconComponent } from './icon.component';
import { WorkoutStore, type WorkoutSubstitution } from './core/workout-store';
import { SyncService, type GoogleIntent, type GoogleStatus, type SyncStatus } from './core/sync.service';
import { SwUpdate } from '@angular/service-worker';
import { BODY_WEIGHT, FREE_WORKOUT_ROUTINE_ID, PROFILE_HEIGHT, deserializeState, formatDuration, workoutTimedSeconds, estimateRoutineMinutes, lastSetsFor, localDate, parseLocalDate, parseSessionSwaps, personalRecords, plannedRoutineId, recordSwap, setPauses, startOfWeek, swapOrigin, suggestProgression, suggestWeeklyPlan, weekDates, workoutSummaryText, workoutVolume, workoutDurationMinutes, type ProgressionSuggestion, type SessionSwaps } from './core/workout-utils';
import { MOVEMENT_LABELS, substitutesFor } from './core/movements';
import { Routine, Profile, Workout, Exercise, WorkoutSet, WeeklyPlan } from './core/models';
import { RoutineEditorComponent } from './features/routine-editor.component';
import { ExerciseDetailComponent } from './features/exercise-detail.component';
import { ExerciseThumbComponent } from './features/exercise-thumb.component';
import { ExerciseFavoriteComponent } from './features/exercise-favorite.component';
import { WeeklyMusclesComponent } from './features/weekly-muscles.component';
import { BodySpriteComponent } from './features/body-sprite';
import { BRAND } from './brands/brand.token';
import { BackClose, type BackLayer } from './back-close';
import { EXERCISE_MEDIA } from './core/exercise-media';
import { isBodyweight, loadAction, loadHint } from './load-hint';
import { TrainingProgramComponent } from './features/training-program.component';
import { copyRoutineDraft, filterRoutineLibrary, normalizeSearch } from './core/routine-library';
import { progressPeriodLabel, progressPeriods, progressPeriodStart, type ProgressPeriod } from './core/progress-period';
import { WeightProgressComponent } from './features/weight-progress.component';
import { ProgressChatComponent } from './features/progress-chat.component';
import { suggestStarterWeek } from './core/starter-week';
import { MIN_PASSWORD_LENGTH } from './core/account-password';
import {GymLiveComponent} from './features/gym-live';
import { GymComponent } from './features/gym';
import { TrainingTeamComponent } from './features/training-team.component';
import { TrainingInboxComponent } from './features/training-inbox.component';
import { AdminComponent } from './features/admin.component';
import { EXTRA_ROUTINE_COVERS } from './core/seed';
import { WEEKDAY_NAMES } from './core/training-team';

const firstUseViews = ['welcome', 'setup', 'first-week'] as const;
type FirstUseView = typeof firstUseViews[number];
type View = 'home'|'routines'|'calendar'|'progress'|'weight'|'coach'|'library'|'profile'|'workout'|'editor'|'team'|'gym'|'admin'|FirstUseView;
const TEAM_INVITE_KEY = 'fitapp-pending-training-invite';
type ExerciseSheetTab = 'overview'|'instructions'|'progress';
type ExerciseSheetSource = 'routine'|'session'|'program'|'history';

/** Dónde quedó el Coach IA flotante. Clave propia en localStorage: no forma parte de `FitAppState`. */
interface CoachFabPlace { side: 'left' | 'right'; top: number }
const COACH_FAB_KEY = 'fitapp-coach-fab';
function loadCoachFabPlace(): CoachFabPlace | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(COACH_FAB_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return null;
    const { side, top } = raw as Record<string, unknown>;
    if ((side === 'left' || side === 'right') && typeof top === 'number' && Number.isFinite(top) && top >= 0 && top <= 10000) {
      return { side, top: Math.round(top) };
    }
  } catch { /* sin almacenamiento o valor roto: posición por defecto */ }
  return null;
}

@Component({
  selector:'app-root', standalone:true,
  imports:[GymLiveComponent,GymComponent, CommonModule, FormsModule, IconComponent, RoutineEditorComponent, ExerciseDetailComponent, ExerciseThumbComponent, ExerciseFavoriteComponent, BodySpriteComponent, WeeklyMusclesComponent, TrainingProgramComponent, WeightProgressComponent, ProgressChatComponent, TrainingTeamComponent, TrainingInboxComponent, AdminComponent],
  templateUrl:'./app.component.html'
})
export class AppComponent implements OnDestroy {
  readonly routineEditor = viewChild(RoutineEditorComponent);
  readonly programEditor = viewChild(TrainingProgramComponent);
  readonly store = inject(WorkoutStore);
  readonly exerciseMedia = EXERCISE_MEDIA;
  readonly durationLabel = formatDuration;
  readonly timedSeconds = workoutTimedSeconds;
  onlyAnimated = false;
  onlyFavorites = false;
  minutesPart(seconds: number) { return Math.floor(seconds / 60); }
  secondsPart(seconds: number) { return seconds % 60; }
  updateDuration(index: number, part: 'minutes' | 'seconds', value: string, event: Event) {
    const current = this.store.activeWorkout()!.sets[index].durationSeconds!;
    const n = Number(value);
    const seconds = part === 'minutes' ? n * 60 + current % 60 : Math.floor(current / 60) * 60 + n;
    if (!value.trim() || !Number.isInteger(n) || n < 0 || (part === 'seconds' && n > 59) || !this.store.updateDuration(index, seconds)) {
      (event.target as HTMLInputElement).value = String(part === 'minutes' ? Math.floor(current / 60) : current % 60);
      this.notify('Ingresá una duración entre 1 segundo y 600 minutos.');
    }
  }
  /** Marca activa: nombre, logo y funciones disponibles. No cambia con la app abierta. */
  readonly brand = inject(BRAND);
  readonly nav: {id:View; label:string; icon:string}[] = [
    {id:'home', label:'Mi espacio', icon:'home'},
    {id:'routines', label:'Mis rutinas', icon:'dumbbell'},
    {id:'calendar', label:'Calendario', icon:'calendar'},
    {id:'progress', label:'Mi progreso', icon:'chart'},
    {id:'library', label:'Biblioteca', icon:'book'},
  ];
  readonly view = signal<View>(this.initialView());
  readonly firstUse = computed(() => firstUseViews.some(view => view === this.view()));
  readonly navView = computed(() => ['weight', 'coach'].includes(this.view()) ? 'progress' : this.view());
  readonly today = localDate();
  readonly now = signal(Date.now());
  readonly toast = signal('');
  /** Acción que ofrece el aviso mientras está a la vista (por ejemplo, "Deshacer"). */
  readonly toastAction = signal<{ label: string; run: () => void; available?: () => boolean } | null>(null);
  readonly online = signal(navigator.onLine);
  readonly selectedRoutine = signal<Routine|null>(null);
  readonly selectedExercise = signal<Exercise|null>(null);
  readonly selectedHistory = signal<Workout|null>(null);
  readonly exerciseSheet = signal<{exercise: Exercise; source: ExerciseSheetSource; initialTab: ExerciseSheetTab}|null>(null);
  /** Hay una hoja abierta: lo de atrás queda inactivo para el teclado y los lectores de pantalla. */
  readonly sheetOpen = computed(() => !!this.exerciseSheet() || !!this.substituteOptions());
  /** Serie de la sesión cuyo comentario se está escribiendo (su posición en la sesión). */
  readonly noteEditing = signal<number|null>(null);
  /** Entrenamiento abierto en el historial: segundos desde la serie anterior, y si alguna serie tiene hora. */
  readonly historyPauses = computed(() => { const workout = this.selectedHistory(); return workout ? setPauses(workout) : []; });
  readonly historyHasTimes = computed(() => this.selectedHistory()?.sets.some(set => !!set.completedAt) ?? false);
  readonly historyFirstSets = computed(() => {
    const seen = new Set<string>();
    return (this.selectedHistory()?.sets ?? []).map(set => {
      if (seen.has(set.exerciseId)) return false;
      seen.add(set.exerciseId);
      return true;
    });
  });
  readonly progressPeriods = progressPeriods;
  readonly progressPeriodLabel = progressPeriodLabel;
  readonly historyPeriod = signal<ProgressPeriod>('all');
  readonly filteredHistory = computed(() => {
    const history = this.store.history();
    const start = progressPeriodStart(this.historyPeriod());
    if (!start) return history;
    const end = localDate();
    return history.filter(workout => {
      const date = localDate(new Date(workout.finishedAt ?? workout.startedAt));
      return date >= start && date <= end;
    });
  });
  /** Ejercicio de la sesión que se está por cambiar (hoja "Cambiar ejercicio"). */
  readonly substituting = signal<Exercise|null>(null);
  readonly pendingSwapSets = computed(() => this.store.activeWorkout()?.sets.filter(set => set.exerciseId === this.substituting()?.id && !set.completed).length ?? 0);
  /** Reemplazos hechos en la sesión en curso: el reemplazo hereda el descanso y el objetivo del ejercicio que reemplazó. */
  readonly sessionSwaps = signal<SessionSwaps|null>(this.savedSwaps());
  /** Con qué se puede reemplazar: primero el mismo movimiento, después el mismo grupo muscular. */
  readonly substituteOptions = computed(() => {
    const from = this.substituting(), workout = this.store.activeWorkout();
    if (!from || !workout) return null;
    const inSession = new Set(workout.sets.map(set => set.exerciseId));
    const row = (exercise: Exercise) => {
      const last = lastSetsFor(this.store.history(), exercise.id)[0];
      const hint = loadHint(exercise.equipment);
      return { exercise, used: inSession.has(exercise.id), last: !last ? '' : last.durationSeconds !== undefined ? formatDuration(last.durationSeconds) : last.weight > 0 ? `${this.fmt(last.weight)} kg × ${last.reps}${hint ? ` (${hint})` : ''}` : `${last.reps} repeticiones` };
    };
    const { sameMovement, sameGroup } = substitutesFor(from, this.store.exercises());
    return [
      { title: 'Mismo movimiento', detail: MOVEMENT_LABELS[from.movement], rows: sameMovement.map(row) },
      { title: 'Mismo grupo muscular', detail: from.muscle, rows: sameGroup.map(row) },
    ].filter(section => section.rows.length);
  });
  private sheetTrigger: HTMLElement|null = null;
  readonly confirmation = signal<'discard'|'delete'|'import'|'partial'|'logout'|null>(null);
  readonly loggingOut = signal(false);
  readonly weekOffset = signal(0);
  readonly restUntil = signal(this.savedRest());
  readonly restSeconds = computed(() => Math.max(0, Math.ceil((this.restUntil() - this.now())/1000)));
  readonly weeks = computed(() => { const date = new Date(); date.setDate(date.getDate()+7*this.weekOffset()); return weekDates(date); });
  readonly thisWeek = weekDates(new Date());
  readonly weekWorkouts = computed(() => this.store.history().filter(w => this.thisWeek.includes(localDate(new Date(w.finishedAt!)))));
  readonly weekCount = computed(() => this.weekWorkouts().length);
  readonly weekMinutes = computed(() => this.weekWorkouts().reduce((s,w) => s+workoutDurationMinutes(w),0));
  readonly totalVolume = computed(() => this.store.history().reduce((s,w) => s+workoutVolume(w),0));
  readonly goalPercent = computed(() => Math.min(100,Math.round(this.weekCount()/this.store.profile().weeklyGoal*100)));
  /** What today holds: a planned routine, an explicit rest day, or nothing planned at all. */
  readonly todayPlan = computed<'routine'|'rest'|'none'>(() => {
    if (this.plannedRoutine(this.today)) return 'routine';
    return this.hasAnyPlan() ? 'rest' : 'none';
  });
  readonly hasAnyPlan = computed(() => this.store.weeklyPlan().some(slot => slot !== null) || this.store.schedule().some(entry => entry.date >= this.today));
  readonly suggestedRoutine = computed(() =>
    this.plannedRoutine(this.today) ?? this.store.routines().find(r => r.id === 'full-body') ?? this.store.routines()[0]);
  readonly finishedToday = computed(() => {
    const planned = this.plannedRoutine(this.today);
    const matches = this.workoutsOn(this.today).filter(w => planned ? w.routineId === planned.id : true);
    return matches.find(w => !w.partial) ?? matches[0];
  });
  readonly monthProgress = computed(() => {
    const start = progressPeriodStart(4);
    const weights = this.store.weights().filter(w => w.date >= start && w.date <= this.today);
    const latest = weights.at(-1)?.weight;
    const change = weights.length > 1 ? Math.round((latest! - weights[0].weight)*100)/100 : undefined;
    const sessions = this.store.history().filter(w => {
      const date = localDate(new Date(w.finishedAt!));
      return date >= start && date <= this.today;
    });
    const ids = [...new Set([...this.store.favoriteExerciseIds(), ...sessions.flatMap(w => w.sets.map(s=>s.exerciseId))])];
    const exercises = ids.flatMap(id => {
      const values = sessions.flatMap(w => {
        const sets = w.sets.filter(s => s.exerciseId === id && s.completed && !warm(s) && s.durationSeconds === undefined);
        return sets.length ? [(id==='assisted-pull-up'?Math.min:Math.max)(...sets.map(s => s.weight))] : [];
      });
      return values.length ? [{ exercise:this.exercise(id), first:values.at(-1)!, last:values[0], count:values.length }] : [];
    });
    return {latest,change,exercises:exercises.slice(0,3)};
  });
  readonly nextPlanned = computed(() => {
    const schedule = this.store.schedule();
    const overrides = new Set(schedule.map(entry => entry.date));
    let next = schedule.find(entry => entry.date > this.today && entry.routineId && this.routine(entry.routineId))?.date;
    for (let offset = 1; offset <= 7; offset++) {
      const day = parseLocalDate(this.today)!;
      day.setDate(day.getDate() + offset);
      const weekday = (day.getDay() + 6) % 7;
      const routineId = this.store.weeklyPlan()[weekday];
      if (!routineId || !this.routine(routineId)) continue;
      while (overrides.has(localDate(day))) day.setDate(day.getDate() + 7);
      const date = localDate(day);
      if (!next || date < next) next = date;
    }
    const routine = next ? this.plannedRoutine(next) : undefined;
    return next && routine ? {date: next, routine} : null;
  });
  readonly showSessionPill = computed(() => !!this.store.activeWorkout() && !this.firstUse() && !['home', 'workout', 'coach'].includes(this.view()));
  /** Coach IA flotante: se arrastra, se pega al borde más cercano y recuerda el lugar en este dispositivo. */
  readonly showCoachFab = computed(() => !this.firstUse() && !['gym','admin','coach', 'workout', 'editor', 'team', 'calendar', 'progress', 'weight'].includes(this.view())
    && !this.selectedRoutine() && !this.selectedExercise());
  readonly coachFabPlace = signal<CoachFabPlace | null>(loadCoachFabPlace());
  readonly coachFabDrag = signal<{ left: number; top: number } | null>(null);
  readonly coachFabTop = computed(() => {
    const drag = this.coachFabDrag();
    if (drag) return `${drag.top}px`;
    const place = this.coachFabPlace();
    return place ? `clamp(72px, ${place.top}px, calc(100dvh - var(--bottom-nav) - 72px))` : null;
  });
  private coachFabStart: { x: number; y: number; left: number; top: number; pointer: number } | null = null;
  private coachFabMoved = false;
  readonly calendarMode = signal<'week'|'month'>('week');
  readonly reviewAssignment = signal('');
  reviewTraining(id:string) {
    this.reviewAssignment.set(id);
    this.navigate('team');
  }
  readonly monthOffset = signal(0);
  readonly selectedDate = signal(localDate());
  readonly weekdayNames = WEEKDAY_NAMES;
  /** Month grid starting on Monday; null cells pad the first week. */
  readonly monthCells = computed(() => {
    const now = new Date();
    const first = new Date(now.getFullYear(), now.getMonth() + this.monthOffset(), 1, 12);
    const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const pad = (first.getDay() + 6) % 7;
    return [...Array.from({ length: pad }, () => null), ...Array.from({ length: days }, (_, i) => localDate(new Date(first.getFullYear(), first.getMonth(), i + 1, 12)))];
  });
  readonly monthLabel = computed(() => {
    const now = new Date();
    const label = new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric' }).format(new Date(now.getFullYear(), now.getMonth() + this.monthOffset(), 1, 12));
    return label.charAt(0).toUpperCase() + label.slice(1);
  });
  readonly completedSets = computed(() => this.store.activeWorkout()?.sets.filter(s=>s.completed).length ?? 0);
  readonly freeWorkoutId = FREE_WORKOUT_ROUTINE_ID;
  readonly freePickerOpen = signal(false);
  readonly freeExerciseQuery = signal('');
  readonly freeExerciseOptions = computed(() => {
    const used = new Set(this.store.activeWorkout()?.sets.map(set => set.exerciseId));
    const terms = normalizeSearch(this.freeExerciseQuery()).split(/\s+/).filter(Boolean);
    return this.store.exercises().filter(exercise => !used.has(exercise.id)
      && terms.every(term => normalizeSearch(`${exercise.name} ${exercise.muscle} ${exercise.equipment}`).includes(term)));
  });
  /** Avance de la sesión en curso, de 0 a 100. */
  readonly sessionPercent = computed(() => { const total = this.store.activeWorkout()?.sets.length ?? 0; return total ? Math.round(this.completedSets() / total * 100) : 0; });
  readonly elapsed = computed(() => { const w=this.store.activeWorkout(); return w ? Math.max(0,Math.floor((this.now()-Date.parse(w.startedAt))/1000)) : 0; });
  readonly workoutGroups = computed(() => {
    const w=this.store.activeWorkout(); if (!w) return [];
    const routine = this.routine(w.routineId);
    return [...new Set(w.sets.map(s=>s.exerciseId))].map(id=>{
      const sets=w.sets.map((set,index)=>({set,index})).filter(s=>s.set.exerciseId===id);
      // Dónde se ofrece comentar: la última serie completada del ejercicio que todavía no tiene comentario.
      const comment=sets.filter(row=>row.set.completed&&row.set.completedAt&&!row.set.note)
        .reduce<{set:WorkoutSet;index:number}|null>((last,row)=>!last||row.set.completedAt!>=last.set.completedAt!?row:last,null);
      const initialLoad = routine?.exercises.find(entry => entry.exerciseId === id)?.weight;
      return {id,exercise:this.exercise(id),sets,comment,initialLoad};
    });
  });
  readonly sessionView = signal<'list'|'focus'>(this.savedSessionView());
  readonly focusedExercise = signal('');
  readonly focusedIndex = computed(() => {
    const groups=this.workoutGroups();const index=groups.findIndex(g=>g.id===this.focusedExercise());
    return index>=0?index:Math.max(0,groups.findIndex(g=>g.sets.some(s=>!s.set.completed)));
  });
  readonly visibleWorkoutGroups = computed(() => this.sessionView()==='list'?this.workoutGroups():this.workoutGroups().slice(this.focusedIndex(),this.focusedIndex()+1));
  setSessionView(mode:'list'|'focus'){this.sessionView.set(mode);try{localStorage.setItem('fitapp-session-view',mode);}catch{}}
  savedSessionView():'list'|'focus'{try{return localStorage.getItem('fitapp-session-view')==='focus'?'focus':'list';}catch{return 'list';}}
  focusExercise(index:number){const group=this.workoutGroups()[index];if(!group)return;this.focusedExercise.set(group.id);this.noteEditing.set(null);setTimeout(()=>document.querySelector<HTMLElement>('.focus-nav')?.focus());}
  search=''; muscle='Todos'; routineFilter='Todas'; routineSearch='';
  copySourceName:string|null=null;
  calendarDate=this.today; calendarRoutine='full-body'; calendarForm=false;
  weeklyScheduleOpen = false;
  repeatWeekly = false;
  repeatDays: number[] = [];
  repeatBaseline: WeeklyPlan | null = null;
  weeklyRoutineDraft: {days: number[]; routineId: string} | null = null;
  toggleRepeatDay(day:number) {
    this.repeatDays = this.repeatDays.includes(day) ? this.repeatDays.filter(d=>d!==day) : [...this.repeatDays,day].sort();
    this.repeatBaseline = null;
  }
  repeatExceptions() {
    return this.store.schedule().filter(s=>s.date >= this.today && this.repeatDays.includes((parseLocalDate(s.date)!.getDay()+6)%7));
  }
  profileDraft: Profile = this.view() === 'setup' ? this.setupProfileDraft() : { ...this.store.profile() };
  profileError = '';
  readonly profileHeight = PROFILE_HEIGHT;
  readonly bodyWeight = BODY_WEIGHT;
  initialWeight: number | null = null;
  readonly welcomeForm = signal(false);
  readonly starterWeek = computed(() => suggestStarterWeek(this.store.profile(), this.store.exercises()));
  readonly editedFirstWeek = signal<WeeklyPlan | null>(null);
  readonly firstWeek = computed(() => this.editedFirstWeek() ?? this.starterWeek().plan);
  readonly firstWeekRoutines = computed(() => {
    const saved = this.store.routines();
    const proposed = this.starterWeek().routines;
    const ids = new Set(proposed.map(routine => routine.id));
    return [...proposed.map(routine => saved.find(entry => entry.id === routine.id) ?? routine), ...saved.filter(routine => !ids.has(routine.id))];
  });
  readonly firstWeekEditing = signal(false);
  readonly firstWeekError = signal('');
  readonly firstWeekReplacement = signal<WeeklyPlan | null>(null);
  readonly firstWeekSession = computed(() => {
    const firstId = this.firstWeek().find(id => id !== null);
    return this.firstWeekRoutines().find(routine => routine.id === firstId);
  });
  readonly firstWeekRows = computed(() => this.firstWeek().map((id, index) => {
    const routine = this.firstWeekRoutines().find(entry => entry.id === id);
    return { day: this.weekdayNames[index], routine, minutes: routine ? this.estimate(routine) : 0 };
  }));
  weightValue: number|null=null; weightDate=this.today; weightError='';
  editingRoutine: Routine|null=null;
  editingLoadFor: string|null=null;
  private pendingImport = '';
  readonly importPreview = signal<{ sessions: number; measurements: number; routines: number; scheduled: number; active: boolean } | null>(null);
  readonly importError = signal('');
  /** Chrome/Edge (Android, desktop) hand us this event so a button can open the native install dialog. */
  readonly installPrompt = signal<{ prompt(): Promise<unknown>; userChoice: Promise<{ outcome: string }> } | null>(null);
  readonly installed = signal(typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true));
  /** iPhone/iPad: Apple only allows installing from the Share menu, never from a button. */
  readonly isIos = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  readonly installHelp = signal(false);
  private interval = setInterval(()=>this.now.set(Date.now()),1000);
  private toastTimer: ReturnType<typeof setTimeout>|undefined;

  private lastFocus: HTMLElement|null=null;
  readonly lastWorkout = computed(() => this.store.history()[0] ?? null);
  readonly recentWeights = computed(() => this.store.weights().slice(-8).reverse());
  readonly levels = ['Principiante','Intermedio','Avanzado'] as const;
  readonly routineFilters = ['Todas','Principiante','Intermedio','Avanzado','Mis creaciones'];
  private readonly numberFormat = new Intl.NumberFormat('es-AR',{maximumFractionDigits:2});

  readonly sync = inject(SyncService);
  readonly admin = signal<boolean | null>(null);
  readonly gymKey=signal(0);
  gymRoutine='';
  openGym(routine=''){this.gymRoutine=routine;this.navigate('gym',()=>this.gymKey.update(k=>k+1));}
  readonly accountMenu = signal(false);
  readonly studentsRequest = signal(0);

  @HostListener('document:click', ['$event.target'])
  @HostListener('document:focusin', ['$event.target'])
  closeMenuOutside(target: EventTarget | null) {
    if (this.accountMenu() && !(target instanceof Element && target.closest('.account-tools'))) this.accountMenu.set(false);
  }

  openAccess(mode: 'login' | 'register') {
    this.navigate('profile', () => this.setAccountMode(mode));
  }

  openStudents() {
    this.navigate('team', () => {
      this.teamAccess.set(false);
      this.reviewAssignment.set('');
      this.studentsRequest.update(value => value + 1);
    });
  }
  private lastTrainingAction = 0;
  @HostListener('document:pointerdown')
  @HostListener('document:keydown')
  trackTrainingAction() {
    if (this.view()==='workout') this.lastTrainingAction = Date.now();
  }
  private readonly swUpdate = inject(SwUpdate);
  private userInteracted = false;
  readonly updateReady = signal(false);
  reloadApp(){this.sync.flush();location.reload();}
  readonly passwordResetToken = signal(this.readResetToken());
  readonly minPasswordLength = MIN_PASSWORD_LENGTH;
  readonly teamInvitation = signal(this.readTeamInvite() || this.pendingTeamInvite());
  readonly teamAccess = signal(false);
  private returnToTeamAfterSignIn = false;
  readonly accountMode = signal<'login'|'register'|'recovery'>(this.passwordResetToken() ? 'recovery' : this.readTeamInvite() ? 'register' : 'login');
  readonly recoveryBusy = signal(false);
  readonly recoveryError = signal('');
  readonly recoveryMessage = signal('');
  readonly google = signal<GoogleStatus | null>(null);
  readonly googleBusy = signal(false);
  readonly googleNotice = signal('');
  accountEmail=''; accountPassword=''; deletePassword='';
  newPassword = ''; repeatPassword = '';
  readonly syncLabels: Record<SyncStatus,string> = {
    local:'Sin cuenta', checking:'Conectando…', syncing:'Guardando en tu cuenta…', synced:'Sincronizado',
    offline:'Sin conexión: se envía al volver', error:'No se pudo sincronizar', conflict:'Elegí qué datos conservar',
  };
  readonly accountSyncSummary = computed(() => {
    const meta = this.store.syncMeta();
    if (!meta) return 'Guardado local. Podés crear una cuenta para sincronizar.';
    if (meta.dirty) {
      if (!meta.signedIn) return 'Hay cambios pendientes. Ingresá para sincronizarlos.';
      if (!this.online() || this.sync.status() === 'offline') return 'Hay cambios pendientes. Se sincronizan al volver a conectarte.';
      return 'Hay cambios pendientes de sincronizar con tu cuenta.';
    }
    if (!meta.lastSyncedAt) return meta.signedIn ? this.syncLabels[this.sync.status()] : 'Ingresá a tu cuenta para sincronizar.';
    const date = new Intl.DateTimeFormat('es-AR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(meta.lastSyncedAt));
    return `Última sincronización: ${date}.`;
  });

  private readonly backClose = inject(BackClose);
  /** La hoja abierta ocupa una entrada del historial (ver BackClose): el botón Atrás del teléfono la cierra en lugar de salir de la sesión. */
  private sheetLayer: BackLayer | null = null;
  private libraryLayer: BackLayer | null = null;
  private libraryReturn: { id: string; scrollY: number } | null = null;
  private pushSheetHistory(){this.sheetLayer??=this.backClose.open(()=>{this.sheetLayer=null;this.closeSheet();});}
  private popSheetHistory(){const layer=this.sheetLayer;this.sheetLayer=null;void layer?.close();}
  /** "Saltar al contenido" mueve el foco sin tocar la dirección: cambiar el hash se tomaría como ir a Inicio. */
  skipToContent(event:Event){event.preventDefault();document.getElementById('contenido')?.focus();}

  constructor(){

    effect(cleanup => {
      const account = this.sync.account();
      this.admin.set(null);
      if (!account || this.brand.id !== 'fitapp') return;
      const controller = new AbortController();
      let pending = false;
      const ping = async () => {
        if (pending || document.hidden) return;
        pending = true;
        const timeout = new AbortController();
        const cancel = () => timeout.abort();
        controller.signal.addEventListener('abort',cancel,{once:true});
        const deadline = setTimeout(()=>timeout.abort(),10000);
        try {
          const training = !!this.store.activeWorkout() && (this.restSeconds()>0 ||
            (this.view()==='workout' && Date.now()-this.lastTrainingAction<300000));
          const response = await fetch('/api/presence',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({training}),signal:timeout.signal});
          const granted = response.ok && (await response.json()).admin === true;
          if (!controller.signal.aborted) this.admin.set(granted);
        } catch { /* Reintentar al recuperar la conexión. La API valida cada acceso al panel. */ }
        finally { clearTimeout(deadline);controller.signal.removeEventListener('abort',cancel);pending=false; }
      };
      untracked(() => void ping());
      const timer = setInterval(ping,30000);
      document.addEventListener('visibilitychange',ping,{signal:controller.signal});
      window.addEventListener('online',ping,{signal:controller.signal});
      window.addEventListener('pageshow',ping,{signal:controller.signal});
      cleanup(()=>{ controller.abort();clearInterval(timer); });
    });
    // Las hojas y el comentario a medio escribir son de la sesión: si la sesión desaparece (otra pestaña la terminó,
    // llegó otra copia de la cuenta), se cierran solos y lo de atrás vuelve a responder.
    effect(() => {
      if (this.store.activeWorkout()) return;
      this.noteEditing.set(null);
      const sheet=untracked(this.exerciseSheet);
      if (sheet && sheet.source !== 'session') return;
      this.popSheetHistory();
      this.dropSheets();
    });
    // Zoneless: move focus into an open dialog once it renders, and restore it afterwards.
    effect(() => {
      if (this.confirmation() || this.sync.conflict()) { this.lastFocus ??= document.activeElement as HTMLElement|null; setTimeout(() => (document.querySelector('.dialog button') as HTMLElement|null)?.focus()); }
      else if (this.lastFocus) { const el=this.lastFocus; this.lastFocus=null; setTimeout(() => { if (el.isConnected) el.focus(); }); }
    });
    effect(cleanup => {
      const inviteAccess = this.view() === 'team' && (this.teamInvitation() || this.teamAccess()) && !this.sync.account();
      if ((!['profile', 'welcome'].includes(this.view()) && !inviteAccess) || !this.brand.features.account) return;
      this.sync.account();
      let active = true;
      this.google.set(null);
      void this.sync.googleStatus().then(status => { if (active) this.google.set(status); });
      cleanup(() => { active = false; });
    });
    void this.restoreAccount();
    // The service worker serves the cached version first and downloads a new one in the background.
    // Before the user touches anything (and with no workout in progress) apply it at once; otherwise offer a button.
    if (this.swUpdate.isEnabled) {
      // A broken cached version cannot recover by itself: load a fresh copy.
      this.swUpdate.unrecoverable.subscribe(() => location.reload());
      void this.swUpdate.checkForUpdate().catch(() => false);
      this.swUpdate.versionUpdates.subscribe((event) => {
        if (event.type !== 'VERSION_READY') return;
        // Not touched yet (or nothing in progress right after opening): switch now. Otherwise ask, never interrupt.
        if (!this.userInteracted && !this.store.activeWorkout()) this.reloadApp(); else this.updateReady.set(true);
      });
    }
  }

  async submitAccount(){
    const email=this.accountEmail.trim(), password=this.accountPassword;
    const registering = this.accountMode() === 'register';
    const ok = registering ? await this.sync.register(email,password) : await this.sync.login(email,password);
    if(!ok) return;
    this.accountPassword=''; this.profileDraft={...this.store.profile()};
    if (!this.teamInvitation()) this.notify(registering ? 'Cuenta creada.' : 'Ingresaste a tu cuenta.');
    if (registering && this.sync.status() === 'synced' && this.store.profile().setupStage === 'done' && !this.store.hasTrainingData()) {
      this.store.updateProfile({ setupStage: null });
    }
    this.finishAccountEntry();
  }

  private finishAccountEntry(): void {
    if (this.sync.status() !== 'synced') return;
    if(this.brand.id==='fitapp'&&sessionStorage.getItem('gymInvite')){this.openGym();return;}
    if (this.view() === 'admin') return;
    if (this.returnToTeamAfterSignIn || this.teamInvitation() || this.teamAccess()) {
      this.teamAccess.set(false);
      this.returnToTeamAfterSignIn = false;
      if (this.readTeamInvite()) {
        this.rememberTeamInvitation();
        if (this.pendingTeamInvite() !== this.teamInvitation()) return;
        history.replaceState(history.state, '', '#team');
      }
      this.navigate('team');
      return;
    }
    const destination = this.entryView();
    if (destination === 'setup') this.openSetup();
    else if (destination === 'first-week') this.openFirstUseView(destination);
    else this.navigate('home');
  }
  private async restoreAccount() {
    const url = new URL(location.href);
    const result = url.searchParams.get('google');
    if (result) {
      url.searchParams.delete('google');
      history.replaceState(history.state, '', url);
    }
    if (result === 'ok') {
      const ok = await this.sync.resumeGoogle();
      if (ok) {
        this.profileDraft = { ...this.store.profile() };
        this.notify('Ingresaste con Google.');
        this.finishAccountEntry();
      }
      return;
    }
    if (result === 'deleted' && await this.sync.confirmGoogleDeletion()) {
      this.googleNotice.set('Cuenta eliminada. Tus datos siguen en este dispositivo.');
      return;
    }
    await this.sync.init();
    if (!result && this.firstUse() && this.sync.status() === 'synced') {
      const destination = this.entryView();
      const editingSetup = this.view() === 'setup' && location.hash === '#setup' && destination === 'first-week';
      if (destination !== this.view() && !editingSetup) this.finishAccountEntry();
    }
    switch (result) {
      case 'linked': this.googleNotice.set('Vinculaste Google a tu cuenta.'); break;
      case 'existing': this.googleNotice.set('Ese email ya tiene una cuenta. Ingresá con tu contraseña y vinculá Google en Cuenta.'); break;
      case 'different': this.googleNotice.set('Elegí la cuenta de Google que corresponde a tu email de acceso.'); break;
      case 'cancelled': this.googleNotice.set('Cancelaste el acceso con Google.'); break;
      case 'local': this.googleNotice.set('Tu sesión cambió. Volvé a iniciar el acceso con Google.'); break;
      case 'failed': this.googleNotice.set('No pudimos completar el acceso con Google. Probá nuevamente.'); break;
    }
  }
  async startGoogle(intent: GoogleIntent) {
    if (this.googleBusy()) return;
    if (intent === 'login') this.rememberTeamInvitation();
    this.googleBusy.set(true);
    this.googleNotice.set('');
    try {
      const url = await this.sync.beginGoogle(intent);
      if (url) location.assign(url);
      else this.googleNotice.set(this.sync.error() ?? 'No pudimos conectar con Google.');
    } finally {
      this.googleBusy.set(false);
    }
  }
  setAccountMode(mode: 'login'|'register'|'recovery', token = '') {
    this.accountMode.set(mode);
    this.accountPassword = this.newPassword = this.repeatPassword = '';
    this.recoveryError.set('');
    this.recoveryMessage.set('');
    this.sync.error.set(null);
    this.passwordResetToken.set(token);
    if (!token && this.readResetToken()) history.replaceState(history.state, '', '#profile');
    setTimeout(() => document.querySelector<HTMLInputElement>('#account-card input')?.focus({ preventScroll: true }));
  }
  async submitRecovery() {
    if (this.recoveryBusy()) return;
    this.recoveryError.set('');
    this.recoveryMessage.set('');
    const token = this.passwordResetToken();
    if (token && this.newPassword !== this.repeatPassword) {
      this.recoveryError.set('Las contraseñas no coinciden.');
      return;
    }
    this.recoveryBusy.set(true);
    try {
      const error = token
        ? await this.sync.resetPassword(token, this.newPassword)
        : await this.sync.requestPasswordReset(this.accountEmail.trim());
      if (error) { this.recoveryError.set(error); return; }
      if (token) {
        this.setAccountMode('login');
        this.recoveryMessage.set('Contraseña actualizada. Ya podés ingresar con la nueva.');
      } else {
        this.recoveryMessage.set('Si existe una cuenta con ese email, vas a recibir un enlace que vence en 30 minutos.');
      }
    } finally {
      this.recoveryBusy.set(false);
    }
  }
  requestLogout(){
    const ask = () => this.confirmation.set('logout');
    if (this.view()==='editor' || this.programEditor()?.editing()) this.navigate('profile',ask);
    else ask();
  }
  async logout(){
    if (this.loggingOut()) return;
    this.loggingOut.set(true);
    try {
      if (!await this.sync.logout()) {
        this.notify(this.sync.error() || 'No se pudo cerrar sesión. Revisá tu conexión y volvé a intentar.');
        return;
      }
      this.clearWorkoutControls();
      this.profileDraft={...this.store.profile()};
      this.accountEmail=this.deletePassword='';
      this.setAccountMode('login');
      this.welcomeForm.set(false);
      if (this.returnToTeamAfterSignIn || this.teamInvitation()) this.navigate('team');
      else this.openFirstUseView('welcome');
      this.notify('Cerraste sesión. Tus datos quedan guardados en tu cuenta.');
    } finally { this.loggingOut.set(false); }
  }
  async deleteAccount(){const ok=await this.sync.deleteAccount(this.deletePassword);this.deletePassword='';if(ok)this.notify('Cuenta eliminada. Tus datos siguen en este dispositivo.');}
  async resolveConflict(keep:'server'|'local'){await this.sync.resolveConflict(keep);this.profileDraft={...this.store.profile()};this.notify(keep==='server'?'Usás los datos de tu cuenta.':'Tu cuenta ahora tiene los datos de este dispositivo.');if(this.view()==='welcome'||this.returnToTeamAfterSignIn||this.teamInvitation())this.finishAccountEntry();}
  @HostListener('document:pointerdown') @HostListener('document:keydown') interacted(){this.userInteracted=true;}
  @HostListener('document:visibilitychange') visibilityChanged(){
    // Hidden: when the app comes back it counts as freshly opened, so a pending update can apply itself.
    if(document.visibilityState==='hidden'){this.sync.flush();this.userInteracted=false;return;}
    // Back to the app (e.g. reopened from the home screen): look for a newer version.
    if(this.swUpdate.isEnabled) void this.swUpdate.checkForUpdate().catch(()=>false);
  }

  openExerciseSheet(exercise: Exercise, source: ExerciseSheetSource, trigger: HTMLElement, initialTab: ExerciseSheetTab = source === 'routine' ? 'instructions' : 'overview') {
    this.sheetTrigger = trigger;
    this.exerciseSheet.set({exercise, source, initialTab});
    this.pushSheetHistory();
    this.focusSheet();
  }
  /** Cierra la hoja abierta y devuelve el foco a quien la abrió. */
  closeSheet(){if(!this.sheetOpen())return;this.popSheetHistory();this.dropSheets();const trigger=this.sheetTrigger;this.sheetTrigger=null;setTimeout(()=>{if(trigger?.isConnected)trigger.focus();});}
  private dropSheets(){this.exerciseSheet.set(null);this.substituting.set(null);}
  private scrollContainer(): HTMLElement | null {
    const main = document.getElementById('contenido');
    return main && getComputedStyle(main).overflowY === 'auto' ? main : null;
  }
  private scrollContent(top = 0) {
    (this.scrollContainer() ?? window).scrollTo({ top, behavior: 'instant' });
  }
  openLibraryExercise(exercise: Exercise) {
    this.libraryReturn = { id: exercise.id, scrollY: this.scrollContainer()?.scrollTop ?? window.scrollY };
    this.selectedExercise.set(exercise);
    this.libraryLayer = this.backClose.open(() => {
      this.libraryLayer = null;
      this.returnToLibrary();
    });
    this.scrollContent();
    setTimeout(() => document.querySelector<HTMLElement>('app-exercise-detail .back-button')?.focus({ preventScroll: true }));
  }

  closeLibraryExercise() {
    const layer = this.libraryLayer;
    this.libraryLayer = null;
    if (layer) void layer.close().then(() => this.returnToLibrary());
    else this.returnToLibrary();
  }

  private returnToLibrary() {
    const previous = this.libraryReturn;
    this.libraryReturn = null;
    this.selectedExercise.set(null);
    if (!previous) return;
    setTimeout(() => {
      if (this.view() !== 'library' || this.selectedExercise()) return;
      this.scrollContent(previous.scrollY);
      (document.getElementById(`library-exercise-${previous.id}`) ?? document.getElementById('contenido'))?.focus({ preventScroll: true });
    });
  }
  hasPending(rows:{set:WorkoutSet}[]){return rows.some(row=>!row.set.completed);}
  editNote(index:number){this.noteKey=this.setKey(index);this.noteEditing.set(index);setTimeout(()=>document.getElementById('set-note-'+index)?.focus());}
  /** Qué serie es la que ocupa una posición: si la sesión cambia mientras se escribe, el comentario no va a otra serie. */
  private noteKey='';
  private setKey(index:number){const workout=this.store.activeWorkout();const set=workout?.sets[index];return workout&&set?workout.id+'|'+set.exerciseId+'|'+set.setNumber:'';}
  /** Guarda al salir del campo o con Enter. Con Enter el foco vuelve al botón del comentario. */
  commitNote(index:number,value:string,refocus:boolean){
    if(this.noteEditing()!==index)return;
    this.noteEditing.set(null);
    if(this.setKey(index)!==this.noteKey){this.notify('La sesión cambió mientras escribías: el comentario no se guardó.');return;}
    if(!this.store.setSetNote(index,value))this.notify(this.store.actionError()??'No se pudo guardar el comentario.');
    if(refocus)this.focusNoteButton(index);
  }
  cancelNote(index:number){if(this.noteEditing()!==index)return;this.noteEditing.set(null);this.focusNoteButton(index);}
  private focusNoteButton(index:number){setTimeout(()=>(document.querySelector('[data-note-button="'+index+'"]') as HTMLElement|null)?.focus());}
  /** "+45 s", "+2 min 10 s", "+1 h 5 min": a propósito distinto de una hora del día, para que no se confundan. */
  pauseLabel(seconds:number){
    if(seconds<60)return `+${seconds} s`;
    const minutes=Math.floor(seconds/60), rest=seconds%60;
    if(minutes>=60){const left=minutes%60;return `+${Math.floor(minutes/60)} h${left?` ${left} min`:''}`;}
    return `+${minutes} min${rest?` ${rest} s`:''}`;
  }
  timeLabel(iso:string){return new Intl.DateTimeFormat('es-AR',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(iso));}
  openSubstitute(exercise:Exercise, trigger:HTMLElement){this.sheetTrigger=trigger;this.substituting.set(exercise);this.pushSheetHistory();this.focusSheet();}
  /** Tocar un reemplazo hace el cambio en el momento. El aviso ofrece deshacerlo mientras la sesión siga como quedó. */
  substituteWith(toId:string){
    const from=this.substituting(), before=this.store.activeWorkout(), swapsBefore=this.sessionSwaps();
    if(!from||!before)return;
    if(!this.store.substituteExercise(from.id,toId)){this.notify(this.store.actionError()??'No se pudo cambiar el ejercicio.');return;}
    const after=this.store.activeWorkout();
    this.saveSwaps(recordSwap(swapsBefore,before.id,from.id,toId));
    this.popSheetHistory();this.dropSheets();this.sheetTrigger=null;
    if(after)this.lastSwap.set({toId,fromId:from.id,fromName:from.name,before,after,swapsBefore});
    this.notify(`Listo: ${this.exercise(toId).name} en las series que te faltan.`,{label:'Deshacer',run:()=>this.undoSubstitute(),available:()=>!!this.swapUndo()});
    // El botón que abrió la hoja puede haber desaparecido con el ejercicio: el foco va al nombre del reemplazo.
    this.focusBlock(toId);
  }
  /** El último cambio de ejercicio, con la sesión de antes y la de después. */
  private readonly lastSwap = signal<(WorkoutSubstitution & {fromName:string;swapsBefore:SessionSwaps|null})|null>(null);
  readonly swapUndo = computed(() => {
    const swap = this.lastSwap();
    return swap && this.store.canUndoSubstitution(swap) ? swap : null;
  });
  undoSubstitute(){
    const swap=this.swapUndo();
    this.lastSwap.set(null);
    if(!swap||!this.store.undoSubstitution(swap)){this.notify('Las series de esos ejercicios cambiaron. No se pudo deshacer.');return;}
    const current = this.sessionSwaps();
    if (current?.workoutId === swap.before.id) {
      const swaps = { ...current.swaps };
      const before = swap.swapsBefore?.workoutId === current.workoutId ? swap.swapsBefore.swaps : {};
      if (Object.hasOwn(before, swap.toId)) swaps[swap.toId] = before[swap.toId];
      else delete swaps[swap.toId];
      this.saveSwaps(Object.keys(swaps).length ? { workoutId: current.workoutId, swaps } : null);
    }
    this.notify(`Listo: volvió ${swap.fromName}.`);
    this.focusBlock(swap.fromId);
  }
  /** Lleva el foco al nombre de un ejercicio de la sesión y deja su bloque arriba, a la vista (un aviso no lo tapa). */
  private focusBlock(exerciseId:string){
    this.focusedExercise.set(exerciseId);
    setTimeout(() => {
      const button = document.getElementById('block-'+exerciseId)?.querySelector('button');
      button?.focus({ preventScroll: true });
      button?.closest('.exercise-block')?.scrollIntoView({ block: 'start' });
    });
  }
  private saveSwaps(swaps:SessionSwaps|null){this.sessionSwaps.set(swaps);try{if(swaps)localStorage.setItem('fitapp-session-swaps',JSON.stringify(swaps));else localStorage.removeItem('fitapp-session-swaps');}catch{}}
  /** Otra pestaña cambió un ejercicio: se toma su registro de reemplazos, validado como siempre. */
  @HostListener('window:storage', ['$event']) storageChanged(event:StorageEvent){if(event.key==='fitapp-session-swaps')this.sessionSwaps.set(parseSessionSwaps(event.newValue));}
  private savedSwaps(){try{return parseSessionSwaps(localStorage.getItem('fitapp-session-swaps'));}catch{return null;}}
  private clearSwaps(){this.saveSwaps(null);}
  /** Renglón de la rutina que corresponde a un ejercicio de la sesión; para un reemplazo, el del ejercicio que reemplazó. */
  routineEntry(exerciseId:string){const workout=this.store.activeWorkout();if(!workout)return undefined;const origin=swapOrigin(this.sessionSwaps(),workout.id,exerciseId);return this.routine(workout.routineId)?.exercises.find(e=>e.exerciseId===origin);}
  private focusSheet(){setTimeout(()=>(document.querySelector('.sheet [data-sheet-focus]') as HTMLElement|null)?.focus());}
  @HostListener('document:keydown.escape') escapePressed(){if(!this.confirmation()&&!this.sync.conflict())this.closeSheet();}

  /** Last session's completed sets per exercise of the active workout ("Anterior"). */
  readonly previousByExercise = computed(() => {
    const workout = this.store.activeWorkout();
    const map = new Map<string, WorkoutSet[]>();
    if (workout) for (const id of new Set(workout.sets.map(s => s.exerciseId))) map.set(id, lastSetsFor(this.store.history(), id));
    return map;
  });
  previousLabel(exerciseId:string, setNumber:number){const set=this.previousByExercise().get(exerciseId)?.[setNumber-1];return set ? set.durationSeconds !== undefined ? formatDuration(set.durationSeconds) : `${this.fmt(set.weight)} × ${set.reps}` : '—';}
  readonly routinePreviousLoads = computed(() => {
    const entries = this.selectedRoutine()?.exercises ?? [];
    const history = this.store.history();
    return new Map(entries.map(entry => {
      const previous = lastSetsFor(history, entry.exerciseId).find(set => set.durationSeconds === undefined);
      return [entry.exerciseId, previous?.weight ?? null];
    }));
  });
  addSet(exerciseId:string){if(!this.store.addSet(exerciseId))this.notify(this.store.actionError()??'No se pudo agregar la serie.');}
  removeLastSet(rows:{index:number}[]){const last=rows.at(-1);if(last&&!this.store.removeSet(last.index))this.notify(this.store.actionError()??'No se pudo quitar la serie.');}
  hasRepetitionSets(workout: Workout) {
    return workout.sets.some(set => set.completed && set.durationSeconds === undefined);
  }

  showHistory() {
    const title = document.getElementById('progress-history-title');
    title?.scrollIntoView({ block: 'start' });
    title?.focus({ preventScroll: true });
  }

  openSavedWorkout(workout: Workout) {
    if (this.view() !== 'progress') {
      this.navigate('progress', () => this.openSavedWorkout(workout));
      return;
    }
    this.selectedHistory.set(workout);
    this.scrollContent();
    setTimeout(() => document.getElementById('session-title')?.focus({ preventScroll: true }));
  }

  closeSavedWorkout() {
    const workout = this.selectedHistory();
    this.selectedHistory.set(null);
    setTimeout(() => {
      const row = workout && document.getElementById(`saved-workout-${workout.id}`);
      if (row) { row.scrollIntoView({ block: 'center' }); row.focus({ preventScroll: true }); }
      else this.showHistory();
    });
  }

  closeWeightProgress() {
    this.navigate('progress', () => setTimeout(() => document.getElementById('open-weight-progress')?.focus()));
  }

  openWeightProgress(target: 'form' | 'chart' = 'form') {
    this.navigate('weight', () => setTimeout(() => {
      const heading = document.getElementById(target === 'form' ? 'body-weight-form-title' : 'body-weight-chart-title');
      if (target === 'chart') heading?.scrollIntoView({ block: 'start' });
      heading?.focus({ preventScroll: true });
    }));
  }

  openProgressChat() {
    this.navigate('coach');
  }

  coachFabDown(event: PointerEvent) {
    if (event.button !== 0) return;
    const button = event.currentTarget as HTMLElement;
    const rect = button.getBoundingClientRect();
    this.coachFabStart = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, pointer: event.pointerId };
    this.coachFabMoved = false;
    button.setPointerCapture(event.pointerId);
  }

  coachFabMove(event: PointerEvent) {
    const start = this.coachFabStart;
    if (!start || event.pointerId !== start.pointer) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (!this.coachFabMoved && Math.hypot(dx, dy) < 8) return;
    this.coachFabMoved = true;
    const button = event.currentTarget as HTMLElement;
    const clamp = (value: number, max: number) => Math.min(Math.max(value, 8), Math.max(8, max));
    this.coachFabDrag.set({
      left: clamp(start.left + dx, window.innerWidth - button.offsetWidth - 8),
      top: clamp(start.top + dy, window.innerHeight - button.offsetHeight - 8),
    });
  }

  coachFabUp(event: PointerEvent) {
    const start = this.coachFabStart;
    if (!start || event.pointerId !== start.pointer) return;
    this.coachFabStart = null;
    const drag = this.coachFabDrag();
    this.coachFabDrag.set(null);
    if (!this.coachFabMoved || !drag) return;
    const button = event.currentTarget as HTMLElement;
    const place: CoachFabPlace = { side: drag.left + button.offsetWidth / 2 < window.innerWidth / 2 ? 'left' : 'right', top: Math.round(drag.top) };
    this.coachFabPlace.set(place);
    try { localStorage.setItem(COACH_FAB_KEY, JSON.stringify(place)); } catch { /* sin almacenamiento: queda hasta recargar */ }
  }

  /** El click que llega al soltar un arrastre no abre el coach; Enter y Espacio sí. */
  coachFabClick() {
    if (this.coachFabMoved) { this.coachFabMoved = false; return; }
    this.openProgressChat();
  }

  closeProgressChat() {
    this.navigate('progress', () => setTimeout(() => document.getElementById('open-progress-chat')?.focus({ preventScroll: true })));
  }

  clearWorkoutControls() {
    this.skipRest();
    this.clearSwaps();
  }
  /** Records of a saved session, compared with the sessions before it (history is newest first). */
  recordsFor(workout:Workout){const history=this.store.history();const position=history.findIndex(w=>w.id===workout.id);return personalRecords(workout,position<0?history:history.slice(position+1));}
  async shareWorkout(workout:Workout){
    const text=workoutSummaryText(workout,this.recordsFor(workout),this.brand.name);
    if(typeof navigator.share==='function'){try{await navigator.share({text});return;}catch(error){if((error as DOMException)?.name==='AbortError')return;}}
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`,'_blank','noopener');
  }

  readonly focusLabels = { fuerza: 'Ganar fuerza', musculo: 'Ganar músculo', grasa: 'Bajar grasa', salud: 'Salud y bienestar' } as const;
  readonly placeLabels = { gimnasio: 'Gimnasio', 'casa-pesas': 'Casa con pesas', 'casa-sin-equipo': 'Casa sin equipo' } as const;
  readonly focusOptions = Object.keys(this.focusLabels) as (keyof typeof this.focusLabels)[];
  readonly placeOptions = Object.keys(this.placeLabels) as (keyof typeof this.placeLabels)[];

  showWelcomeForm(mode: 'login' | 'register'): void {
    this.welcomeForm.set(true);
    this.setAccountMode(mode);
  }

  returnToWelcome(): void {
    this.setAccountMode('login');
    this.welcomeForm.set(false);
    setTimeout(() => document.querySelector<HTMLElement>('.welcome-actions button')?.focus());
  }

  openSetup(): void {
    this.profileDraft = this.setupProfileDraft();
    this.profileError = '';
    this.initialWeight = null;
    this.openFirstUseView('setup');
  }

  private setupProfileDraft(): Profile {
    const profile = this.store.profile();
    return { ...profile, name: this.store.hasTrainingData() ? profile.name : '' };
  }

  submitSetup(): void {
    this.profileError = '';
    const { focus, name, place, level, weeklyGoal, heightCm } = this.profileDraft;
    const previous = this.store.profile();
    const goal = previous.goal === this.focusLabels[previous.focus] ? this.focusLabels[focus] : previous.goal;
    if (!this.store.updateProfile({ name, focus, goal, place, level, weeklyGoal, heightCm, setupStage: 'week' }, this.initialWeight)) {
      this.profileError = this.store.actionError() ?? 'Revisá los datos del perfil.';
      return;
    }
    this.editedFirstWeek.set(null);
    this.firstWeekEditing.set(false);
    this.firstWeekError.set('');
    this.firstWeekReplacement.set(null);
    this.openFirstUseView('first-week');
  }

  skipFirstUse(): void {
    if (this.store.updateProfile({ setupStage: 'done' })) this.navigate('home');
    else this.notify(this.store.actionError() ?? 'No se pudo guardar.');
  }

  private openFirstUseView(view: FirstUseView): void {
    this.navigate(view, () => setTimeout(() => document.querySelector<HTMLElement>('.first-use-title')?.focus({ preventScroll: true })));
  }

  editFirstWeekDay(day: number, id: string): void {
    this.editedFirstWeek.set(this.firstWeek().map((slot, index) => index === day ? id || null : slot));
    this.firstWeekError.set('');
    this.firstWeekReplacement.set(null);
  }

  saveFirstWeek(): void {
    const baseline = this.store.weeklyPlan();
    if (baseline.some(slot => slot !== null) && !this.firstWeekReplacement()) {
      this.firstWeekReplacement.set([...baseline]);
      return;
    }
    const plan = this.firstWeek();
    const proposals = this.starterWeek().routines.filter(routine => plan.includes(routine.id));
    const saved = this.store.completeFirstWeek(proposals, { plan, baseline: this.firstWeekReplacement() ?? baseline });
    this.firstWeekReplacement.set(null);
    if (saved) {
      this.viewCalendarDate();
      this.notify('Tu semana ya está en el calendario.');
    } else this.firstWeekError.set(this.store.actionError() ?? 'No se pudo guardar la semana.');
  }

  startFirstWeek(): void {
    const routine = this.firstWeekSession();
    if (!routine) return;
    if (this.store.activeWorkout()) {
      this.navigate('workout');
      this.notify('Retomá el entrenamiento que ya empezaste.');
      return;
    }
    if (this.store.completeFirstWeek([routine], { startId: routine.id })) this.navigate('workout');
    else this.firstWeekError.set(this.store.actionError() ?? 'No se pudo iniciar el entrenamiento.');
  }

  /** Starting weekly plan from the profile's days and place. */
  readonly suggestedPlan = computed(() => suggestWeeklyPlan(this.store.profile(), this.store.routines()));
  readonly planReplaceAsk = signal(false);
  planSummary(plan:(string|null)[]){return plan.map((id,i)=>id?`${this.weekdayNames[i].slice(0,3)}: ${this.routine(id)?.name ?? ''}`:null).filter(Boolean).join(' · ');}
  suggestPlan(){if(this.store.weeklyPlan().some(slot=>slot!==null)&&!this.planReplaceAsk()){this.planReplaceAsk.set(true);return;}this.planReplaceAsk.set(false);if(this.store.applyWeeklyPlan(this.suggestedPlan()))this.notify('Listo: tu semana tipo quedó armada. Cambiá lo que quieras.');else this.notify(this.store.actionError()??'No se pudo aplicar.');}
  /** Load/reps suggestion for an exercise of the active session, from its last session and the routine target. */
  suggestionFor(exerciseId:string):ProgressionSuggestion|null{
    const workout=this.store.activeWorkout();if(!workout)return null;
    if (workout.routineId.startsWith('asignada-')) return null;
    const entry=this.routineEntry(exerciseId);if(!entry)return null;
    return suggestProgression(this.previousByExercise().get(exerciseId)??[],entry.reps,this.exercise(exerciseId)?.equipment??'');
  }
  /** True when the pending sets already use the suggested value (nothing to apply). */
  suggestionApplied(exerciseId:string,s:ProgressionSuggestion){const pending=this.store.activeWorkout()?.sets.filter(set=>set.exerciseId===exerciseId&&!set.completed)??[];return !pending.length||pending.every(set=>s.kind==='mas-reps'?set.reps===s.value:set.weight===s.value);}
  applySuggestion(exerciseId:string,s:ProgressionSuggestion){const ok=s.kind==='mas-reps'?this.store.applyReps(exerciseId,s.value):this.store.applyLoad(exerciseId,s.value);this.notify(ok?(s.kind==='mas-reps'?`Listo: ${s.value} repeticiones en las series que faltan.`:`Listo: ${this.fmt(s.value)} kg en las series que faltan.`):(this.store.actionError()??'No se pudo aplicar.'));}

  fmt(value:number){return this.numberFormat.format(value);}
  /** Qué representa el número de Kg según el equipo ("por mancuerna", "con la barra incluida") o ''. */
  readonly loadHint = loadHint;
  readonly loadAction = loadAction;
  readonly isBodyweight = isBodyweight;
  routineLoad(equipment: string, weight: number): string {
    if (isBodyweight(equipment)) return weight ? `${this.fmt(weight)} kg de lastre` : 'Sin lastre';
    return weight ? `${this.fmt(weight)} kg` : 'Sin carga';
  }
  /** Minutos estimados de una rutina (se muestran con "≈"). */
  estimate(r:Routine){return estimateRoutineMinutes(r);}
  setCount(r:Routine){return r.exercises.reduce((total,entry)=>total+entry.sets,0);}
  openRoutine(r:Routine){this.navigate('routines',()=>this.selectedRoutine.set(r));}
  planRoutine(r:Routine){this.openSchedule(this.today, r.id);}
  cancelConfirmation(){if(this.confirmation()==='import')this.clearImport();this.confirmation.set(null);}
  /** Effective plan for a date: one-off plan, else weekly plan. */
  plannedId(date:string){return plannedRoutineId({schedule:this.store.schedule(),weeklyPlan:this.store.weeklyPlan(),previousWeeks:this.store.previousWeeks()},date);}
  plannedRoutine(date:string){const id=this.plannedId(date);return id?this.routine(id):undefined;}
  planned(date:string){const id=this.plannedId(date);return id?(this.routine(id)?.name ?? 'Rutina eliminada'):'';}
  workoutsOn(date:string){return this.store.history().filter(w=>localDate(new Date(w.finishedAt!))===date);}
  selectDate(date:string){this.selectedDate.set(date);this.calendarDate=date;this.calendarForm=false;}
  setWeekday(index:number,value:string){if(this.store.setWeeklyPlan(index,value||null))this.notify(value?`${this.weekdayNames[index]}: ${this.routine(value)?.name}.`:`${this.weekdayNames[index]}: descanso.`);else this.notify(this.store.actionError()??'No se pudo guardar.');}
  weekStep(offset: number) {
    this.weekOffset.set(offset);
    this.selectDate(offset === 0 ? this.today : this.weeks()[0]);
  }
  monthStep(delta:number){
    this.monthOffset.update(v=>v+delta);
    const firstDay = this.monthCells().find(date => date !== null);
    if (firstDay) this.selectDate(firstDay);
  }

  private savedRest(){try{return Number(localStorage.getItem('fitapp-rest-until'))||0;}catch{return 0;}}

  private readResetToken(): string {
    return location.hash.startsWith('#restablecer=') ? location.hash.slice('#restablecer='.length, 100) : '';
  }
  private readTeamInvite(): string {
    const prefix = '#invitacion=';
    return location.hash.startsWith(prefix) ? location.hash.slice(prefix.length, prefix.length + 80) : '';
  }
  private pendingTeamInvite(): string {
    try { return sessionStorage.getItem(TEAM_INVITE_KEY) ?? ''; } catch { return ''; }
  }
  private rememberTeamInvitation(): void {
    const invite = this.teamInvitation();
    if (invite) {
      try { sessionStorage.setItem(TEAM_INVITE_KEY, invite); } catch { /* The current tab still has the invite. */ }
    }
  }
  openTeamAccount(mode: 'login' | 'register'): void {
    if (!this.sync.account() && !this.teamInvitation()) {
      this.teamAccess.set(true);
      this.setAccountMode(mode);
      this.scrollContent();
      return;
    }
    this.returnToTeamAfterSignIn = true;
    this.rememberTeamInvitation();
    this.navigate('profile', () => this.setAccountMode(mode));
  }
  closeTeamInvitation(accepted: boolean): void {
    try { sessionStorage.removeItem(TEAM_INVITE_KEY); } catch { /* Nothing to remove. */ }
    this.teamInvitation.set('');
    this.returnToTeamAfterSignIn = false;
    if (this.sync.account() && this.entryView() === 'setup') {
      this.openSetup();
      if (accepted) this.notify('Vinculación aceptada. Completá tu perfil para empezar.');
    } else this.navigate('team');
  }
  private entryView(): View {
    if (!this.brand.features.account || this.store.storageError()) return 'home';
    const stage = this.store.profile().setupStage;
    if (stage === 'week') return 'first-week';
    if (stage === 'done' || this.store.hasTrainingData()) return 'home';
    return this.store.syncMeta()?.signedIn ? 'setup' : 'welcome';
  }
  initialView(): View {
    const hash = location.hash.slice(1);
    if (this.brand.id==='fitapp' && (hash==='gym'||(!hash&&sessionStorage.getItem('gymInvite')))) return 'gym';
    if (hash === 'admin' && this.brand.id==='fitapp') return 'admin';
    if (this.readResetToken()) return 'profile';
    if (this.brand.features.account && (hash === 'team' || this.readTeamInvite())) return 'team';
    if (['home','routines','calendar','progress','weight','coach','library','profile','workout','editor'].includes(hash)) return hash as View;
    if (this.brand.features.account && hash === 'setup' && this.store.profile().setupStage !== 'done') return 'setup';
    return this.entryView();
  }
  @HostListener('window:hashchange') hashChanged(){
    const gymToken=location.hash.match(/^#gymbro=([a-f0-9]{32})$/);
    if(gymToken&&this.brand.id==='fitapp'){
      sessionStorage.setItem('gymInvite',gymToken[1]);
      history.replaceState(history.state,'',location.pathname);
      setTimeout(()=>this.openGym());
      return;
    }
    this.accountMenu.set(false);
    const next=this.initialView(),program=this.programEditor();
    if (next!=='team') this.teamAccess.set(false);
    if(program?.editing() && next!=='routines'){
      history.replaceState(history.state,'','#routines');program.requestNavigation(()=>this.navigate(next));return;
    }
    if (next !== 'library' && this.libraryLayer) {
      this.libraryLayer.forget();
      this.libraryLayer = this.libraryReturn = null;
      this.selectedExercise.set(null);
    }
    const token = this.readResetToken();
    if (token) {
      this.setAccountMode('recovery', token);
    } else if (this.passwordResetToken()) {
      this.setAccountMode('login');
    }
    const invite = this.readTeamInvite();
    if (invite) {
      this.teamInvitation.set(invite);
      if (!this.sync.account()) this.setAccountMode('register');
    }
    if (next === 'profile' && this.view() !== next) this.profileDraft = { ...this.store.profile() };
    this.view.set(next);this.dropSheets();
  }
  @HostListener('window:online') wentOnline(){this.online.set(true);if(this.sync.account())void this.sync.syncNow();}
  @HostListener('window:offline') wentOffline(){this.online.set(false);}
  @HostListener('window:beforeinstallprompt', ['$event']) installReady(event:Event){event.preventDefault();this.installPrompt.set(event as unknown as { prompt(): Promise<unknown>; userChoice: Promise<{ outcome: string }> });}
  @HostListener('window:appinstalled') appInstalled(){this.installed.set(true);this.installPrompt.set(null);this.notify(`Listo, ${this.brand.name} quedó instalada.`);}
  ngOnDestroy(){clearInterval(this.interval);clearTimeout(this.toastTimer);}
  navigate(view:View,after?:()=>void){
    this.accountMenu.set(false);
    if (view !== 'team') this.studentsRequest.set(0);
    const go = () => {if (view !== 'editor') this.weeklyRoutineDraft = null;this.view.set(view);location.hash=view;this.dropSheets();this.selectedRoutine.set(null);this.selectedExercise.set(null);this.selectedHistory.set(null);if(view==='profile')this.profileDraft={...this.store.profile()};this.scrollContent();after?.();};
    const editor = this.routineEditor();
    if (this.view() === 'editor' && view !== 'editor' && editor) editor.requestNavigation(go);
    else if(this.programEditor()?.editing()) this.programEditor()!.requestNavigation(go);
    else if (this.libraryLayer) {
      const layer = this.libraryLayer;
      this.libraryLayer = this.libraryReturn = null;
      void layer.close().then(go);
    }
    else go();
  }
  installFromMenu(){
    this.accountMenu.set(false);
    if (this.installPrompt()) { void this.install(); return; }
    this.navigate('profile',()=>setTimeout(()=>{
      this.installHelp.set(true);
      document.getElementById('install-title')?.scrollIntoView({block:'start'});
    }));
  }
  /** Un aviso con acción queda más tiempo a la vista, para llegar a tocarla. */
  notify(message:string,action:{label:string;run:()=>void;available?:()=>boolean}|null=null){
    // Si el foco estaba en el botón del aviso que se reemplaza, no se pierde: va al contenido.
    const focusInToast=!!(document.activeElement as HTMLElement|null)?.closest?.('.toast');
    this.toast.set(message);this.toastAction.set(action);this.armToast(action?8000:4500);
    if(focusInToast&&!action)setTimeout(()=>document.getElementById('contenido')?.focus({preventScroll:true}));
  }
  private armToast(ms:number){clearTimeout(this.toastTimer);this.toastTimer=setTimeout(()=>{this.toast.set('');this.toastAction.set(null);},ms);}
  /** Mientras el puntero o el foco están en el aviso, no se va: da tiempo a llegar a su botón. */
  holdToast(){clearTimeout(this.toastTimer);}
  releaseToast(){if(this.toast())this.armToast(4000);}
  runToastAction(){const action=this.toastAction();clearTimeout(this.toastTimer);this.toast.set('');this.toastAction.set(null);action?.run();}
  exercise(id:string){return this.store.exercises().find(e=>e.id===id)!;}
  routine(id:string){return this.store.routines().find(r=>r.id===id);}
  imageFor(id:string){
    const photos=this.brand.photos;
    const byTemplate:Record<string,string>={'upper-body':photos.upperBody,'lower-body':photos.lowerBody,'full-body':photos.fullBody,'at-home':photos.atHome};
    return byTemplate[id] ?? EXTRA_ROUTINE_COVERS[id] ?? photos.other;
  }
  get filteredRoutines(){return filterRoutineLibrary(this.store.routines(),this.store.exercises(),this.routineSearch,this.routineFilter);}
  get filteredExercises() {
    const terms = normalizeSearch(this.search).split(/\s+/).filter(Boolean);
    return this.store.exercises().filter(exercise => {
      const text = normalizeSearch(`${exercise.name} ${exercise.muscle} ${exercise.equipment}`);
      return (!this.onlyAnimated || !!EXERCISE_MEDIA[exercise.id])
        && (!this.onlyFavorites || this.store.isFavorite(exercise.id))
        && (this.muscle === 'Todos' || exercise.muscle === this.muscle)
        && terms.every(term => text.includes(term));
    });
  }
  get muscles(){return ['Todos',...new Set(this.store.exercises().map(e=>e.muscle))];}
  dateLabel(date:string,options:Intl.DateTimeFormatOptions={day:'numeric',month:'short'}){return new Intl.DateTimeFormat('es-AR',options).format(new Date(date+'T12:00:00'));}
  get todayLabel(){return new Intl.DateTimeFormat('es-AR',{weekday:'long',day:'numeric',month:'long'}).format(new Date());}
  get weekLabel(){const dates=this.weeks();return `${this.dateLabel(dates[0])} – ${this.dateLabel(dates[6],{day:'numeric',month:'short',year:'numeric'})}`;}
  scheduled(date:string){return this.store.schedule().find(s=>s.date===date);}
  doneOn(date:string){return this.store.history().some(w=>localDate(new Date(w.finishedAt!))===date);}
  plannedCount(){return this.thisWeek.filter(d=>!!this.plannedRoutine(d)).length;}
  private displayCalendarDate(date: string) {
    const target = parseLocalDate(date);
    if (!target) return;
    const now = new Date();
    this.monthOffset.set((target.getFullYear() - now.getFullYear()) * 12 + target.getMonth() - now.getMonth());
    this.weekOffset.set(Math.round((+startOfWeek(target) - +startOfWeek(now)) / (7 * 86_400_000)));
    this.selectedDate.set(date);
  }
  viewCalendarDate(date = this.today) {
    this.navigate('calendar', () => {
      this.calendarMode.set('week');
      this.calendarForm = false;
      this.weeklyScheduleOpen = false;
      this.displayCalendarDate(date);
    });
  }

  openWeeklySchedule(routineId = '', selectedDays?: number[]) {
    const show = () => {
      this.calendarForm = false;
      this.weeklyScheduleOpen = true;
      this.repeatWeekly = true;
      this.calendarRoutine = routineId;
      this.repeatDays = selectedDays ?? (routineId ? this.store.weeklyPlan().flatMap((slot, index) => slot === routineId ? [index] : []) : []);
      this.repeatBaseline = null;
      setTimeout(() => document.getElementById('schedule-form-title')?.focus());
    };
    if (this.view() === 'calendar') show();
    else this.navigate('calendar', show);
  }

  openSchedule(date = this.today, routineId?: string) {
    const show = () => {
      this.weeklyScheduleOpen = false;
      this.displayCalendarDate(date);
      this.calendarDate = date;
      this.calendarRoutine = routineId ?? this.plannedRoutine(date)?.id ?? '';
      this.repeatWeekly = false;
      this.repeatDays = [];
      this.repeatBaseline = null;
      this.calendarForm = true;
      setTimeout(() => document.getElementById('schedule-date')?.focus());
    };
    if (this.view() === 'calendar') show();
    else this.navigate('calendar', show);
  }

  closeSchedule() {
    const returnTo = this.weeklyScheduleOpen ? 'open-weekly-schedule' : `calendar-edit-${this.selectedDate()}`;
    this.calendarForm = false;
    this.weeklyScheduleOpen = false;
    setTimeout(() => document.getElementById(returnTo)?.focus());
  }

  saveSchedule() {
    if (this.repeatWeekly) {
      if (!this.repeatDays.length || !this.calendarRoutine) return;
      const current = this.store.weeklyPlan();
      const changed = this.repeatDays.some(i=>current[i] && current[i] !== this.calendarRoutine);
      if (changed && (!this.repeatBaseline || current.some((slot,i)=>slot!==this.repeatBaseline![i]))) {
        this.repeatBaseline = [...current];
        return;
      }
      const plan = current.map((slot,i)=>this.repeatDays.includes(i) ? this.calendarRoutine : slot);
      if (!this.store.applyWeeklyPlan(plan)) {this.notify(this.store.actionError() ?? 'Revisá la semana.');return;}
      this.closeSchedule();
      this.displayCalendarDate(this.today);
      this.notify('Rutina semanal guardada. Se conservan las fechas puntuales.');
      return;
    }
    if (!this.store.scheduleRoutine(this.calendarDate, this.calendarRoutine || null)) {
      this.notify(this.store.actionError() ?? 'Revisá la fecha y la rutina.');
      return;
    }
    this.displayCalendarDate(this.calendarDate);
    this.closeSchedule();
    this.notify(this.calendarRoutine ? 'Listo: quedó planificado ese día.' : 'Listo: ese día quedó como descanso.');
  }
  removeSchedule(date:string){this.store.unschedule(date);this.notify('Ese día vuelve a tu semana tipo.');}
  start(r:Routine){if(this.store.activeWorkout()){this.navigate('workout');this.notify('Continuá tu sesión en curso antes de empezar otra.');return;}if(this.store.startWorkout(r.id)){this.navigate('workout');this.notify('Todo listo. Registrá cada serie a tu ritmo.');}else this.notify(this.store.actionError()??'No se pudo iniciar.');}
  startFreeWorkout() {
    if (!this.store.startFreeWorkout()) { this.notify(this.store.actionError() ?? 'No se pudo iniciar.'); return; }
    this.freeExerciseQuery.set('');
    this.freePickerOpen.set(false);
    this.navigate('workout', () => this.openFreeExercisePicker());
  }
  openFreeExercisePicker() {
    this.freeExerciseQuery.set('');
    this.freePickerOpen.set(true);
    setTimeout(() => document.getElementById('free-exercise-search')?.focus());
  }
  closeFreeExercisePicker() {
    this.freePickerOpen.set(false);
    setTimeout(() => document.getElementById('free-exercise-open')?.focus());
  }
  addFreeExercise(exerciseId: string) {
    if (!this.store.addFreeWorkoutExercise(exerciseId)) { this.notify(this.store.actionError() ?? 'No se pudo agregar el ejercicio.'); return; }
    this.freePickerOpen.set(false);
    this.focusBlock(exerciseId);
  }
  saveFreeWorkoutAsRoutine(workout: Workout) {
    const groups = new Map<string, WorkoutSet[]>();
    for (const set of workout.sets) groups.set(set.exerciseId, [...(groups.get(set.exerciseId) ?? []), set]);
    const exercises = [...groups.values()].map(sets => {
      const last = sets.at(-1)!;
      return {
        exerciseId: last.exerciseId, sets: sets.length, reps: last.reps, weight: last.weight,
        restSeconds: last.durationSeconds === undefined ? 60 : 0,
        ...(last.durationSeconds === undefined ? {} : {durationSeconds: last.durationSeconds}),
      };
    });
    const draft: Routine = {
      id: this.store.newRoutineId(), name: workout.routineName, description: '',
      category: 'Fuerza', duration: estimateRoutineMinutes({ exercises }), level: this.store.profile().level,
      custom: true, exercises,
    };
    this.editRoutine(draft);
  }
  updateSet(index:number,key:'reps'|'weight',value:string,event:Event){const set=this.store.activeWorkout()!.sets[index];const num=Number(value);if(value.trim()===''||!this.store.updateSet(index,key==='reps'?num:set.reps,key==='weight'?num:set.weight)){(event.target as HTMLInputElement).value=String(set[key]);this.notify('Usá repeticiones de 1 a 999 y una carga de 0 a 2000 kg.');}}
  toggleSet(index:number){const set=this.store.activeWorkout()!.sets[index];if(this.store.toggleSet(index)&&!set.completed)this.startRest(this.routineEntry(set.exerciseId)?.restSeconds??60);}
  startRest(seconds=60){const until=Date.now()+seconds*1000;this.restUntil.set(until);try{localStorage.setItem('fitapp-rest-until',String(until));}catch{}this.now.set(Date.now());}
  skipRest(){this.restUntil.set(0);try{localStorage.removeItem('fitapp-rest-until');}catch{}}
  clock(seconds:number){const mins=Math.floor(seconds/60);return `${mins.toString().padStart(2,'0')}:${(seconds%60).toString().padStart(2,'0')}`;}
  finish(allowPartial = false) {
    const active = this.store.activeWorkout();
    if (!allowPartial && this.completedSets() && active?.sets.some(set=>!set.completed)) {
      this.confirmation.set('partial');
      return;
    }
    const workout = this.store.finishWorkout();
    if (!workout) { this.notify(this.store.actionError() ?? 'Marcá al menos una serie completada.'); return; }
    this.clearWorkoutControls();
    this.navigate('progress', () => this.openSavedWorkout(workout));
    this.notify(workout.partial ? 'Sesión parcial guardada.' : '¡Sesión guardada! Cada entrenamiento cuenta.');
  }
  confirmAction(){const action=this.confirmation();if(action==='discard'){this.store.discardWorkout();this.skipRest();this.clearSwaps();this.navigate('home');this.notify('Sesión descartada.');}if(action==='delete'&&this.selectedRoutine()){if(this.store.deleteRoutine(this.selectedRoutine()!.id)){this.selectedRoutine.set(null);this.notify('Rutina eliminada. Tu historial se conserva.');}else this.notify(this.store.actionError()??'No se puede eliminar.');}if(action==='import'){if(this.store.importJson(this.pendingImport)){this.profileDraft={...this.store.profile()};this.notify('Copia de seguridad importada.');}else this.importError.set(this.store.actionError()??'El archivo no es una copia válida.');this.clearImport();}this.confirmation.set(null);}
  editRoutine(r: Routine | null = null, loadExerciseId: string | null = null) {
    this.weeklyRoutineDraft = null;
    this.copySourceName = null;
    this.editingRoutine = r;
    this.editingLoadFor = loadExerciseId;
    this.navigate('editor');
  }

  createWeeklyRoutine() {
    const draft = {days: [...this.repeatDays], routineId: this.calendarRoutine};
    this.editRoutine();
    this.weeklyRoutineDraft = draft;
  }

  duplicateRoutine(r: Routine) {
    this.weeklyRoutineDraft = null;
    this.copySourceName = r.name;
    this.editingRoutine = copyRoutineDraft(r, this.store.routines(), this.store.newRoutineId());
    this.editingLoadFor = null;
    this.navigate('editor');
  }
  closeRoutineEditor() {
    if (this.weeklyRoutineDraft) {
      const {routineId, days} = this.weeklyRoutineDraft;
      this.openWeeklySchedule(routineId, days);
      return;
    }
    const exerciseId = this.editingLoadFor;
    const routine = exerciseId && this.editingRoutine ? this.routine(this.editingRoutine.id) : undefined;
    this.navigate('routines', () => {
      this.editingLoadFor = null;
      if (!routine) return;
      this.selectedRoutine.set(routine);
      setTimeout(() => (document.getElementById(`edit-load-${exerciseId}`) ?? document.querySelector<HTMLElement>('.routine-info .actions .btn'))?.focus());
    });
  }
  routineSaved(routineId: string) {
    if (this.weeklyRoutineDraft) {
      this.openWeeklySchedule(routineId, this.weeklyRoutineDraft.days);
      this.notify('Rutina creada. Guardá los días para agregarla a tu semana.');
      return;
    }
    this.closeRoutineEditor();
    this.notify('Rutina guardada.');
  }
  saveProfile(){
    this.profileError = '';
    const { name, goal, focus, place, level, weeklyGoal, heightCm } = this.profileDraft;
    if (this.store.updateProfile({ name, goal, focus, place, level, weeklyGoal, heightCm })) this.notify('Perfil actualizado.');
    else this.profileError = this.store.actionError() ?? 'Revisá los datos del perfil.';
  }
  addWeight(){this.weightError='';if(this.weightValue!==null&&this.store.addWeight(Number(this.weightValue),this.weightDate)){this.weightValue=null;this.notify('Medición guardada.');}else this.weightError=this.store.actionError()??'Ingresá un peso válido.';}
  exportData(){const blob=new Blob([this.store.exportJson()],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`fitapp-${this.today}.json`;a.click();URL.revokeObjectURL(url);this.notify('Copia de seguridad descargada.');}
  async importData(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    input.value = '';
    this.clearImport();
    this.importError.set('');
    if (file.size > 5_000_000) { this.importError.set('El archivo supera el límite de 5 MB.'); return; }
    try {
      const raw = await file.text();
      const backup = deserializeState(raw);
      if (!backup) { this.importError.set(`Elegí una copia de seguridad válida de ${this.brand.name}.`); return; }
      this.pendingImport = raw;
      this.importPreview.set({
        sessions: backup.history.length, measurements: backup.weights.length, routines: backup.routines.length,
        scheduled: backup.schedule.length, active: !!backup.activeWorkout,
      });
      this.confirmation.set('import');
    } catch {
      this.importError.set('No se pudo leer el archivo.');
    }
  }
  private clearImport() {
    this.pendingImport = '';
    this.importPreview.set(null);
  }
  async install(){const prompt=this.installPrompt();if(prompt){await prompt.prompt();const choice=await prompt.userChoice.catch(()=>null);this.installPrompt.set(null);if(choice?.outcome==='accepted')this.installed.set(true);return;}this.installHelp.set(true);}
  volume(w:Workout){return workoutVolume(w);}
  duration(w:Workout){return workoutDurationMinutes(w);}
  sessionDate(w:Workout){return new Intl.DateTimeFormat('es-AR',{day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'}).format(new Date(w.finishedAt!));}
  historyForExercise(id:string){return this.store.history().flatMap(w=>w.sets.filter(s=>s.exerciseId===id&&s.completed));}
  recordFor(id:string){return Math.max(0,...this.historyForExercise(id).map(s=>s.weight));}
  weeklyBar(date:string){return this.store.history().filter(w=>localDate(new Date(w.finishedAt!))===date).reduce((s,w)=>s+workoutVolume(w),0);}
  get maxBar(){return Math.max(1,...this.thisWeek.map(d=>this.weeklyBar(d)));}
}