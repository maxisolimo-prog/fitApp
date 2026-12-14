import express, { type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'mysql2/promise';
import {
  createSession, destroySession, dummyPasswordHash, hashPassword, rateLimit, requireAuth,
  verifyPassword, type AuthedRequest,
} from './auth.ts';
import { config } from './config.ts';
import { loadState, saveState } from './state-repo.ts';
import { answerProgressQuestion, coachConfig, coachEnabled, generateCoachRoutine, hasClinicalRequest, parseCoachRequest, parseProgressQuestion, type CoachConfig } from './ai-coach.ts';
import { loadCoachUsage, reserveCoachUsage } from './coach-usage.ts';
import { gymRoutes } from './gym.ts';
import { coachDesk } from './coach-desk.ts';
import { passwordResetDelivery, resetPassword, sendPasswordReset, type PasswordResetDelivery } from './password-reset.ts';
import { createAccount, duplicateAccount, normalizedEmail } from './accounts.ts';
import { googleAuthRoutes, googleOAuth, type GoogleOAuth } from './google-auth.ts';
import { MIN_PASSWORD_LENGTH } from '../../src/app/core/account-password.ts';
import { trainingTeamRoutes } from './training-team.ts';
import { activityRoutes } from './admin.ts';

function body(req: Request): Record<string, unknown> {
  return req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
}

function credentials(req: Request): { email: string; password: string } | null {
  const { email: value, password } = body(req);
  const email = normalizedEmail(value);
  return email && typeof password === 'string' && password.length <= 200 ? { email, password } : null;
}

/** Express 5 forwards rejected promises to the error handler; this keeps handlers typed. */
const handle = (fn: (req: AuthedRequest, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => fn(req as AuthedRequest, res).catch(next);

export interface AppOptions {
  coach?: CoachConfig;
  coachFetch?: typeof fetch;
  reviewedRules?: boolean;
  resetDelivery?: PasswordResetDelivery;
  google?: GoogleOAuth | null;
  /** Multiplies every rate limit; tests that create many accounts raise it. */
  limitScale?: number;
}

export function createApp(pool: Pool, options: AppOptions = {}) {
  const scale = options.limitScale ?? 1;
  const app = express();
  app.disable('x-powered-by');
  // The preview server and ngrok forward requests from loopback.
  app.set('trust proxy', 'loopback');

  app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // CSRF: browsers cannot send application/json cross-site without a CORS preflight, which this API never allows.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.is('application/json')) {
      res.status(415).json({ error: 'Formato no soportado.' });
      return;
    }
    next();
  });
  // Only the state snapshot may be large; everything else is a few fields.
  app.use('/api/state', express.json({ limit: config.maxStateBytes }));
  app.use('/api/coach/desk/memory',express.json({limit:'96kb'}));
  app.use(express.json({ limit: '16kb' }));

  const auth = requireAuth(pool);
  const byIp = (req: Request) => req.ip ?? 'unknown';
  const byUser = (req: Request) => `user:${(req as AuthedRequest).userId}`;
  const loginLimit = rateLimit(10 * scale, 15 * 60_000, (req) => `${byIp(req)}|${credentials(req)?.email ?? 'invalid'}`);
  const loginIpLimit = rateLimit(50 * scale, 15 * 60_000, byIp);
  const registerLimit = rateLimit(5 * scale, 60 * 60_000, byIp);
  const recoveryLimit = rateLimit(10 * scale, 30 * 60_000, byIp);
  const recoveryEmailLimit = rateLimit(3 * scale, 30 * 60_000, req => normalizedEmail(body(req)['email']) ?? byIp(req));
  const resetLimit = rateLimit(20 * scale, 30 * 60_000, byIp);
  // A real session pushes at most every 1.5 s of inactivity; this only stops loops.
  const stateLimit = rateLimit(120 * scale, 10 * 60_000, byUser);
  const accountLimit = rateLimit(5 * scale, 15 * 60_000, byUser);
  const coachLimit = rateLimit(20 * scale, 60 * 60_000, byUser);
  const ai = options.coach ?? coachConfig();
  const delivery = options.resetDelivery ?? passwordResetDelivery();
  app.use('/api/auth/google', googleAuthRoutes(pool, options.google === undefined ? googleOAuth() : options.google, scale));
  app.use('/api/gym',gymRoutes(pool,scale));
  app.use('/api/training', trainingTeamRoutes(pool, scale));
  app.use('/api', activityRoutes(pool, ai, scale));
  app.use('/api/coach/desk',coachDesk(pool,ai,options.coachFetch,scale,options.reviewedRules===true));

  app.get('/api/coach/status', (req,res) => {
    res.json({enabled:coachEnabled(ai,String(req.query['brand']??'')),requiresAccount:true});
  });
  app.get('/api/coach/progress', (req, res) => {
    res.json({ enabled: coachEnabled(ai, String(req.query['brand'] ?? '')) });
  });
  app.post('/api/coach/progress', auth, coachLimit, handle(async (req, res) => {
    const input = parseProgressQuestion(req.body);
    if (!input) { res.status(400).json({ error: 'Escribí una consulta de entre 3 y 1.000 caracteres.' }); return; }
    if (!coachEnabled(ai, input.brand)) { res.status(503).json({ error: 'Las respuestas abiertas con IA están desactivadas.' }); return; }
    if (hasClinicalRequest(input.prompt)) { res.status(422).json({ error: 'Para consultar por dolor o lesiones, hablá con un profesional de salud.' }); return; }
    const reserved = await reserveCoachUsage(pool, req.userId!, ai.monthlyLimit);
    if (reserved !== 'ok') {
      res.status(429).json({ error: reserved === 'daily' ? 'Alcanzaste el límite de consultas con IA de hoy.' : 'Se alcanzó el cupo mensual de IA.' });
      return;
    }
    try { res.json({ answer: await answerProgressQuestion(input, ai, options.coachFetch) }); }
    catch { res.status(502).json({ error: 'La IA no pudo responder. Probá de nuevo en un momento.' }); }
  }));
  app.get('/api/coach/usage',auth,handle(async(req,res)=>{
    const brand=String(req.query['brand']??'');
    if(!coachEnabled(ai,brand)){res.json({enabled:false});return;}
    res.json({enabled:true,usage:await loadCoachUsage(pool,req.userId!,ai.monthlyLimit)});
  }));
  app.post('/api/coach/routine', auth, coachLimit, handle(async (req,res) => {
    const input=parseCoachRequest(req.body);
    if(!input){res.status(400).json({error:'Contanos qué querés entrenar y elegí un tiempo de 20 a 90 minutos.'});return;}
    if(!coachEnabled(ai,input.brand)){res.status(503).json({error:'La propuesta con IA todavía no está disponible. Podés usar la propuesta guiada.'});return;}
    if(hasClinicalRequest(input.prompt)){res.status(422).json({error:'Las molestias o lesiones necesitan una evaluación profesional. Esta función arma propuestas generales.'});return;}
    const reserved=await reserveCoachUsage(pool,req.userId!,ai.monthlyLimit);
    if(reserved!=='ok'){
      res.status(429).json({error:reserved==='daily'?'Alcanzaste tu límite de propuestas de hoy. Podés seguir con la propuesta guiada.':'Se alcanzó el cupo mensual de la aplicación. Podés seguir con la propuesta guiada.',code:reserved,
        usage:await loadCoachUsage(pool,req.userId!,ai.monthlyLimit)});return;
    }
    try{res.json({routine:await generateCoachRoutine(input,ai,options.coachFetch),usage:await loadCoachUsage(pool,req.userId!,ai.monthlyLimit)});}
    catch{res.status(502).json({error:'No pudimos obtener una propuesta válida. Tu borrador sigue intacto; podés usar la propuesta guiada.',usage:await loadCoachUsage(pool,req.userId!,ai.monthlyLimit)});}
  }));

  app.get('/api/health', handle(async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  }));

  app.post('/api/auth/register', registerLimit, handle(async (req, res) => {
    const input = credentials(req);
    if (!input) { res.status(400).json({ error: 'Ingresá un email válido y una contraseña.' }); return; }
    if (input.password.length < MIN_PASSWORD_LENGTH) {
      res.status(400).json({ error: `Usá una contraseña de al menos ${MIN_PASSWORD_LENGTH} caracteres.` }); return;
    }
    const hash = await hashPassword(input.password);
    try {
      const userId = await createAccount(pool, input.email, hash);
      await createSession(pool, res, userId);
      res.status(201).json({ email: input.email, revision: 0 });
    } catch (error) {
      if (duplicateAccount(error)) { res.status(409).json({ error: 'Ya existe una cuenta con ese email. Usá el método con el que la creaste.' }); return; }
      throw error;
    }
  }));

  app.post('/api/auth/login', loginIpLimit, loginLimit, handle(async (req, res) => {
    const input = credentials(req);
    if (!input) { res.status(400).json({ error: 'Ingresá tu email y tu contraseña.' }); return; }
    const [rows] = await pool.query('SELECT id, email, password_hash, revision FROM users WHERE email = ?', [input.email]);
    const user = (rows as { id: number; email: string; password_hash: string | null; revision: number }[])[0];
    const valid = await verifyPassword(input.password, user?.password_hash ?? dummyPasswordHash);
    if (!user?.password_hash || !valid || !await createSession(pool, res, Number(user.id), user.password_hash)) {
      res.status(401).json({ error: 'El email o la contraseña no coinciden.' }); return;
    }
    res.json({ email: user.email, revision: Number(user.revision) });
  }));

  app.post('/api/auth/recovery', recoveryLimit, recoveryEmailLimit, (req, res) => {
    const email = normalizedEmail(body(req)['email']);
    if (!email) { res.status(400).json({ error: 'Ingresá un email válido.' }); return; }
    const origin = req.get('Origin') ?? '';
    if (!delivery?.origins.has(origin)) {
      res.status(503).json({ error: 'La recuperación por email no está disponible en esta dirección.' }); return;
    }
    res.status(202).end();
    // Reply before checking for the account or contacting the provider.
    void sendPasswordReset(pool, delivery, email, origin).catch(() => {
      console.error('Falló el envío de un enlace de recuperación.');
    });
  });

  app.post('/api/auth/reset', resetLimit, handle(async (req, res) => {
    const { token, password } = body(req);
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || password.length > 200) {
      res.status(400).json({ error: `Usá una contraseña de entre ${MIN_PASSWORD_LENGTH} y 200 caracteres.` }); return;
    }
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token) || !await resetPassword(pool, token, password)) {
      res.status(422).json({ error: 'El enlace venció o ya se usó. Pedí uno nuevo.' }); return;
    }
    res.status(204).end();
  }));

  app.post('/api/auth/logout', handle(async (req, res) => {
    await destroySession(pool, req, res);
    res.status(204).end();
  }));

  app.get('/api/auth/me', auth, handle(async (req, res) => {
    const [rows] = await pool.query('SELECT email, revision FROM users WHERE id = ?', [req.userId]);
    const user = (rows as { email: string; revision: number }[])[0];
    res.json({ email: user.email, revision: Number(user.revision) });
  }));

  app.get('/api/state', auth, handle(async (req, res) => {
    res.json(await loadState(pool, req.userId!));
  }));

  app.put('/api/state', auth, stateLimit, handle(async (req, res) => {
    const { baseRevision, state } = body(req);
    if (typeof baseRevision !== 'number' || !Number.isInteger(baseRevision) || baseRevision < 0) {
      res.status(400).json({ error: 'Falta la revisión de los datos.' });
      return;
    }
    const result = await saveState(pool, req.userId!, baseRevision, state);
    if (result.ok) res.json({ revision: result.revision });
    else if ('conflict' in result) res.status(409).json({ error: 'Tus datos cambiaron en otro dispositivo.', ...result.conflict });
    else if ('outdated' in result) res.status(422).json({ error: 'Esta versión de la app es anterior a los datos de tu cuenta. Actualizá la app para seguir guardando; tus cambios quedan en este dispositivo.' });
    else res.status(422).json({ error: 'Los datos no tienen un formato FitApp válido.' });
  }));

  app.delete('/api/account', auth, accountLimit, handle(async (req, res) => {
    const { password } = body(req);
    const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [req.userId]);
    const user = (rows as { password_hash: string | null }[])[0];
    if (!user?.password_hash || typeof password !== 'string' || password.length > 200 || !(await verifyPassword(password, user.password_hash))) {
      res.status(401).json({ error: 'La contraseña no coincide.' });
      return;
    }
    await pool.query('DELETE FROM users WHERE id = ?', [req.userId]);
    await destroySession(pool, req, res);
    res.status(204).end();
  }));

  app.use('/api', (_req, res) => { res.status(404).json({ error: 'No encontrado.' }); });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = (error as { status?: number; type?: string }).status;
    if (status === 413) { res.status(413).json({ error: 'Los datos superan el tamaño máximo.' }); return; }
    if (status === 400) { res.status(400).json({ error: 'El cuerpo de la solicitud no es JSON válido.' }); return; }
    if (typeof status === 'number' && status >= 400 && status < 500) { res.status(status).json({ error: 'La solicitud no es válida.' }); return; }
    console.error(error);
    res.status(500).json({ error: 'Ocurrió un error en el servidor. Probá de nuevo en un rato.' });
  });

  return app;
}
