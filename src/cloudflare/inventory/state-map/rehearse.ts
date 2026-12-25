// Runs the product's migrations in an empty in-memory SQLite, to know what the
// schema should be. Not exported from index.ts, because node:sqlite prints a warning.
import { DatabaseSync } from 'node:sqlite';
import { sha256 } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { MigrationHistory } from './history.ts';
import { TEMPLATES } from './queries.ts';
import { schemaObject, type SchemaObject } from './shape.ts';

/** The schema after every migration of the history. Each file must have the digest that the history states. */
export function rehearse(history: MigrationHistory, read: (name: string) => string): readonly SchemaObject[] {
  const db = new DatabaseSync(':memory:');
  try {
    for (const { name, sha256: digest } of history.d1) {
      const sql = read(name);
      if (sha256(sql) !== digest) throw new Refusal('DIGEST_MISMATCH', 'a migration differs from the history');
      db.exec(sql);
    }
    return db.prepare(TEMPLATES['d1-schema'].body.sql).all().map((row) => schemaObject({ ...row }) ?? (() => { throw new Refusal('INVALID_SCHEMA', 'the schema holds something that is not known here'); })());
  } finally { db.close(); }
}
