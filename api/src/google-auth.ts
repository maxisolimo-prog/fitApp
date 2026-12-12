import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { createAccount, duplicateAccount, normalizedEmail } from './accounts.ts';
import { createSession, destroySession, rateLimit, readCookie, sessionUser } from './auth.ts';

type Intent = 'login' | 'link' | 'delete';
type Result = 'ok' | 'linked' | 'deleted' | 'existing' | 'different' | 'cancelled' | 'failed' | 'local';
const CALLBACK = '/api/auth/google/callback';
const COOKIE = 'fitapp_google_attempt';
const ATTEMPT_MS = 10 * 60_000;

interface Attempt {
  state: string;
  nonce: string;
  verifier: string;
  origin: string;
  intent: Intent;
  userId: number | null;
  expiresAt: number;
}

interface GoogleIdentity { subject: string; email: string }
interface AuthAccount extends RowDataPacket { id: number; has_password: number; linked: number }

export interface GoogleOAuth {
  origins: ReadonlySet<string>;
  signingKey: string;
  authorizationUrl(attempt: Attempt): string;
  exchange(code: string, attempt: Attempt): Promise<GoogleIdentity>;
}

export function googleOAuth(): GoogleOAuth | null {
  const clientId = process.env['GOOGLE_OAUTH_CLIENT_ID']?.trim();
  const clientSecret = process.env['GOOGLE_OAUTH_CLIENT_SECRET']?.trim();
  const origins = new Set((process.env['GOOGLE_OAUTH_ORIGINS'] ?? '').split(',').map(value => value.trim()).filter(Boolean));
  if (!clientId || !clientSecret || !origins.size) return null;
  for (const origin of origins) {
    const url = new URL(origin);
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.origin !== origin || (url.protocol !== 'https:' && !local)) {
      throw new Error('GOOGLE_OAUTH_ORIGINS debe contener orígenes HTTPS o localhost sin ruta.');
    }
  }

  const google = new OAuth2Client({ clientId, clientSecret });
  return {
    origins,
    signingKey: clientSecret,
    authorizationUrl(attempt) {
      return google.generateAuthUrl({
        scope: ['openid', 'email'], prompt: 'select_account', redirect_uri: attempt.origin + CALLBACK,
        state: attempt.state, nonce: attempt.nonce, code_challenge_method: CodeChallengeMethod.S256,
        code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
      });
    },
    async exchange(code, attempt) {
      const { tokens } = await google.getToken({ code, codeVerifier: attempt.verifier, redirect_uri: attempt.origin + CALLBACK });
      if (!tokens.id_token) throw new Error('Falta el ID token.');
      const profile = (await google.verifyIdToken({ idToken: tokens.id_token, audience: clientId })).getPayload();
      const email = normalizedEmail(profile?.email);
      if (!email || profile?.email_verified !== true || profile.nonce !== attempt.nonce
        || typeof profile.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(profile.sub)) {
        throw new Error('Identidad de Google inválida.');
      }
      return { subject: profile.sub, email };
    },
  };
}

function attemptSignature(payload: string, key: string): Buffer {
  return createHmac('sha256', key).update('fitapp.google.oauth.').update(payload).digest();
}

function makeCookie(attempt: Attempt, key: string): string {
  const payload = Buffer.from(JSON.stringify(attempt)).toString('base64url');
  return payload + '.' + attemptSignature(payload, key).toString('base64url');
}

function getAttempt(req: Request, provider: GoogleOAuth): Attempt | null {
  const raw = readCookie(req, COOKIE);
  if (!raw || raw.length > 2000 || !/^[\w-]+\.[\w-]{43}$/.test(raw)) return null;
  const [payload, signature] = raw.split('.');
  const expected = attemptSignature(payload, provider.signingKey);
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const attempt = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Attempt;
  return attempt.expiresAt > Date.now() && provider.origins.has(attempt.origin) ? attempt : null;
}

function reply(res: Response, result: Result): void {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.redirect(303, `/?google=${result}#profile`);
}

async function googleUser(pool: Pool, subject: string): Promise<number | null> {
  const [rows] = await pool.execute<AuthAccount[]>('SELECT id FROM users WHERE google_subject = ?', [subject]);
  return rows[0] ? Number(rows[0].id) : null;
}

async function signIn(pool: Pool, res: Response, identity: GoogleIdentity): Promise<Result> {
  let userId = await googleUser(pool, identity.subject);
  if (!userId) {
    try { userId = await createAccount(pool, identity.email, null, identity.subject); }
    catch (error) {
      if (!duplicateAccount(error)) throw error;
      userId = await googleUser(pool, identity.subject);
      if (!userId) return 'existing';
    }
  }
  await createSession(pool, res, userId);
  return 'ok';
}

async function linkGoogle(pool: Pool, userId: number, identity: GoogleIdentity): Promise<Result> {
  try {
    const [result] = await pool.execute<ResultSetHeader>(
      'UPDATE users SET google_subject = ? WHERE id = ? AND email = ? AND (google_subject IS NULL OR google_subject = ?)',
      [identity.subject, userId, identity.email, identity.subject],
    );
    return result.affectedRows ? 'linked' : 'different';
  } catch (error) {
    if (duplicateAccount(error)) return 'different';
    throw error;
  }
}

export function googleAuthRoutes(pool: Pool, provider: GoogleOAuth | null, scale: number) {
  const router = Router();
  const limiter = rateLimit(20 * scale, ATTEMPT_MS, req => req.ip ?? 'unknown');
  const cookie = (origin: string) => ({ httpOnly: true, sameSite: 'lax', path: '/api/auth/google', secure: origin.startsWith('https:') } as const);

  router.post('/status', async (req, res) => {
    const enabled = provider?.origins.has(req.get('Origin') ?? '') === true;
    const userId = await sessionUser(pool, req);
    if (!userId) { res.json({ enabled, linked: false, hasPassword: false }); return; }
    const [rows] = await pool.execute<AuthAccount[]>(
      'SELECT google_subject IS NOT NULL AS linked, password_hash IS NOT NULL AS has_password FROM users WHERE id = ?', [userId],
    );
    res.json({ enabled, linked: !!rows[0]?.linked, hasPassword: !!rows[0]?.has_password });
  });

  router.post('/start', limiter, async (req, res) => {
    const origin = req.get('Origin') ?? '';
    if (!provider?.origins.has(origin)) { res.status(503).json({ error: 'Google todavía no está habilitado en esta dirección.' }); return; }
    const intent = req.body?.intent as Intent;
    if (intent !== 'login' && intent !== 'link' && intent !== 'delete') { res.status(400).json({ error: 'La solicitud no es válida.' }); return; }
    const userId = await sessionUser(pool, req);
    if (intent !== 'login' && !userId) { res.status(401).json({ error: 'Ingresá a tu cuenta para continuar.' }); return; }
    if (intent === 'login' && userId) { res.status(409).json({ error: 'Ya tenés una sesión abierta. Cerrala para ingresar con otra cuenta.' }); return; }
    const attempt: Attempt = {
      origin, intent, userId, expiresAt: Date.now() + ATTEMPT_MS,
      state: randomBytes(32).toString('base64url'), verifier: randomBytes(32).toString('base64url'),
      nonce: randomBytes(32).toString('base64url'),
    };
    res.cookie(COOKIE, makeCookie(attempt, provider.signingKey), { ...cookie(origin), maxAge: ATTEMPT_MS });
    res.json({ url: provider.authorizationUrl(attempt) });
  });

  router.get('/callback', limiter, async (req, res) => {
    const attempt = provider ? getAttempt(req, provider) : null;
    if (!provider || !attempt || req.query['state'] !== attempt.state) { reply(res, 'failed'); return; }
    res.clearCookie(COOKIE, cookie(attempt.origin));
    if (req.query['error'] === 'access_denied') { reply(res, 'cancelled'); return; }
    const code = req.query['code'];
    if (typeof code !== 'string' || !code || code.length > 4096) { reply(res, 'failed'); return; }
    let identity: GoogleIdentity;
    try { identity = await provider.exchange(code, attempt); }
    catch {
      console.error('Falló el acceso con Google.');
      reply(res, 'failed');
      return;
    }
    const userId = await sessionUser(pool, req);
    if (userId !== attempt.userId) { reply(res, 'local'); return; }
    if (attempt.intent === 'login') { reply(res, await signIn(pool, res, identity)); return; }
    if (!userId) { reply(res, 'local'); return; }
    if (attempt.intent === 'link') { reply(res, await linkGoogle(pool, userId, identity)); return; }
    const [deleted] = await pool.execute<ResultSetHeader>('DELETE FROM users WHERE id = ? AND google_subject = ?', [userId, identity.subject]);
    if (!deleted.affectedRows) { reply(res, 'different'); return; }
    await destroySession(pool, req, res);
    reply(res, 'deleted');
  });
  return router;
}
