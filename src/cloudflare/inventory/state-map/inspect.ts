// state.inspect for one trusted session.
import type { Json, JsonObject } from '../../../core/json-schema.ts';
import type { ResourceKind, Result } from '../../architecture/catalog/index.ts';
import {
  type Answer, childrenOf, codesOf, type Coverage, failureOf, type GraphSession, type Handler, linkOf, listChildren, type Listed, nodeKey, type Read, type Subject, subjectOf, targetOf, timesOf, unavailable,
} from '../graph/index.ts';
import type { WorkerConfig } from '../worker-map/index.ts';
import type { MigrationHistory } from './history.ts';
import { DETAILS } from './operations.ts';
import {
  type Header, isFull, type ObjectClass, readClasses, readConsumers, readKeys, readMigrations, readMigrationTable, readObjects, readQueues, readSchema, STATE_READERS,
} from './readers.ts';
import { objectId, type SchemaObject, SQL_NAME } from './shape.ts';

export interface StateMapOptions {
  /** From createInventory with STATE_READERS, so that the graph shows what an inspection found. */
  readonly session: GraphSession;
  readonly worker: WorkerConfig | null;
  readonly history: MigrationHistory | null;
  /** The schema that the reviewed migrations make, from `rehearse`. */
  readonly schema: readonly SchemaObject[] | null;
}
export interface StateMap { call(tool: string, input: unknown, signal?: AbortSignal): Promise<Result> }

const STORES: readonly ResourceKind[] = ['d1', 'r2', 'kv', 'queue', 'durable-object'];
const MAX_PREFIXES = 20;
const findings = (...codes: readonly (string | false)[]): JsonObject[] => codes.filter((c) => c !== false).map((code) => ({ code }));
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const failed = (...all: readonly Coverage[]): Listed => ({ items: [], observedAt: timesOf(...all), warnings: codesOf(...all), failure: failureOf(all[0]!) ?? { status: 'failed', code: 'PROVIDER' } });

export function createStateMap({ session, worker, history, schema }: StateMapOptions): StateMap {
  /** The ref of an assigned resource in the account of the subject, by provider identity. */
  const refTo = ({ scope, on }: Subject, kind: ResourceKind, providerId: string): string | null => {
    if (!scope.resources.some((r) => r.kind === kind && r.account === on.account && r.providerId === providerId)) return null;
    return session.refOf(nodeKey(scope, scope.accounts.find((a) => a.alias === on.account)!.accountId, null, { kind, providerId }));
  };

  async function metadata(s: Subject): Promise<Answer> {
    const { kind } = s.on;
    if (!session.isCurrent(s.scope, kind)) session.learn(s.scope, await STATE_READERS[kind]!(s), kind);
    const graph = session.graph(s.scope);
    const node = graph.nodes.get(s.key)!;
    const seen = session.observations(s.scope).filter((o) => o.kind === kind && o.account === s.on.account && (o.subject ?? s.on.providerId) === s.on.providerId).map((o) => o.coverage);
    // An older answer is still worth showing, with its age. Without any there is only the reason.
    const failure = node.observed === null && node.state !== 'absent' ? seen.map(failureOf).find((f) => f) ?? null : null;
    const facts = node.observed ?? {};
    const resource = session.present(node, session.relations(graph));
    return {
      data: {
        resource: resource as unknown as Json, details: Object.fromEntries(Object.entries(facts).filter(([k, v]) => Object.hasOwn(DETAILS, k) && v !== null)),
        findings: findings(facts['nameMatches'] === false && 'name-differs', facts['deliveryPaused'] === true && 'delivery-paused'),
      },
      observedAt: [resource.observedAt], warnings: [...seen.flatMap((c) => codesOf(c)), ...(resource.freshness === 'stale' ? ['stale'] : [])], failure,
    };
  }

  async function consumers(s: Subject): Promise<Listed> {
    const got = await readConsumers(s);
    if (failureOf(got.coverage)) return failed(got.coverage);
    const names = await readQueues(s, s.on.account);
    const namesKnown = names.coverage.state === 'complete';
    if (!failureOf(names.coverage)) session.learn(s.scope, [names.observation]);
    const own = names.queues.find((q) => q.node.providerId === s.on.providerId);
    const place = (ref: string | null, known = true): JsonObject & { state: string } => (ref !== null ? { state: 'assigned', ref } : { state: known ? 'not-assigned' : 'unknown' });
    const letters = (name: string | null): JsonObject & { state: string } => {
      if (name === null) return { state: 'none' };
      const id = names.ids.get(name);
      return place(id === undefined ? null : refTo(s, 'queue', id), namesKnown && name !== 'unknown');
    };
    const wanted = worker?.consumers.filter((c) => c.queue === linkOf(s.on)) ?? [];
    const mine = (script: string | null): boolean => script !== null && s.scope.resources.some((r) => r.kind === 'worker' && r.account === s.on.account && r.providerId === script && linkOf(r) === worker?.name);
    const items = got.items.map((c) => {
      const want = mine(c.script) ? wanted[0] : undefined;
      const drift = want ? [...(want.maxRetries !== null && c.settings['maxRetries'] !== want.maxRetries ? ['maxRetries'] : []), ...(c.deadLetter !== want.deadLetter ? ['deadLetter'] : [])] : [];
      const [script, dead] = [c.script === null ? { state: 'none' } : c.script === 'unknown' ? { state: 'unknown' } : place(refTo(s, 'worker', c.script)), letters(c.deadLetter)] as const;
      return {
        id: c.id, node: { kind: 'queue-consumer' as const, providerId: c.id, facts: {}, within: targetOf(s) },
        extra: {
          consumerType: c.type, state: want ? (drift.length ? 'drifted' : 'matched') : c.script === 'unknown' ? 'unknown' : 'undeclared', drift, ...c.settings, workerState: script.state, deadLetterState: dead.state,
          ...('ref' in script ? { workerRef: script.ref } : {}), ...('ref' in dead ? { deadLetterRef: dead.ref } : {}),
        } as JsonObject,
      };
    });
    const all = got.coverage.state === 'complete';
    const states = items.map((i) => i.extra);
    const listed = listChildren(session, s, [childrenOf(s, 'queue-consumer', { ...got, items })]);
    return {
      ...listed, warnings: [...listed.warnings, ...codesOf(names.coverage), ...(own && own.producers === null ? ['producers-not-readable'] : [])],
      beside: {
        producers: (own?.producers ?? []).slice(0, 40).map((p) => { const { state, ref } = place(refTo(s, p.type === 'worker' ? 'worker' : 'r2', p.name)) as { state: string; ref?: string }; return { producerType: p.type, state, ...(ref === undefined ? {} : { ref }) }; }),
        producersKnown: !!own?.producers,
        findings: findings(
          all && !items.length && 'no-consumer', own?.producers?.length === 0 && 'no-producer', all && wanted.length > 0 && !got.items.some((c) => mine(c.script)) && 'declared-consumer-absent',
          states.some((x) => x['deadLetterState'] === 'none') && 'no-dead-letter', states.some((x) => x['deadLetterState'] === 'not-assigned') && 'dead-letter-outside-scope',
          states.some((x) => x['workerState'] === 'not-assigned') && 'consumer-outside-scope',
        ),
      },
    };
  }

  async function namespace(s: Subject): Promise<Listed> {
    const { items: seen, coverage } = await readClasses(s);
    if (failureOf(coverage)) return failed(coverage);
    // A class of another Worker is written as `script/class`, and is not this Worker's to have.
    const bound = linkOf(s.on) === worker?.name ? worker.bindings.flatMap((b) => (b.target?.kind === 'durable-object' && !b.target.name.includes('/') ? [b.target.name] : [])) : [];
    const declared = new Map<string, boolean | null>([...bound.map((c) => [c, null] as const), ...(linkOf(s.on) === worker?.name ? [...(history?.classes ?? [])].map(([c, { sqlite }]) => [c, sqlite] as const) : [])]);
    const view = (c: ObjectClass): JsonObject => {
      const drift = typeof declared.get(c.className) === 'boolean' && c.sqlite !== null && declared.get(c.className) !== c.sqlite ? ['sqlite'] : [];
      const ref = refTo(s, 'durable-object', c.id);
      return { className: c.className, state: !declared.has(c.className) ? 'undeclared' : drift.length ? 'drifted' : 'matched', drift, ...(c.sqlite === null ? {} : { sqlite: c.sqlite }), assigned: ref !== null, ...(ref === null ? {} : { ref }) };
    };
    const missing = [...declared.keys()].filter((c) => !seen.some((x) => x.className === c)).map((className) => ({ className, state: coverage.state === 'complete' ? 'absent' : 'unknown', drift: [], assigned: false }));
    return { items: [...seen.map(view), ...missing].sort((a, b) => byText(a['className'] as string, b['className'] as string)), observedAt: timesOf(coverage), warnings: codesOf(coverage) };
  }

  async function compareSchema(s: Subject): Promise<Listed> {
    const { items: seen, coverage } = await readSchema(s);
    if (failureOf(coverage)) return failed(coverage);
    const whole = coverage.state === 'complete' && !isFull(seen);
    const found = new Map(seen.map((o) => [objectId(o), o]));
    const expected = (schema ?? []).filter((o) => SQL_NAME.test(o.name));
    const items = expected.map((o) => {
      const now = found.get(objectId(o));
      return { name: o.name, objectType: o.type, state: now ? (now.digest === o.digest && now.table === o.table ? 'matched' : 'drifted') : whole ? 'absent' : 'unknown' };
    });
    const known = new Set(schema?.map(objectId));
    const undeclared = seen.filter((o) => !known.has(objectId(o))).length;
    const differs = undeclared > 0 || items.some((i) => i.state === 'drifted' || i.state === 'absent');
    return {
      items: items.sort((a, b) => byText(`${a.objectType} ${a.name}`, `${b.objectType} ${b.name}`)), observedAt: timesOf(coverage), warnings: [...codesOf(coverage), ...(isFull(seen) ? ['truncated'] : [])],
      // How many there are, and not what they are called: a name nobody declared can say anything.
      beside: { undeclared, comparison: schema === null ? 'no-reference' : differs ? 'differs' : whole ? 'match' : 'incomplete' },
    };
  }

  async function migrations(s: Subject): Promise<Listed> {
    const table = await readMigrationTable(s);
    // An answer that is not understood is no reason to say that nothing was applied.
    if (table.coverage.state !== 'complete') return failed(table.coverage);
    const wanted = history?.d1 ?? [];
    const present = table.items.length === 1;
    const got = present ? await readMigrations(s) : { items: [], coverage: table.coverage };
    if (failureOf(got.coverage)) return failed(got.coverage);
    const whole = got.coverage.state === 'complete' && !isFull(got.items);
    const applied = [...got.items].sort((a, b) => a.id - b.id).map((m) => m.name);
    const known = applied.filter((n) => wanted.some((m) => m.name === n));
    const order = wanted.filter((m) => known.includes(m.name)).map((m) => m.name);
    const last = wanted.findLastIndex((m) => known.includes(m.name));
    return {
      items: wanted.map((m) => ({ ...m, state: known.includes(m.name) ? 'applied' : whole ? 'pending' : 'unknown' })), observedAt: timesOf(table.coverage, got.coverage),
      warnings: [...codesOf(got.coverage), ...(isFull(got.items) ? ['truncated'] : []), ...(history === null ? ['no-reference'] : [])],
      beside: {
        unexpected: applied.length - known.length, table: present ? 'present' : 'absent',
        findings: findings(
          !present && 'migration-table-absent', whole && new Set(known).size < last + 1 && 'migration-skipped', new Set(known).size !== known.length && 'migration-repeated',
          [...new Set(known)].some((n, i) => n !== order[i]) && 'migration-order-differs', applied.length > known.length && history !== null && 'migration-unexpected',
        ),
      },
    };
  }

  /** Objects or keys under the prefixes that an operator approved. Without one there is nothing to ask for. */
  async function under(s: Subject, load: (read: Read, on: Subject['on'], prefix: string) => Promise<{ readonly items: readonly Header[]; readonly coverage: Coverage }>): Promise<Listed> {
    const approved = (s.on.prefixes ?? []).filter((p) => /^[\x21-\x7e]{1,512}$/.test(p));
    if (!approved.length) return { items: [], observedAt: [], warnings: ['no-approved-prefix'], failure: { status: 'denied', code: 'DENIED' } };
    const all: Coverage[] = [];
    const items = new Map<string, JsonObject>();
    for (const [i, prefix] of approved.slice(0, MAX_PREFIXES).entries()) {
      const got = await load(s.read, s.on, prefix);
      all.push(got.coverage);
      for (const { key, facts } of got.items) if (!items.has(key)) items.set(key, { ref: session.refOf(JSON.stringify(['held', s.key, key])), prefix: i + 1, ...facts });
    }
    if (all.every((c) => failureOf(c))) return failed(...all);
    return { items: [...items.values()], observedAt: timesOf(...all), warnings: [...codesOf(...all), ...(approved.length > MAX_PREFIXES ? ['truncated'] : [])] };
  }

  const inspect: Handler = async (call, scope, read) => {
    const on = (...kinds: ResourceKind[]): Subject => subjectOf(session, scope, read, call.input.target, kinds);
    const page = (s: Subject, load: (s: Subject) => Promise<Listed>): Promise<Answer> => session.page(call, scope, () => load(s));
    switch (call.spec.variant) {
      case 'metadata': return metadata(on(...STORES));
      case 'consumers': return page(on('queue'), consumers);
      case 'namespace': return page(on('worker'), namespace);
      case 'schema': return page(on('d1'), compareSchema);
      case 'migrations': return page(on('d1'), migrations);
      case 'objectHeaders': return page(on('r2'), (s) => under(s, readObjects));
      case 'keyMetadata': return page(on('kv'), (s) => under(s, readKeys));
      default: throw unavailable();
    }
  };
  return { call: (tool, input, signal) => session.call(tool, input, { 'state.inspect': inspect }, signal) };
}
