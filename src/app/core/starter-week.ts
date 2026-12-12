import type { Exercise, Profile, Routine, WeeklyPlan } from './models';
import { buildRoutineProposal, type RoutineTarget } from './routine-builder';
import { emptyWeeklyPlan, weeklyTrainingDays } from './workout-utils';

type StarterProfile = Pick<Profile, 'focus' | 'place' | 'level' | 'weeklyGoal'>;

const minutesByLevel = { Principiante: 20, Intermedio: 30, Avanzado: 45 } as const;

export function suggestStarterWeek(profile: StarterProfile, exercises: readonly Exercise[]): { plan: WeeklyPlan; routines: Routine[] } {
  const { focus, level, place, weeklyGoal } = profile;
  const split = weeklyGoal >= 3 && (focus === 'fuerza' || focus === 'musculo') && place !== 'casa-sin-equipo';
  const targets: RoutineTarget[] = split ? ['tren-superior', 'tren-inferior'] : ['cuerpo-completo'];
  if (weeklyGoal >= 4) targets.push('zona-media');
  const routines = targets.flatMap(target => {
    const proposal = buildRoutineProposal({ target, focus, level, place, minutes: minutesByLevel[level] }, exercises);
    if (!proposal.exercises.length) return [];
    return [{
      id: `primera-semana-${place}-${focus}-${level.toLowerCase()}-${target}`,
      name: proposal.name, description: 'Sugerencia de tu primera semana.', category: 'Fuerza' as const,
      duration: proposal.minutes, level, exercises: proposal.exercises, custom: true,
    }];
  });
  const plan = emptyWeeklyPlan();
  if (routines.length) weeklyTrainingDays(weeklyGoal).forEach((day, i) => { plan[day] = routines[i % routines.length].id; });
  return { plan, routines };
}
