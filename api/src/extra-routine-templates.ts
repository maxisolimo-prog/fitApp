import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { EXTRA_SEED_ROUTINES } from '../../src/app/core/seed.ts';

type AccountRow = RowDataPacket & { id: number };
type RoutineRow = RowDataPacket & { user_id: number; id: Buffer; position: number };

/** Each template has an independent ID so an existing routine with the same name stays intact. */
export async function addExtraRoutineTemplates(db: PoolConnection): Promise<void> {
  let lastId = 0;
  while (true) {
    const [accounts] = await db.query<AccountRow[]>(
      'SELECT id FROM users WHERE id > ? AND revision > 0 ORDER BY id LIMIT 128', [lastId],
    );
    if (!accounts.length) return;
    const accountIds = accounts.map(account => account.id);
    lastId = accountIds[accountIds.length - 1];
    const [existing] = await db.query<RoutineRow[]>(
      'SELECT user_id, id, position FROM routines WHERE user_id IN (?) ORDER BY position', [accountIds],
    );
    const routinesByAccount = new Map<number, RoutineRow[]>();
    for (const entry of existing) {
      const list = routinesByAccount.get(entry.user_id) ?? [];
      list.push(entry);
      routinesByAccount.set(entry.user_id, list);
    }
    const routines: unknown[][] = [];
    const exercises: unknown[][] = [];
    const updated: number[] = [];
    for (const id of accountIds) {
      const saved = routinesByAccount.get(id) ?? [];
      const known = new Set(saved.map(entry => String(entry.id)));
      const additions = EXTRA_SEED_ROUTINES.filter(routine => !known.has(routine.id)).slice(0, Math.max(0, 200 - saved.length));
      if (!additions.length) continue;
      updated.push(id);
      let position = (saved[saved.length - 1]?.position ?? -1) + 1;
      for (const template of additions) {
        routines.push([id, template.id, position++, template.name, template.description, template.category, template.duration, template.level, null]);
        template.exercises.forEach((exercise, index) => exercises.push([
          id, template.id, index, exercise.exerciseId, exercise.sets, exercise.reps, exercise.weight, exercise.restSeconds,
        ]));
      }
    }
    if (updated.length) {
      await db.query('INSERT INTO routines (user_id, id, position, name, description, category, duration, level, custom) VALUES ?', [routines]);
      await db.query('INSERT INTO routine_exercises (user_id, routine_id, position, exercise_id, sets, reps, weight, rest_seconds) VALUES ?', [exercises]);
      await db.query('UPDATE users SET revision = revision + 1 WHERE id IN (?)', [updated]);
    }
  }
}
