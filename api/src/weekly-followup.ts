import type { PreviousWeek, WeeklyPlan } from '../../src/app/core/models.ts';
import type { WeeklyFollowup } from '../../src/app/core/training-team.ts';
import { plannedRoutineId } from '../../src/app/core/workout-utils.ts';

const calendar = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Argentina/Buenos_Aires'});
export function dayKey(iso: string | Date) { return calendar.format(new Date(iso)); }

export interface StudentWeek {
  weeklyPlan: WeeklyPlan;
  previousWeeks: PreviousWeek[];
  schedule: {id:string; date:string; routineId:string|null}[];
  accepted: Map<string,string>;
  pending: number;
  sessions: {routineId:string; finishedAt:string; partial:boolean}[];
}

/** Evaluate each scheduled date once. A second workout never compensates for a missed day. */
export function followup(state: StudentWeek, today = dayKey(new Date())): WeeklyFollowup {
  const report: WeeklyFollowup = { planned:0, completed:0, partial:0, next:null, pending:state.pending };
  const date = new Date(today + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay()+6)%7);
  const sessions = state.sessions.map(s => ({...s,date:dayKey(s.finishedAt)}));
  for (let i = 0; i < 7; i++,date.setUTCDate(date.getUTCDate()+1)) {
    const day = date.toISOString().slice(0,10);
    const id = plannedRoutineId(state,day);
    const since = id && state.accepted.get(id);
    if (!id || !since || day < dayKey(since)) continue;
    const matching = sessions.filter(s=>s.date===day && s.routineId===id && s.finishedAt>=since);
    const completed = matching.some(s=>!s.partial);
    report.planned++;
    if (completed) report.completed++;
    else if (matching.length) report.partial++;
    if (!report.next && day >= today && !completed) report.next = day;
  }
  if (report.next) return report;
  const nextMonday = date.toISOString().slice(0,10);
  const exceptions = new Set(state.schedule.map(s=>s.date));
  for (const s of state.schedule) {
    if (s.date>=nextMonday && s.routineId && state.accepted.has(s.routineId) && (!report.next || s.date < report.next)) report.next=s.date;
  }
  for (let i=0; i<7; i++) {
    const slot=state.weeklyPlan[i];
    if (!slot || !state.accepted.has(slot)) continue;
    const next=new Date(date);
    next.setUTCDate(next.getUTCDate()+i);
    while (exceptions.has(next.toISOString().slice(0,10))) next.setUTCDate(next.getUTCDate()+7);
    const day=next.toISOString().slice(0,10);
    if (!report.next || day<report.next) report.next=day;
  }
  return report;
}
