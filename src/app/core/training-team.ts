import type { Routine, WeeklyPlan } from './models';

export const WEEKDAY_NAMES = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'] as const;

export interface TrainingPerson {
  id: number;
  name: string;
  email: string;
  sharesWeight: boolean;
}

export interface TrainingStudent extends TrainingPerson {
  sessions: number;
  lastSessionAt: string | null;
  lastAssignment: string | null;
  weekly: WeeklyFollowup;
}

export interface WeeklyFollowup {
  planned: number;
  completed: number;
  partial: number;
  next: string | null;
  pending: number;
}

export interface TrainingQuestion {
  id: number;
  trainerId: number;
  studentId: number;
  workoutId: string;
  routineName: string;
  finishedAt: string;
  question: string;
  reply: string | null;
}

export interface TrainingAssignment {
  id: string;
  trainerId: number;
  createdAt: string;
  acceptedAt?: string | null;
  routines: Routine[];
  week: WeeklyPlan | null;
  /** A recurring assignment changes only the weekdays selected by the trainer. */
  weekMode?: 'merge';
}

export interface TrainingTeam {
  myId: number;
  students: TrainingStudent[];
  trainers: TrainingPerson[];
  assignments: TrainingAssignment[];
  questions: TrainingQuestion[];
}

export interface TrainingProgress {
  sessions: {
    id: string;
    name: string;
    finishedAt: string;
    partial?: boolean;
    sets: { exerciseName: string; reps: number; weight: number; durationSeconds: number | null; targetKg?: number }[];
  }[];
  weight: { date: string; weight: number } | null;
}

export function trainingAssignmentTitle(assignment: Pick<TrainingAssignment, 'week' | 'weekMode' | 'routines'>): string {
  return assignment.week && assignment.weekMode !== 'merge' ? 'Semana de entrenamiento' : assignment.routines[0]?.name ?? 'Rutina';
}

export function assignmentWeek(assignment: Pick<TrainingAssignment, 'week' | 'weekMode'>, current: WeeklyPlan): WeeklyPlan | null {
  const week = assignment.week;
  if (!week) return null;
  return assignment.weekMode === 'merge' ? week.map((slot, index) => slot ?? current[index]) : week;
}
