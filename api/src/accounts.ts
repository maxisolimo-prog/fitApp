import type { Pool, ResultSetHeader } from 'mysql2/promise';
import { defaultProfile } from '../../src/app/core/seed.ts';

export function normalizedEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export function duplicateAccount(error: unknown): boolean {
  return (error as { code?: string })?.code === 'ER_DUP_ENTRY';
}

export async function createAccount(pool: Pool, email: string, passwordHash: string | null, googleSubject: string | null = null): Promise<number> {
  const profile = defaultProfile;
  const [result] = await pool.execute<ResultSetHeader>(
    'INSERT INTO users (email, password_hash, google_subject, name, goal, level, weekly_goal, weight) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [email, passwordHash, googleSubject, profile.name, profile.goal, profile.level, profile.weeklyGoal, profile.weight],
  );
  return Number(result.insertId);
}
