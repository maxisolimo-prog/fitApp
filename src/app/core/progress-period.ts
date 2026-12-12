import { localDate } from './workout-utils';

export const progressPeriods = [4, 12, 'all'] as const;
export type ProgressPeriod = typeof progressPeriods[number];

export function progressPeriodLabel(period: ProgressPeriod): string {
  return period === 'all' ? 'Todo' : `${period} semanas`;
}

/** An inclusive lower bound in local calendar dates, shared by history and measurements. */
export function progressPeriodStart(period: ProgressPeriod, today = new Date()): string {
  if (period === 'all') return '';
  return localDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 7 * period));
}
