// The shape of a D1 schema without its text. Each object is a name, the table
// it belongs to and a digest of its definition, so a default value or a trigger
// body never leaves the reader.
import { sha256 } from '../../../core/digest.ts';
import { isPlainObject } from '../../../core/json-schema.ts';

export const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
export const OBJECT_TYPES = ['table', 'index', 'trigger', 'view'] as const;
export interface SchemaObject { readonly type: (typeof OBJECT_TYPES)[number]; readonly name: string; readonly table: string; readonly digest: string }
export const SQL_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

/** SQL without comments, and with single spaces outside quotes, so that only a real change counts. */
export const normalSql = (sql: string): string =>
  sql.replace(/('(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\])|(?:--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\s)+/g, (_m, quoted: string | undefined) => quoted ?? ' ').trim();

/** One row of the schema query, or null when it is not one. */
export function schemaObject(row: unknown): SchemaObject | null {
  if (!isPlainObject(row)) return null;
  const { type, name, tbl_name: table, sql } = row;
  if (!OBJECT_TYPES.includes(type as 'table') || typeof name !== 'string' || name.length > 1_000 || typeof table !== 'string' || typeof sql !== 'string') return null;
  return { type: type as SchemaObject['type'], name, table, digest: sha256(normalSql(sql)) };
}
export const objectId = (o: Pick<SchemaObject, 'type' | 'name'>): string => `${o.type} ${o.name}`;
