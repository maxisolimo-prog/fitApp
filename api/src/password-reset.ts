import { createHash, randomBytes } from 'node:crypto';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { hashPassword } from './auth.ts';

interface ResetAccount extends RowDataPacket { user_id: number }
export interface PasswordResetDelivery {
  origins: ReadonlySet<string>;
  send(email: string, link: string): Promise<void>;
}

function digest(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export function passwordResetDelivery(): PasswordResetDelivery | undefined {
  const key = process.env['PASSWORD_RESET_MAIL_KEY'];
  const from = process.env['PASSWORD_RESET_MAIL_FROM'];
  const origins = new Set((process.env['PASSWORD_RESET_ORIGINS'] ?? '').split(',').map(value => value.trim()).filter(Boolean));
  if (!key || !from || origins.size === 0) return undefined;
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin) {
      throw new Error('PASSWORD_RESET_ORIGINS debe contener orígenes HTTPS sin ruta.');
    }
  }
  return {
    origins,
    async send(email, link) {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from, to: [email], subject: 'Restablecé tu contraseña',
          text: `Abrí este enlace para elegir una contraseña nueva:\n\n${link}\n\nEl enlace vence en 30 minutos. Si no solicitaste el cambio, podés ignorar este mensaje.`,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`El servicio de correo respondió ${response.status}.`);
    },
  };
}

export async function sendPasswordReset(pool: Pool, delivery: PasswordResetDelivery, email: string, origin: string): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  await pool.execute('DELETE FROM password_resets WHERE expires_at <= UTC_TIMESTAMP(3)');
  const [created] = await pool.execute<ResultSetHeader>(
    'INSERT INTO password_resets (token_hash, user_id, expires_at) SELECT ?, id, UTC_TIMESTAMP(3) + INTERVAL 30 MINUTE FROM users WHERE email = ?',
    [digest(token), email],
  );
  if (created.affectedRows === 0) return;
  const link = new URL('/', origin);
  link.hash = `restablecer=${token}`;
  try {
    await delivery.send(email, link.href);
  } catch (error) {
    await pool.execute('DELETE FROM password_resets WHERE token_hash = ?', [digest(token)]);
    throw error;
  }
}

export async function resetPassword(pool: Pool, token: string, password: string): Promise<boolean> {
  const tokenHash = digest(token);
  const [rows] = await pool.execute<ResetAccount[]>(
    'SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP(3)', [tokenHash],
  );
  if (!rows[0]) return false;
  const userId = rows[0].user_id;
  const hash = await hashPassword(password);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    // Serialize password changes and token consumption for the same account.
    await conn.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);
    const [consumed] = await conn.execute<ResultSetHeader>(
      'DELETE FROM password_resets WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP(3)', [tokenHash],
    );
    if (consumed.affectedRows === 0) {
      await conn.rollback();
      return false;
    }
    await conn.execute('UPDATE users SET password_hash = ? WHERE id = ?', [hash, userId]);
    await conn.execute('DELETE FROM password_resets WHERE user_id = ?', [userId]);
    await conn.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
    await conn.commit();
    return true;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}
