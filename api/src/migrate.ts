import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { dbConfig } from './config.ts';
import { createPool } from './db.ts';
import { addExtraRoutineTemplates } from './extra-routine-templates.ts';

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));

// MariaDB reciente exige quitar y recrear estas relaciones para convertir VARCHAR a VARBINARY.
// Se adapta solo la migración histórica pendiente; no se tocan bases que ya aplicaron 002.
const exactIdReferences = [
  { table: 'routine_exercises', name: 'fk_routine_exercises_routine', definition: 'FOREIGN KEY (user_id, routine_id) REFERENCES routines(user_id, id) ON DELETE CASCADE' },
  { table: 'workout_sets', name: 'fk_workout_sets_workout', definition: 'FOREIGN KEY (user_id, workout_id) REFERENCES workouts(user_id, id) ON DELETE CASCADE' },
];

async function dropExactIdForeignKeys(connection: PoolConnection): Promise<void> {
  for (const { table, name } of exactIdReferences) {
    // DDL commits implicitly. A retry may find that a previous run already dropped this key.
    const [rows] = await connection.query<RowDataPacket[]>(`
      SELECT 1 FROM information_schema.REFERENTIAL_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?
    `, [table, name]);
    if (rows.length > 0) {
      await connection.query('ALTER TABLE ?? DROP FOREIGN KEY ??', [table, name]);
    }
  }
}

/** Applies pending migrations/*.sql in name order and records them in schema_migrations. */
export async function migrate(pool: Pool, log: (message: string) => void = () => undefined): Promise<string[]> {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(255) NOT NULL PRIMARY KEY, applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
  const [rows] = await pool.query('SELECT name FROM schema_migrations');
  const applied = new Set((rows as { name: string }[]).map((row) => row.name));
  const files = (await readdir(migrationsDir)).filter((file) => file.endsWith('.sql')).sort();
  const done: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(migrationsDir + file, 'utf8');
    // DDL commits implicitly in MySQL, so statements run one by one; a failure stops before recording the file.
    // One connection per file, so session settings such as FOREIGN_KEY_CHECKS apply to every statement.
    const statements = sql.split(/;\s*(?:\r?\n|$)/).map((part) => part.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean);
    const connection = await pool.getConnection();
    const changesExactIds = file === '002_exact_ids.sql';
    const addsTemplates = file === '018_extra_routine_templates.sql';
    try {
      if (changesExactIds) await dropExactIdForeignKeys(connection);
      if (addsTemplates) await connection.beginTransaction();
      for (const statement of statements) {
        // Los CREATE históricos sin charset no deben heredar la collation arbitraria de una base nueva:
        // sus claves VARCHAR referencian tablas explícitamente utf8mb4_unicode_ci. No modifica tablas existentes.
        const createTable = /^CREATE\s+TABLE\b/i.test(statement);
        const hasCharset = /\b(?:CHARSET|CHARACTER\s+SET)\s*=?\s*\w+/i.test(statement);
        await connection.query(createTable && !hasCharset ? statement + ' DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci' : statement);
      }
      if (changesExactIds) {
        for (const { table, name, definition } of exactIdReferences) {
          await connection.query(`ALTER TABLE ?? ADD CONSTRAINT ?? ${definition}`, [table, name]);
        }
      }
      if (addsTemplates) await addExtraRoutineTemplates(connection);
      await connection.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
      if (addsTemplates) await connection.commit();
    } catch (error) {
      if (addsTemplates) await connection.rollback();
      throw error;
    } finally {
      await connection.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => undefined);
      connection.release();
    }
    log(`Migración aplicada: ${file}`);
    done.push(file);
  }
  return done;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const test = process.argv.includes('--test');
  const pool = createPool(dbConfig(test));
  migrate(pool, console.log)
    .then((done) => { if (!done.length) console.log('La base ya está al día.'); })
    .catch((error) => { console.error(error); process.exitCode = 1; })
    .finally(() => pool.end());
}
