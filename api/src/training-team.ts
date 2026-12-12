import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { normalizedEmail } from './accounts.ts';
import { rateLimit, requireAuth, type AuthedRequest } from './auth.ts';
import { fromSqlDateTime, transaction } from './db.ts';
import { loadRoutines, loadWeeklyPlan } from './state-repo.ts';
import { estimateRoutineMinutes, validateRoutine, weekDates } from '../../src/app/core/workout-utils.ts';
import { dayKey, followup, type StudentWeek } from './weekly-followup.ts';
import { trainingAssignmentTitle, WEEKDAY_NAMES, type TrainingAssignment, type TrainingPerson, type TrainingProgress, type TrainingTeam } from '../../src/app/core/training-team.ts';

type Database = Pool | PoolConnection;
type Row = RowDataPacket & Record<string, unknown>;

async function rows(db: Database, sql: string, params: unknown[]): Promise<Row[]> {
  const [result] = await db.query<Row[]>(sql, params);
  return result;
}

function person(row: Row): TrainingPerson {
  return { id: Number(row['id']), name: String(row['name']), email: String(row['email']), sharesWeight: Boolean(row['share_weight']) };
}

function accountId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

function inviteHash(value: unknown): Buffer | null {
  return typeof value === 'string' && /^[\w-]{43}$/.test(value) ? createHash('sha256').update(value).digest() : null;
}

function selectedWeekdays(value: unknown): number[] | null {
  return Array.isArray(value) && value.length > 0 && value.length <= WEEKDAY_NAMES.length
    && value.every(day => Number.isInteger(day) && day >= 0 && day < WEEKDAY_NAMES.length)
    && new Set(value).size === value.length ? value : null;
}

async function inviteFor(db: Database, token: Buffer, studentId: number, lock = false): Promise<Row | undefined> {
  const [invite] = await rows(db, `SELECT t.id, t.name, IF(i.student_email IS NULL, '', t.email) AS email FROM training_invites i
    JOIN users t ON t.id = i.trainer_id JOIN users student ON student.id = ? AND student.id <> t.id
      AND (i.student_email IS NULL OR student.email = i.student_email)
    WHERE i.token_hash = ? AND i.expires_at > UTC_TIMESTAMP(3)${lock ? ' FOR UPDATE' : ''}`, [studentId, token]);
  return invite;
}

async function linkFor(db: PoolConnection, trainerId: number, studentId: number): Promise<Row | undefined> {
  const [link] = await rows(db, 'SELECT share_weight FROM training_links WHERE trainer_id = ? AND student_id = ? FOR UPDATE', [trainerId, studentId]);
  return link;
}

function parseJson(value: unknown) { return typeof value === 'string' ? JSON.parse(value) : value; }

async function weeksFor(pool: Pool, trainer: number, students: Row[]) {
  const weeks = new Map<number,StudentWeek>();
  if (!students.length) return weeks;
  for (const student of students) weeks.set(Number(student['id']), {
    weeklyPlan:Array(7).fill(null), previousWeeks:parseJson(student['previous_weeks']) ?? [], schedule:[],
    accepted:new Map(), pending:0, sessions:[],
  });
  const ids = [...weeks.keys()];
  const monday = weekDates(new Date(dayKey(new Date())+'T12:00:00'))[0];
  const [sent,slots,overrides,workouts] = await Promise.all([
    rows(pool,'SELECT student_id, id, accepted_at FROM training_assignments WHERE trainer_id = ? AND student_id IN (?)',[trainer,ids]),
    rows(pool,'SELECT user_id, weekday, routine_id FROM weekly_plan WHERE user_id IN (?)',[ids]),
    rows(pool,'SELECT user_id, date, routine_id FROM scheduled_workouts WHERE user_id IN (?) AND date >= ? ORDER BY date',[ids,monday]),
    rows(pool,'SELECT user_id, routine_id, finished_at, is_partial FROM workouts WHERE user_id IN (?) AND finished_at >= ? AND is_active = 0',[ids,monday]),
  ]);
  for (const row of sent) {
    const week = weeks.get(Number(row['student_id']))!;
    if (!row['accepted_at']) week.pending++;
    else for (let i=1;i<=7;i++) week.accepted.set('asignada-'+row['id']+'-'+i,fromSqlDateTime(String(row['accepted_at'])));
  }
  for (const r of slots) weeks.get(Number(r['user_id']))!.weeklyPlan[Number(r['weekday'])] = String(r['routine_id']);
  for (const r of overrides) weeks.get(Number(r['user_id']))!.schedule.push({id:String(r['date']),date:String(r['date']),routineId:r['routine_id']===null?null:String(r['routine_id'])});
  for (const r of workouts) weeks.get(Number(r['user_id']))!.sessions.push({routineId:String(r['routine_id']),finishedAt:fromSqlDateTime(String(r['finished_at'])),partial:!!r['is_partial']});
  return weeks;
}

async function teamFor(pool: Pool, id: number, inbox = false): Promise<TrainingTeam> {
  const [students, trainers, assignments, questions] = await Promise.all([
    inbox ? [] : rows(pool, `SELECT u.id, u.name, u.email, l.share_weight, u.previous_weeks,
      (SELECT COUNT(*) FROM workouts w WHERE w.user_id = u.id AND w.finished_at IS NOT NULL AND w.is_active = 0) AS session_count,
      (SELECT MAX(w.finished_at) FROM workouts w WHERE w.user_id = u.id AND w.is_active = 0) AS last_session,
      (SELECT a.title FROM training_assignments a WHERE a.trainer_id = l.trainer_id AND a.student_id = u.id
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS last_assignment
      FROM training_links l JOIN users u ON u.id = l.student_id WHERE l.trainer_id = ? ORDER BY u.name, u.id`, [id]),
    rows(pool, `SELECT u.id, u.name, u.email, l.share_weight FROM training_links l JOIN users u ON u.id = l.trainer_id
      WHERE l.student_id = ? ORDER BY u.name, u.id`, [id]),
    rows(pool, `SELECT a.id, a.trainer_id, a.created_at, a.accepted_at, a.definition FROM training_assignments a
      WHERE a.student_id = ? ORDER BY a.accepted_at IS NULL DESC, a.created_at DESC, a.id DESC LIMIT 100`, [id]),
    rows(pool, `SELECT id, trainer_id, student_id, workout_id, routine_name, finished_at, question, reply
      FROM training_questions WHERE trainer_id = ? OR student_id = ? ORDER BY reply IS NULL DESC, answered_at DESC, id DESC LIMIT 200`, [inbox ? 0 : id,id]),
  ]);
  const weeks = await weeksFor(pool,id,students);
  return {
    myId:id,
    students: students.map(row => ({ ...person(row), sessions: Number(row['session_count']),
      weekly: followup(weeks.get(Number(row['id']))!),
      lastSessionAt: row['last_session'] ? fromSqlDateTime(String(row['last_session'])) : null,
      lastAssignment: row['last_assignment'] ? String(row['last_assignment']) : null })),
    trainers: trainers.map(person),
    questions: questions.map(row=>({id:Number(row['id']),trainerId:Number(row['trainer_id']),studentId:Number(row['student_id']),
      workoutId:String(row['workout_id']),routineName:String(row['routine_name']),finishedAt:fromSqlDateTime(String(row['finished_at'])),
      question:String(row['question']),reply:row['reply']===null?null:String(row['reply'])})),
    assignments: assignments.map(row => {
      const definition = typeof row['definition'] === 'string' ? JSON.parse(row['definition']) : row['definition'];
      return { id: String(row['id']), trainerId: Number(row['trainer_id']), createdAt: fromSqlDateTime(String(row['created_at'])),
        routines: definition.routines, week: definition.week,
        acceptedAt: row['accepted_at'] ? fromSqlDateTime(String(row['accepted_at'])) : null,
        ...(definition.weekMode === 'merge' ? { weekMode: 'merge' as const } : {}) };
    }),
  };
}

async function progressFor(db: PoolConnection, trainerId: number, studentId: number): Promise<TrainingProgress | null> {
  const link = await linkFor(db, trainerId, studentId);
  if (!link) return null;
  const workouts = await rows(db, `SELECT id, routine_id, routine_name, finished_at, is_partial FROM workouts
    WHERE user_id = ? AND is_active = 0 AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 8`, [studentId]);
  const sets = workouts.length ? await rows(db, `SELECT workout_id, exercise_id, exercise_name, reps, weight, duration_seconds FROM workout_sets
    WHERE user_id = ? AND workout_id IN (?) AND completed = 1 ORDER BY workout_id, position`, [studentId, workouts.map(w => w['id'])]) : [];
  const [weight] = link['share_weight'] ? await rows(db,
    'SELECT date, weight FROM weight_records WHERE user_id = ? ORDER BY date DESC LIMIT 1', [studentId]) : [];
  const targets = new Map<string,number>();
  const ids = workouts.map(w=>String(w['routine_id']).match(/^asignada-([a-f0-9-]{32,36})-\d+$/)?.[1]).filter(Boolean);
  if (ids.length) {
    const plans = await rows(db,'SELECT definition FROM training_assignments WHERE trainer_id=? AND student_id=? AND id IN (?)',[trainerId,studentId,ids]);
    for (const plan of plans) for (const routine of (parseJson(plan['definition']) as TrainingAssignment).routines) {
      for (const ex of routine.exercises) if (ex.durationSeconds===undefined) targets.set(routine.id+'/'+ex.exerciseId,ex.weight);
    }
  }
  return {
    sessions: workouts.map(workout => ({ id: String(workout['id']), name: String(workout['routine_name']),
      partial:!!workout['is_partial'],
      finishedAt: fromSqlDateTime(String(workout['finished_at'])),
      sets: sets.filter(set => String(set['workout_id']) === String(workout['id'])).map(set => ({ exerciseName: String(set['exercise_name']),
        targetKg:targets.get(String(workout['routine_id'])+'/'+set['exercise_id']),
        reps: Number(set['reps']), weight: Number(set['weight']), durationSeconds: set['duration_seconds'] === null ? null : Number(set['duration_seconds']) })),
    })),
    weight: weight ? { date: String(weight['date']), weight: Number(weight['weight']) } : null,
  };
}

export function trainingTeamRoutes(pool: Pool, scale: number): Router {
  const router = Router();
  const writeLimit = rateLimit(40 * scale, 60 * 60_000, req => String((req as AuthedRequest).userId));
  router.use(requireAuth(pool));

  router.get('/', async (req: AuthedRequest, res) => {
    res.json(await teamFor(pool, req.userId!, req.query['inbox'] === '1'));
  });

  router.post('/invites', writeLimit, async (req: AuthedRequest, res) => {
    const byLink = req.body?.mode === 'link' && req.body.email === undefined;
    const email = byLink ? null : normalizedEmail(req.body?.email);
    if (!byLink && !email) { res.status(400).json({ error: 'Ingresá el email de tu alumno.' }); return; }
    const trainerId = req.userId!;
    const [trainer] = await rows(pool, 'SELECT email FROM users WHERE id = ?', [trainerId]);
    if (trainer?.['email'] === email) { res.status(400).json({ error: 'Usá el email del alumno.' }); return; }
    const token = randomBytes(32).toString('base64url');
    await pool.execute('DELETE FROM training_invites WHERE trainer_id = ? AND expires_at <= UTC_TIMESTAMP(3)', [trainerId]);
    await pool.execute(`INSERT INTO training_invites (trainer_id, student_email, token_hash, expires_at)
      VALUES (?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL 7 DAY)
      ON DUPLICATE KEY UPDATE token_hash = VALUES(token_hash), expires_at = VALUES(expires_at)`, [trainerId, email, inviteHash(token)]);
    res.status(201).json({ token });
  });

  router.get('/invites/:token', async (req: AuthedRequest, res) => {
    const token = inviteHash(req.params['token']);
    const invite = token && await inviteFor(pool, token, req.userId!);
    if (!invite) { res.status(404).json({ error: 'El enlace venció, ya se usó o pertenece a otro email.' }); return; }
    res.json({ name: String(invite['name']), email: String(invite['email']) });
  });

  router.post('/invites/accept', writeLimit, async (req: AuthedRequest, res) => {
    const token = inviteHash(req.body?.token);
    const studentId = req.userId!;
    const accepted = token && await transaction(pool, async db => {
      const invite = await inviteFor(db, token, studentId, true);
      if (!invite || Number(invite['id']) === studentId) return false;
      await db.execute(`INSERT INTO training_links (trainer_id, student_id, created_at) VALUES (?, ?, UTC_TIMESTAMP(3))
        ON DUPLICATE KEY UPDATE student_id = VALUES(student_id)`, [invite['id'], studentId]);
      await db.execute('DELETE FROM training_invites WHERE token_hash = ?', [token]);
      return true;
    });
    if (!accepted) { res.status(404).json({ error: 'El enlace venció, ya se usó o pertenece a otro email.' }); return; }
    res.status(204).end();
  });

  router.get('/students/:id/progress', async (req: AuthedRequest, res) => {
    const studentId = accountId(req.params['id']);
    const progress = studentId && await transaction(pool, db => progressFor(db, req.userId!, studentId));
    if (!progress) { res.status(404).json({ error: 'No encontramos un alumno vinculado a tu cuenta.' }); return; }
    res.json(progress);
  });

  router.post('/students/:id/assignments', writeLimit, async (req: AuthedRequest, res) => {
    const studentId = accountId(req.params['id']);
    const { kind, routineId, requestId, weekdays } = req.body ?? {};
    if (kind !== 'week' && ((kind !== 'routine' && kind !== 'recurring') || typeof routineId !== 'string' || !routineId.length || routineId.length > 100)) {
      res.status(400).json({ error: 'Elegí una rutina o una semana para asignar.' }); return;
    }
    const repeatOn = kind === 'recurring' ? selectedWeekdays(weekdays) : null;
    if (kind === 'recurring' && !repeatOn) {
      res.status(400).json({ error: 'Elegí al menos un día válido de la semana.' }); return;
    }
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9]{32}$/.test(requestId))) {
      res.status(400).json({ error: 'La asignación no es válida.' }); return;
    }
    const trainerId = req.userId!;
    const assignment = studentId && await transaction(pool, async db => {
      if (!await linkFor(db, trainerId, studentId)) return null;
      const id = requestId ?? randomUUID();
      const [existing] = await rows(db, 'SELECT trainer_id, student_id, title FROM training_assignments WHERE id = ?', [id]);
      if (existing) return Number(existing['trainer_id']) === trainerId && Number(existing['student_id']) === studentId
        ? { id, title: String(existing['title']) } : null;
      const week = kind === 'week' ? await loadWeeklyPlan(db, trainerId) : null;
      const ids = week ? [...new Set(week.filter(id => id !== null))] : [routineId as string];
      const routines = await loadRoutines(db, trainerId, ids);
      if (!ids.length || routines.length !== ids.length) return false;
      if (req.body.exercises !== undefined) {
        if (kind === 'week') return false;
        const personalized = validateRoutine({...routines[0], exercises:req.body.exercises});
        if (!personalized) return false;
        routines[0] = {...personalized, duration:estimateRoutineMinutes(personalized)};
      }
      const definitions = routines.map((routine, i) => ({ ...routine, id: `asignada-${id}-${i + 1}`, custom: true }));
      const remapped = repeatOn
        ? WEEKDAY_NAMES.map((_, day) => repeatOn.includes(day) ? definitions[0].id : null)
        : week?.map(slot => slot === null ? null : definitions[routines.findIndex(routine => routine.id === slot)].id) ?? null;
      const definition: Pick<TrainingAssignment, 'routines' | 'week' | 'weekMode'> = {
        routines: definitions, week: remapped, ...(repeatOn ? { weekMode: 'merge' } : {}),
      };
      const title = trainingAssignmentTitle(definition);
      await db.execute(`INSERT INTO training_assignments (id, trainer_id, student_id, title, definition, created_at)
        VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`, [id, trainerId, studentId, title, JSON.stringify(definition)]);
      return { id, title };
    });
    if (assignment === null) { res.status(404).json({ error: 'No encontramos un alumno vinculado a tu cuenta.' }); return; }
    if (!assignment) { res.status(422).json({ error: 'Revisá los ejercicios y guardá la rutina o semana antes de asignar.' }); return; }
    res.status(201).json(assignment);
  });

  router.post('/trainers/:id/questions', writeLimit, async (req: AuthedRequest, res) => {
    const trainer = accountId(req.params['id']);
    const {workoutId, question} = req.body ?? {};
    if (!trainer || typeof question !== 'string' || !question.trim() || question.length > 1000 ||
      typeof workoutId !== 'string' || !workoutId.length || workoutId.length>100) {
      res.status(400).json({error:'Elegí una sesión y escribí una consulta de hasta 1000 caracteres.'}); return;
    }
    const [result] = await pool.execute<import('mysql2').ResultSetHeader>(`INSERT INTO training_questions
      (trainer_id, student_id, workout_id, routine_name, finished_at, question, created_at)
      SELECT l.trainer_id, l.student_id, w.id, w.routine_name, w.finished_at, ?, UTC_TIMESTAMP(3)
      FROM training_links l JOIN workouts w ON w.user_id = l.student_id
      WHERE l.trainer_id = ? AND l.student_id = ? AND w.id = ? AND w.is_active = 0 AND w.finished_at IS NOT NULL`,
      [question.trim(),trainer,req.userId!,workoutId]);
    if (!result.affectedRows) {res.status(404).json({error:'Revisá el vínculo y sincronizá la sesión antes de consultar.'});return;}
    res.status(201).json({id:result.insertId});
  });

  router.put('/questions/:id/reply', writeLimit, async (req: AuthedRequest, res) => {
    const id = accountId(req.params['id']);
    const reply = req.body?.reply;
    if (!id || typeof reply !== 'string' || !reply.trim() || reply.length>1000) {
      res.status(400).json({error:'Escribí una respuesta de hasta 1000 caracteres.'}); return;
    }
    const [result] = await pool.execute<import('mysql2').ResultSetHeader>(`UPDATE training_questions SET reply = ?, answered_at = UTC_TIMESTAMP(3)
      WHERE id = ? AND trainer_id = ? AND reply IS NULL`, [reply.trim(),id,req.userId!]);
    if (!result.affectedRows) {res.status(404).json({error:'La consulta ya se respondió o no está disponible.'});return;}
    res.status(204).end();
  });

  router.put('/trainers/:id/weight', writeLimit, async (req: AuthedRequest, res) => {
    const trainerId = accountId(req.params['id']);
    const studentId = req.userId!;
    const shareWeight = req.body?.shareWeight;
    if (!trainerId || typeof shareWeight !== 'boolean') { res.status(400).json({ error: 'La preferencia de peso no es válida.' }); return; }
    const updated = await transaction(pool, async db => {
      if (!await linkFor(db, trainerId, studentId)) return false;
      await db.execute('UPDATE training_links SET share_weight = ? WHERE trainer_id = ? AND student_id = ?', [shareWeight, trainerId, studentId]);
      return true;
    });
    if (!updated) { res.status(404).json({ error: 'No encontramos un entrenador vinculado a tu cuenta.' }); return; }
    res.status(204).end();
  });

  router.delete('/links/:role/:id', writeLimit, async (req: AuthedRequest, res) => {
    const id = accountId(req.params['id']);
    const role = req.params['role'];
    if (!id || (role !== 'student' && role !== 'trainer')) { res.status(400).json({ error: 'El vínculo no es válido.' }); return; }
    const me = req.userId!;
    await pool.execute('DELETE FROM training_links WHERE trainer_id = ? AND student_id = ?', role === 'student' ? [me, id] : [id, me]);
    res.status(204).end();
  });

  return router;
}
