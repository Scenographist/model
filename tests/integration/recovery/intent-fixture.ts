// Disposable model of product-owned boundaries. No production service uses this.
import { appendFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { digestJson } from '../../../src/core/digest.ts';

export interface Intent {
  readonly account: string; readonly project: string; readonly operation: string;
  readonly attempt: string; readonly epoch: number; readonly revision: number; readonly delta: number;
}
export type Boundary = 'claim' | 'dispatch' | 'worked' | 'result' | 'receipt' | 'take';
export type Decision = 'COMPLETED' | 'OUTCOME_UNKNOWN' | 'INTENT_CONFLICT' | 'NOT_PERMITTED' | 'STALE_REVISION' | 'ALREADY_UNDONE';
type Phase = 'claimed' | 'dispatched' | 'ready' | 'committed';
interface Entry { readonly body: string; readonly phase: Phase; readonly until: number }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS operations(key TEXT PRIMARY KEY, body TEXT NOT NULL, phase TEXT NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS attempts(scope TEXT NOT NULL, id TEXT NOT NULL, operation TEXT NOT NULL, PRIMARY KEY(scope,id));
CREATE TABLE IF NOT EXISTS scenes(scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, value INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS edits(key TEXT PRIMARY KEY, scope TEXT NOT NULL, afterRevision INTEGER NOT NULL, delta INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS receipts(key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS takes(key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS debits(key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS undos(key TEXT PRIMARY KEY);
`;
const WHOLE = 60_000;
const scopeOf = ({ account, project }: Intent): string => digestJson([account, project]);
export const intentKey = (i: Intent): string => digestJson([scopeOf(i), i.operation]);

function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = run();
    db.exec('COMMIT');
    return out;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
function open(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
  db.exec(SCHEMA);
  return db;
}

export function execute(path: string, invocations: string, intent: Intent, now: number, epoch: number, after: (boundary: Boundary) => void = () => {}): Decision {
  if (intent.epoch !== epoch) return 'NOT_PERMITTED';
  const key = intentKey(intent), scope = scopeOf(intent), body = digestJson({ scope, revision: intent.revision, delta: intent.delta, epoch });
  const db = open(path);
  try {
    const found = transaction(db, () => {
      const row = db.prepare('SELECT body,phase,until FROM operations WHERE key=?').get(key) as Entry | undefined;
      if (row && row.body !== body) return 'INTENT_CONFLICT' as const;
      const used = db.prepare('SELECT operation FROM attempts WHERE scope=? AND id=?').get(scope, intent.attempt);
      if (used && used['operation'] !== key) return 'INTENT_CONFLICT' as const;
      if (row && row.until <= now) return 'OUTCOME_UNKNOWN' as const;
      db.prepare('INSERT OR IGNORE INTO attempts VALUES(?,?,?)').run(scope, intent.attempt, key);
      if (!row) db.prepare("INSERT INTO operations VALUES(?,?,'claimed',?)").run(key, body, now + WHOLE);
      return row?.phase ?? 'claimed';
    });
    if (found === 'OUTCOME_UNKNOWN' || found === 'INTENT_CONFLICT') return found;
    if (found === 'dispatched') return 'OUTCOME_UNKNOWN';

    if (found === 'claimed') {
      after('claim');
      if (db.prepare("UPDATE operations SET phase='dispatched' WHERE key=? AND phase='claimed'").run(key).changes !== 1) return 'OUTCOME_UNKNOWN';
      after('dispatch');
      appendFileSync(invocations, `${key}\n`, { mode: 0o600, flush: true });
      after('worked');
      db.prepare("UPDATE operations SET phase='ready' WHERE key=? AND phase='dispatched'").run(key);
      after('result');
    }
    const committed = transaction(db, () => {
      const phase = db.prepare('SELECT phase FROM operations WHERE key=?').get(key)?.['phase'];
      if (phase === 'committed') return 'COMPLETED' as const;
      if (phase !== 'ready') return 'OUTCOME_UNKNOWN' as const;
      db.prepare('INSERT OR IGNORE INTO scenes VALUES(?,0,0)').run(scope);
      const edited = db.prepare('UPDATE scenes SET revision=revision+1,value=value+? WHERE scope=? AND revision=?').run(intent.delta, scope, intent.revision);
      if (edited.changes !== 1) return 'STALE_REVISION' as const;
      db.prepare('INSERT INTO edits VALUES(?,?,?,?)').run(key, scope, intent.revision + 1, intent.delta);
      db.prepare('INSERT INTO receipts VALUES(?)').run(key);
      db.prepare('INSERT INTO debits VALUES(?)').run(key);
      db.prepare("UPDATE operations SET phase='committed' WHERE key=?").run(key);
      return 'COMPLETED' as const;
    });
    if (committed !== 'COMPLETED') return committed;
    after('receipt');
    db.prepare('INSERT OR IGNORE INTO takes VALUES(?)').run(key);
    after('take');
    return 'COMPLETED';
  } finally { db.close(); }
}

export function undo(path: string, intent: Intent, epoch: number): Decision {
  if (intent.epoch !== epoch) return 'NOT_PERMITTED';
  const key = intentKey(intent), scope = scopeOf(intent), db = open(path);
  try {
    return transaction(db, () => {
      const original = db.prepare('SELECT body FROM operations WHERE key=?').get(key);
      if (!original) return 'OUTCOME_UNKNOWN';
      if (original['body'] !== digestJson({ scope, revision: intent.revision, delta: intent.delta, epoch })) return 'INTENT_CONFLICT';
      if (db.prepare('SELECT key FROM undos WHERE key=?').get(key)) return 'ALREADY_UNDONE';
      const edit = db.prepare('SELECT scope,afterRevision,delta FROM edits WHERE key=?').get(key);
      if (!edit || edit['scope'] !== scope) return 'OUTCOME_UNKNOWN';
      if (db.prepare('UPDATE scenes SET revision=revision+1,value=value-? WHERE scope=? AND revision=?').run(Number(edit['delta']), scope, Number(edit['afterRevision'])).changes !== 1) {
        return 'STALE_REVISION';
      }
      db.prepare('INSERT INTO undos VALUES(?)').run(key);
      return 'COMPLETED';
    });
  } finally { db.close(); }
}
