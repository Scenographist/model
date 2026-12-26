// state.inspect for one trusted session.
import type { Json, JsonObject } from '../../../core/json-schema.ts';
import type { ResourceKind, Result } from '../../architecture/catalog/index.ts';
import {
  type Answer, childrenOf, codesOf, type Coverage, failureOf, type GraphSession, type Handler, linkOf, listChildren, type Listed, nodeKey, type Read, type Subject, subjectOf, targetOf, timesOf, unavailable,
  type GraphNode,
} from '../graph/index.ts';
import type { WorkerConfig } from '../worker-map/index.ts';
import type { MigrationHistory } from './history.ts';
import { DETAILS } from './operations.ts';
import {
  type Header, isFull, type ObjectClass, readBucketDomains, readClasses, readConsumers, readDevelopmentUrl, readKeys, readMigrations, readMigrationTable, readObjects, readQueues, readSchema, STATE_READERS,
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

const MAX_PRODUCERS = 40;
const STORES: readonly ResourceKind[] = ['d1', 'r2', 'kv', 'queue', 'durable-object'];
const MAX_PREFIXES = 20;
/** Pages that one request may read, over all prefixes. #62 sets it for a job. */
const MAX_PAGES = 10;
const findings = (...codes: readonly (string | false)[]): JsonObject[] => codes.filter((c) => c !== false).map((code) => ({ code }));
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const refusedHere = (warning: string): Listed => ({ items: [], observedAt: [], warnings: [warning], failure: { status: 'unavailable', code: 'UNAVAILABLE' } });
const failed = (...all: readonly Coverage[]): Listed => ({ items: [], observedAt: timesOf(...all), warnings: codesOf(...all), failure: failureOf(all[0]!) ?? { status: 'failed', code: 'PROVIDER' } });

/** The profile assigns a zone. What this session has read may say that it left, or no longer say that it is ours. */
function ownedZone({ state, reasons }: Pick<GraphNode, 'state' | 'reasons'>): 'assigned' | 'not-assigned' | 'unknown' {
  if (reasons.includes('OWNERSHIP_CHANGED')) return 'not-assigned';
  // Without the permission nobody asked, so there is nothing against the assignment. A refusal by the provider is something.
  return state === 'absent' || (state === 'inaccessible' && !reasons.includes('GRANT_MISSING')) || reasons.includes('CONFLICTING_OBSERVATIONS') || reasons.includes('OWNERSHIP_UNCONFIRMED') ? 'unknown' : 'assigned';
}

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

  /** Two independent ways to the whole bucket. What one of them says does not depend on whether the other could be read. */
  async function publicAccess(s: Subject): Promise<Answer> {
    if (s.on.providerId.includes('/')) return { data: {}, observedAt: [], warnings: ['jurisdiction-not-supported'], failure: { status: 'unavailable', code: 'UNAVAILABLE' } };
    const [managed, custom] = [await readDevelopmentUrl(s), await readBucketDomains(s)];
    const both = [managed.coverage, custom.coverage];
    const unanswered = failureOf(custom.coverage);
    if (unanswered && !managed.items.length) return { data: {}, observedAt: [], warnings: codesOf(...both), failure: failureOf(managed.coverage) ?? unanswered };
    const zones = new Map([...session.graph(s.scope).nodes.values()].filter((n) => n.kind === 'zone').map((n) => [n.alias, n]));
    const domains = custom.items.map(({ host, enabled, zoneId }): JsonObject => {
      const zone = s.scope.zones.find((z) => z.zoneId === zoneId && z.account === s.on.account);
      const zoneState = zoneId === null ? 'unknown' : zone ? ownedZone(zones.get(zone.alias)!) : 'not-assigned';
      // The tag keeps this apart from the refs of objects and keys, or an object with a guessed name would confirm the domain.
      return { domainRef: session.refOf(JSON.stringify(['bucket-domain', s.key, host])), enabled: enabled === null ? 'unknown' : enabled ? 'yes' : 'no', zoneState, ...(zoneState === 'assigned' ? { zoneRef: session.refOf(zones.get(zone!.alias)!.key) } : {}) };
    });
    const [url] = managed.items;
    return {
      data: { target: session.refOf(s.key), developmentUrl: url === undefined ? 'unknown' : url.on ? 'on' : 'off', domainsKnown: custom.coverage.state === 'complete' && domains.length <= 100, domains: domains.slice(0, 100) },
      observedAt: timesOf(...both.filter((c) => !failureOf(c))), warnings: [...codesOf(...both), ...(domains.length > 100 ? ['truncated'] : [])],
    };
  }

  async function consumers(s: Subject): Promise<Listed> {
    const got = await readConsumers(s);
    if (failureOf(got.coverage)) return failed(got.coverage);
    const names = await readQueues(s, s.on.account);
    const namesKnown = names.coverage.state === 'complete' && names.queues.every((q) => q.name !== null);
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
      // A setting that the answer lacks or garbles is not known to differ.
      const retries = c.settings['maxRetries'];
      const unsure = !!want && ((want.maxRetries !== null && retries === undefined) || c.deadLetter === 'unknown');
      const drift = want ? [...(want.maxRetries !== null && retries !== undefined && retries !== want.maxRetries ? ['maxRetries'] : []), ...(c.deadLetter !== 'unknown' && c.deadLetter !== want.deadLetter ? ['deadLetter'] : [])] : [];
      const [script, dead] = [c.script === null ? { state: 'none' } : c.script === 'unknown' ? { state: 'unknown' } : place(refTo(s, 'worker', c.script)), letters(c.deadLetter)] as const;
      return {
        id: c.id, node: { kind: 'queue-consumer' as const, providerId: c.id, facts: {}, within: targetOf(s) },
        extra: {
          consumerType: c.type, state: want ? (drift.length ? 'drifted' : unsure ? 'unknown' : 'matched') : c.script === 'unknown' ? 'unknown' : 'undeclared', drift, ...c.settings, workerState: script.state, deadLetterState: dead.state,
          ...('ref' in script ? { workerRef: script.ref } : {}), ...('ref' in dead ? { deadLetterRef: dead.ref } : {}),
        } as JsonObject,
      };
    });
    const all = got.coverage.state === 'complete';
    const states = items.map((i) => i.extra);
    const listed = listChildren(session, s, [childrenOf(s, 'queue-consumer', { ...got, items })]);
    return {
      ...listed, warnings: [...listed.warnings, ...codesOf(names.coverage), ...(own && own.producers === null ? ['producers-not-readable'] : []), ...((own?.producers?.length ?? 0) > MAX_PRODUCERS ? ['truncated'] : []), ...(got.items.some((c) => c.script === 'unknown') ? ['consumer-not-readable'] : [])],
      beside: {
        producers: (own?.producers ?? []).slice(0, MAX_PRODUCERS).map((p) => { const { state, ref } = place(refTo(s, p.type === 'worker' ? 'worker' : 'r2', p.name)) as { state: string; ref?: string }; return { producerType: p.type, state, ...(ref === undefined ? {} : { ref }) }; }),
        producersKnown: !!own?.producers && own.producers.length <= MAX_PRODUCERS,
        findings: findings(
          all && !items.length && 'no-consumer', own?.producers?.length === 0 && 'no-producer', all && wanted.length > 0 && !got.items.some((c) => c.script === 'unknown' || mine(c.script)) && 'declared-consumer-absent',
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
      const want = declared.get(c.className);
      const drift = typeof want === 'boolean' && c.sqlite !== null && want !== c.sqlite ? ['sqlite'] : [];
      const ref = refTo(s, 'durable-object', c.id);
      return { className: c.className, state: !declared.has(c.className) ? 'undeclared' : drift.length ? 'drifted' : typeof want === 'boolean' && c.sqlite === null ? 'unknown' : 'matched', drift, ...(c.sqlite === null ? {} : { sqlite: c.sqlite }), assigned: ref !== null, ...(ref === null ? {} : { ref }) };
    };
    const missing = [...declared.keys()].filter((c) => !seen.some((x) => x.className === c)).map((className) => ({ className, state: coverage.state === 'complete' ? 'absent' : 'unknown', drift: [], assigned: false }));
    return { items: [...seen.map(view), ...missing].sort((a, b) => byText(a['className'] as string, b['className'] as string)), observedAt: timesOf(coverage), warnings: codesOf(coverage) };
  }

  /** The database keeps its migrations somewhere else than the one constant statement looks. */
  const ownTable = (s: Subject): boolean => !!worker?.customMigrations.includes(linkOf(s.on));

  async function compareSchema(s: Subject): Promise<Listed> {
    const { items: seen, coverage } = await readSchema(s);
    if (failureOf(coverage)) return failed(coverage);
    const whole = coverage.state === 'complete' && !isFull(seen);
    const found = new Map(seen.map((o) => [objectId(o), o]));
    // All are compared. One with an unusual name counts, and is not listed.
    const all = (schema ?? []).map((o) => {
      const now = found.get(objectId(o));
      return { name: o.name, objectType: o.type, state: now ? (now.digest === o.digest && now.table === o.table ? 'matched' : 'drifted') : whole ? 'absent' : 'unknown' };
    });
    const items = all.filter((o) => SQL_NAME.test(o.name));
    const known = new Set(schema?.map(objectId));
    const undeclared = seen.filter((o) => !known.has(objectId(o))).length;
    // A migration table of another name is one of the objects that nobody declared.
    const own = ownTable(s);
    const differs = undeclared > (own ? 1 : 0) || all.some((i) => i.state === 'drifted' || i.state === 'absent');
    return {
      items: items.sort((a, b) => byText(`${a.objectType} ${a.name}`, `${b.objectType} ${b.name}`)), observedAt: timesOf(coverage), warnings: [...codesOf(coverage), ...(isFull(seen) ? ['truncated'] : []), ...(items.length < all.length ? ['name-not-shown'] : []), ...(own ? ['custom-migrations-table'] : [])],
      // How many there are, and not what they are called: a name nobody declared can say anything.
      beside: { undeclared, comparison: schema === null ? 'no-reference' : differs ? 'differs' : whole && !own ? 'match' : 'incomplete' },
    };
  }

  async function migrations(s: Subject): Promise<Listed> {
    if (ownTable(s)) return refusedHere('custom-migrations-table');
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
  async function under(s: Subject, load: (read: Read, on: Subject['on'], prefix: string, maxPages: number) => Promise<{ readonly items: readonly Header[]; readonly coverage: Coverage }>): Promise<Listed> {
    const granted = (s.on.prefixes ?? []).map((prefix, i) => ({ prefix, number: i + 1 }));
    const approved = granted.filter(({ prefix }) => /^[\x21-\x7e]{1,512}$/.test(prefix));
    const unusable = approved.length < granted.length ? ['prefix-not-usable'] : [];
    if (!approved.length) return { items: [], observedAt: [], warnings: ['no-approved-prefix', ...unusable], failure: { status: 'denied', code: 'DENIED' } };
    const all: Coverage[] = [];
    const items = new Map<string, JsonObject>();
    let left = MAX_PAGES;
    let cut = false;
    for (const { prefix, number } of approved) {
      if (left <= 0 || number > MAX_PREFIXES) { cut = true; break; }
      const got = await load(s.read, s.on, prefix, left);
      left -= got.coverage.calls;
      all.push(got.coverage);
      for (const { key, facts } of got.items) if (!items.has(key)) items.set(key, { ref: session.refOf(JSON.stringify(['held', s.key, key])), prefix: number, ...facts });
    }
    if (all.every((c) => failureOf(c))) return failed(...all);
    return { items: [...items.values()], observedAt: timesOf(...all), warnings: [...codesOf(...all), ...unusable, ...(cut ? ['truncated'] : [])] };
  }

  const inspect: Handler = async (call, scope, read) => {
    const on = (...kinds: ResourceKind[]): Subject => subjectOf(session, scope, read, call.input.target, kinds);
    const page = (s: Subject, load: (s: Subject) => Promise<Listed>): Promise<Answer> => session.page(call, scope, () => load(s));
    switch (call.spec.variant) {
      case 'metadata': return metadata(on(...STORES));
      case 'publicAccess': return publicAccess(on('r2'));
      case 'consumers': return page(on('queue'), consumers);
      case 'namespace': return page(on('worker'), namespace);
      case 'schema': return page(on('d1'), compareSchema);
      case 'migrations': return page(on('d1'), migrations);
      // The provider wants the jurisdiction in a header, which no operation here can send.
      case 'objectHeaders': return page(on('r2'), async (s) => (s.on.providerId.includes('/') ? refusedHere('jurisdiction-not-supported') : under(s, readObjects)));
      case 'keyMetadata': return page(on('kv'), (s) => under(s, readKeys));
      default: throw unavailable();
    }
  };
  return { call: (tool, input, signal) => session.call(tool, input, { 'state.inspect': inspect }, signal) };
}
