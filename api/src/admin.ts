import { Router, type Request } from 'express';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { rateLimit, readCookie, requireAuth, SESSION_COOKIE, tokenHash, verifyPassword, type AuthedRequest } from './auth.ts';
import { fromSqlDateTime, transaction } from './db.ts';
import { coachEnabled, type CoachConfig } from './ai-coach.ts';
import { coachPeriods } from './coach-usage.ts';

const sessionKey = (req: Request) => tokenHash(readCookie(req, SESSION_COOKIE)!);
const byUser = (req: Request) => String((req as AuthedRequest).userId);

// A single row per account, even with several devices or a trainer who is also a learner.
// Reporting day starts at 03:00 UTC (Buenos Aires). Never send workout contents to the panel.
const report = `WITH boundaries AS (
  SELECT UTC_TIMESTAMP(3) AS stamp, DATE(UTC_TIMESTAMP() - INTERVAL 3 HOUR) + INTERVAL 3 HOUR AS today
), live AS (
  SELECT user_id, MAX(IF(seen_at > stamp - INTERVAL 90 SECOND,1,0)) AS online,
    MAX(IF(seen_at > stamp - INTERVAL 90 SECOND AND training_at > stamp - INTERVAL 90 SECOND,1,0)) AS training
  FROM sessions CROSS JOIN boundaries
  WHERE expires_at > stamp GROUP BY user_id
), workouts_by_user AS (
  SELECT user_id, COUNT(*) AS sessions_count, MAX(finished_at) AS last_workout,
    SUM(finished_at >= today - INTERVAL 6 DAY) AS week_count,
    SUM(finished_at >= today - INTERVAL 13 DAY AND finished_at < today - INTERVAL 6 DAY) AS prev_count,
    COUNT(DISTINCT IF(finished_at >= today - INTERVAL 6 DAY, DATE(finished_at - INTERVAL 3 HOUR), NULL)) AS days_count
  FROM workouts CROSS JOIN boundaries WHERE is_active=0 AND finished_at <= stamp GROUP BY user_id
), directory AS (
  SELECT u.id, u.name, u.email, u.created_at, a.seen_at, w.last_workout,
    COALESCE(w.sessions_count,0) AS sessions_count, COALESCE(w.week_count,0) AS week_count,
    COALESCE(w.prev_count,0) AS prev_count, COALESCE(w.days_count,0) AS days_count,
    l.user_id IS NOT NULL AS signed_in, COALESCE(l.online,0) AS online, COALESCE(l.training,0) AS training,
    IF(a.seen_at BETWEEN today AND stamp,1,0) AS seen_today, u.created_at BETWEEN today - INTERVAL 6 DAY AND stamp AS recent,
    (SELECT COUNT(*) FROM training_links WHERE trainer_id = u.id) AS students,
    EXISTS(SELECT 1 FROM training_links WHERE student_id = u.id) AS learner
  FROM users u CROSS JOIN boundaries LEFT JOIN user_activity a ON a.user_id=u.id
  LEFT JOIN live l ON l.user_id=u.id LEFT JOIN workouts_by_user w ON w.user_id=u.id
  WHERE NOT EXISTS(SELECT 1 FROM superadmins sa WHERE sa.user_id=u.id)
) `;

const conditions = new Map([
  ['all','1'], ['online','online=1'], ['training','training=1'], ['today','seen_today=1'],
  ['new','recent=1'], ['trained','week_count>0'], ['previous','prev_count>0'], ['repeated','week_count>0 AND prev_count>0'],
  ['regular','days_count>=2'], ['never','sessions_count=0'], ['inactive','sessions_count>0 AND week_count=0'],
  ['coaches','students>0'], ['students','learner=1'], ['activated','sessions_count>0']
]);

export function activityRoutes(pool: Pool, ai: CoachConfig, scale: number) {
  const router = Router();
  const auth = requireAuth(pool);
  router.post('/presence', auth, rateLimit(60*scale, 60_000, byUser), async (req: AuthedRequest, res) => {
    const id = req.userId!;
    await pool.execute(`UPDATE sessions SET seen_at=UTC_TIMESTAMP(3),
      training_at=IF(?,UTC_TIMESTAMP(3),NULL)
      WHERE token_hash=? AND user_id=? AND expires_at>UTC_TIMESTAMP(3)`,
      [req.body?.training === true, sessionKey(req), id]);
    await pool.execute(`INSERT INTO user_activity(user_id,seen_at) VALUES (?,UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE seen_at=GREATEST(seen_at, VALUES(seen_at))`,[id]);
    const [grants] = await pool.execute<RowDataPacket[]>('SELECT 1 FROM superadmins WHERE user_id=?',[id]);
    res.json({ admin: grants.length > 0 });
  });

  router.use('/admin', auth, rateLimit(60*scale, 60_000, byUser), async (req: AuthedRequest, res, next) => {
    const [grants] = await pool.execute<RowDataPacket[]>(`SELECT s.admin_until>UTC_TIMESTAMP(3) AS unlocked
      FROM superadmins a JOIN sessions s ON s.user_id=a.user_id
      WHERE a.user_id=? AND s.token_hash=? AND s.expires_at>UTC_TIMESTAMP(3)`,[req.userId!,sessionKey(req)]);
    if (!grants.length) { res.status(403).json({error:'Acceso reservado al superadministrador.'}); return; }
    res.locals['unlocked'] = Boolean(grants[0]['unlocked']);
    next();
  });

  router.post('/admin/unlock', rateLimit(5*scale, 15*60_000, byUser), async (req: AuthedRequest, res) => {
    const id = req.userId!;
    const password = req.body?.password;
    const [rows] = await pool.execute<RowDataPacket[]>('SELECT password_hash FROM users WHERE id=?',[id]);
    const hash = rows[0]?.['password_hash'];
    if (typeof password !== 'string' || password.length>200 || !hash || !await verifyPassword(password, hash)) {
      res.status(403).json({error:'Revisá tu contraseña.'}); return;
    }
    await transaction(pool, async db => {
      await db.execute(`UPDATE sessions SET admin_until=UTC_TIMESTAMP(3)+INTERVAL 15 MINUTE
        WHERE user_id=? AND token_hash=?`,[id,sessionKey(req)]);
      await db.execute('INSERT INTO admin_access_log(user_id,opened_at) VALUES (?,UTC_TIMESTAMP(3))',[id]);
    });
    res.status(204).end();
  });

  router.post('/admin/lock', async (req: AuthedRequest, res) => {
    await pool.execute('UPDATE sessions SET admin_until=NULL WHERE user_id=? AND token_hash=?',[req.userId!,sessionKey(req)]);
    res.status(204).end();
  });

  router.post('/admin/overview', async (req: AuthedRequest, res) => {
    if (!res.locals['unlocked']) { res.status(423).json({error:'Confirmá tu contraseña para ver el panel.'}); return; }
    const filter = conditions.get(String(req.body?.filter ?? 'all'));
    const page = Number(req.body?.page ?? 1);
    const search = String(req.body?.q ?? '').trim();
    if (!filter || !Number.isInteger(page) || page<1 || page>1000000 || search.length>254) {
      res.status(400).json({error:'Revisá los filtros.'}); return;
    }
    const where = ` WHERE (${filter}) AND (LOCATE(LOWER(?),LOWER(name)) OR LOCATE(LOWER(?),LOWER(email)) OR CAST(id AS CHAR)=?)`;
    const params = [search,search,search.replace(/^#/,'')];
    const data = await transaction(pool, async db => {
      const [stats] = await db.query<RowDataPacket[]>(report + `SELECT COUNT(*) AS total, SUM(online) AS online,
        SUM(training) AS training, SUM(seen_today) AS today, SUM(recent) AS newUsers,
        SUM(week_count>0) AS trained, SUM(prev_count>0) AS previous,
        SUM(week_count>0 AND prev_count>0) AS repeated, SUM(days_count>=2) AS regular,
        SUM(sessions_count>0) AS activated, SUM(week_count) AS workouts,
        SUM(students>0) AS coaches, SUM(learner) AS students,
        SUM(sessions_count>0 AND week_count=0) AS inactive FROM directory`);
      const [count] = await db.query<RowDataPacket[]>(report+'SELECT COUNT(*) AS n FROM directory'+where,params);
      const [rows] = await db.query<RowDataPacket[]>(report+'SELECT * FROM directory'+where+
        ' ORDER BY training DESC, online DESC, seen_at DESC, id DESC LIMIT 25 OFFSET ?',[...params,(page-1)*25]);
      const metrics = Object.fromEntries(Object.entries(stats[0]).map(([key,value])=>[key,Number(value)]));
      return {metrics, count:Number(count[0]['n']), page, users:rows.map(r=>({
        id:Number(r['id']),name:r['name'],email:r['email'],created:fromSqlDateTime(r['created_at']),
        seen:r['seen_at'] ? fromSqlDateTime(r['seen_at']) : null,
        last:r['last_workout'] ? fromSqlDateTime(r['last_workout']) : null,
        signedIn:Boolean(r['signed_in']),online:Boolean(r['online']),training:Boolean(r['training']),learner:Boolean(r['learner']),
        students:Number(r['students']),sessions:Number(r['sessions_count']),week:Number(r['week_count'])
      }))};
    });
    let monthly = null;
    if (coachEnabled(ai,'fitapp')) {
      const period = coachPeriods();
      const [usage] = await pool.execute<RowDataPacket[]>('SELECT requests FROM ai_monthly_usage WHERE month=?',[period.month]);
      const used = Number(usage[0]?.['requests'] ?? 0);
      monthly = {used,limit:ai.monthlyLimit,remaining:Math.max(0,ai.monthlyLimit-used),resetsAt:period.monthlyReset};
    }
    res.json({...data,monthly,updated:new Date().toISOString()});
  });
  return router;
}
