// The only SQL that this module can send. There are three constants, without a
// blank to fill in. They read the catalogue of the database and the names of
// applied migrations, and no row of any product table.
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson } from '../../../core/json-schema.ts';

export const ROW_LIMIT = 1_000;
const text = {
  /** Objects of the product. SQLite's own, D1's own and the migration table are left out. */
  'd1-schema': `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view') AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name <> 'd1_migrations' ORDER BY type, name LIMIT ${ROW_LIMIT}`,
  /** Asked first, because the next one fails on a database without the table. */
  'd1-migration-table': `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'`,
  'd1-migrations': `SELECT id, name FROM d1_migrations ORDER BY id LIMIT ${ROW_LIMIT}`,
} as const;
export type QueryId = keyof typeof text;
export interface Template { readonly id: QueryId; readonly body: { readonly sql: string }; readonly sha256: string }
/** Request bodies by template id, for the transport. It must check the digest against the operation. */
export const TEMPLATES = Object.freeze(Object.fromEntries(Object.entries(text).map(([id, sql]) => [id, Object.freeze({ id, body: Object.freeze({ sql }), sha256: digestJson({ sql }) })])) as unknown as Record<QueryId, Template>);
/** The same as text, which is what the bounded transport (#82) wants. */
export const TEMPLATE_TEXTS: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(Object.values(TEMPLATES).map(({ id, body }) => [id, canonicalJson(body)])));
