// Reads about optional services. Only assigned resources are looked at, and only
// the fields named here are kept. Descriptions, images, commands, variables,
// keys, headers and addresses are left where they are.
import { isPlainObject } from '../../../core/json-schema.ts';
import type { ResourceKind } from '../../architecture/catalog/index.ts';
import { asArray, asOne, type AssignedScope, boolAt, countAt, type Coverage, type Fact, type Facts, heldIn, HEX32, nameAt, type ObservedEdge, type ObservedNode, type Read, SKIP, stringAt, timeAt } from '../graph/index.ts';
import { type Capability, CONTAINER, GATEWAYS, INDEXES, KIND_OF, MODELS, WORKFLOW_VERSIONS, WORKFLOWS } from './operations.ts';

const NAME = /^[\x21-\x7e]{1,255}$/;
const at = (v: unknown, key: string): unknown => (isPlainObject(v) && Object.hasOwn(v, key) ? v[key] : undefined);
const code = (v: unknown, key: string): string | undefined => stringAt(v, key, /^[A-Za-z][A-Za-z0-9 _-]{0,39}$/)?.toLowerCase().replaceAll(/[ _]+/g, '-');
const given = (o: Readonly<Record<string, Fact | undefined>>): Facts => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Facts;

export interface Seen { readonly account: string; readonly coverage: Coverage; readonly nodes: readonly ObservedNode[]; readonly edges: readonly ObservedEdge[]; /** Reads about one resource say nothing about others. */ readonly subject?: string; readonly also?: readonly Coverage[] }
export interface Context {
  readonly scope: AssignedScope;
  readonly read: Read;
  /** What one request may still do, over all accounts: resources to look at one by one, and pages of their versions. */
  readonly left: { resources: number; pages: number };
  /** Set when something was left out for that reason. */
  cut: boolean;
}
/** #62 allows ten pages for a job. */
export const contextOf = (scope: AssignedScope, read: Read): Context => ({ scope, read, left: { resources: 20, pages: 10 }, cut: false });

/** Reads the assigned resources of one kind in one account. */
type Reader = (c: Context, account: string) => Promise<readonly Seen[]>;
const node = (kind: ResourceKind, providerId: string, facts: Facts): ObservedNode => ({ kind, providerId, facts });

const vectorize: Reader = async ({ scope, read }, account) => {
  const held = heldIn(scope, account, 'vectorize');
  const { items: nodes, coverage } = await read({
    operation: INDEXES, place: { account }, items: asArray, identity: (n: ObservedNode) => n.providerId,
    project: (i): ObservedNode | null | typeof SKIP => {
      const name = stringAt(i, 'name', NAME);
      return name !== undefined && held.has(name) ? node('vectorize', name, given({ createdAt: timeAt(i, 'created_on'), dimensions: countAt(at(i, 'config'), 'dimensions'), metric: code(at(i, 'config'), 'metric') })) : nameAt(i, 'name') === undefined ? null : SKIP;
    },
  });
  return [{ account, coverage, nodes, edges: [] }];
};

/** On only when the provider says so. A shape that is not known is not an answer. */
const enabled = (i: unknown, key: string): boolean | undefined => (at(i, key) === null ? false : boolAt(at(i, key), 'enabled'));
const aiGateway: Reader = async ({ scope, read }, account) => {
  const held = heldIn(scope, account, 'ai-gateway');
  const { items: nodes, coverage } = await read({
    operation: GATEWAYS, place: { account }, items: asArray, identity: (n: ObservedNode) => n.providerId,
    project: (i): ObservedNode | null | typeof SKIP => {
      const id = stringAt(i, 'id', NAME);
      return id !== undefined && held.has(id) ? node('ai-gateway', id, given({
        createdAt: timeAt(i, 'created_at'), authentication: boolAt(i, 'authentication'), collectLogs: boolAt(i, 'collect_logs'), cacheSeconds: countAt(i, 'cache_ttl'), rateLimit: countAt(i, 'rate_limiting_limit'),
        rateWindowSeconds: countAt(i, 'rate_limiting_interval'), rateTechnique: code(i, 'rate_limiting_technique'), dlp: enabled(i, 'dlp'), spendLimits: enabled(i, 'spend_limits'), zeroRetention: boolAt(i, 'zdr'), logpush: boolAt(i, 'logpush'),
      })) : nameAt(i, 'id') === undefined ? null : SKIP;
    },
  });
  return [{ account, coverage, nodes, edges: [] }];
};

const UUID = /^[0-9a-f-]{36}$/;
const workflows: Reader = async (c, account) => {
  const { scope, read, left } = c;
  const [held, workers] = [heldIn(scope, account, 'workflow'), heldIn(scope, account, 'worker')];
  interface Flow { readonly id: string; /** Its id at the provider, which its versions repeat. */ readonly own: string | null; readonly script: string | null; readonly facts: Facts }
  const { items, coverage } = await read({
    operation: WORKFLOWS, place: { account }, items: asArray, identity: (f: Flow) => f.id,
    project: (i): Flow | null | typeof SKIP => {
      const id = stringAt(i, 'name', NAME);
      return id !== undefined && held.has(id) ? { id, own: stringAt(i, 'id', UUID) ?? null, script: stringAt(i, 'script_name', NAME) ?? null, facts: given({ createdAt: timeAt(i, 'created_on'), className: stringAt(i, 'class_name', /^[A-Za-z_$][A-Za-z0-9_$]{0,62}$/) }) } : nameAt(i, 'name') === undefined ? null : SKIP;
    },
  });
  const also: Coverage[] = [];
  const nodes: ObservedNode[] = [];
  const edges: ObservedEdge[] = [];
  for (const { id, own, script, facts } of items) {
    let more: Facts = {};
    if (left.pages <= 0) c.cut = true;
    else {
      const versions = await read({
        operation: WORKFLOW_VERSIONS, maxPages: left.pages, place: { account, path: { workflow_name: id } }, items: asArray, identity: (v: { id: string }) => v.id,
        project: (i): { id: string; at: string | null } | null => {
          const v = stringAt(i, 'id', UUID);
          // A version of another workflow, or of one that cannot be compared, does not show that the answer is about this one.
          if (at(i, 'workflow_id') !== undefined && at(i, 'workflow_id') !== own) return null;
          return v === undefined ? null : { id: v, at: timeAt(i, 'created_on') ?? null };
        },
      });
      left.pages -= versions.coverage.calls;
      also.push(versions.coverage);
      // A count of a part would look like the whole.
      if (versions.coverage.state === 'complete') more = given({ versions: versions.items.length, latestVersionAt: versions.items.flatMap((v) => (v.at === null ? [] : [v.at])).sort().at(-1) });
    }
    const workerState = script === null ? 'unknown' : workers.has(script) ? 'assigned' : 'not-assigned';
    nodes.push(node('workflow', id, { ...facts, ...more, workerState }));
    if (workerState === 'assigned') edges.push({ kind: 'dependsOn', from: { kind: 'workflow', providerId: id }, to: { kind: 'worker', providerId: script! } });
  }
  return [{ account, coverage, nodes, edges, also }];
};

/** One application at a time: its listing has no known permission. */
const containers: Reader = async (c, account) => {
  const { scope, read, left } = c;
  const out: Seen[] = [];
  const objects = heldIn(scope, account, 'durable-object');
  for (const subject of heldIn(scope, account, 'container')) {
    if (left.resources-- <= 0) { c.cut = true; break; }
    const { items: [found], coverage } = await read({
      operation: CONTAINER, place: { account, path: { application_id: subject } }, items: asOne, single: true, identity: () => 'application',
      project: (i): { object: string | null; readable: boolean; facts: Facts } | null => {
        if (stringAt(i, 'id', NAME) !== subject) return null;
        const health = at(i, 'health'), object = stringAt(at(i, 'durable_objects'), 'namespace_id', HEX32) ?? null;
        return {
          // Without the field, the application is not one of a Durable Object. With another form, nobody knows.
          object, readable: object !== null || at(i, 'durable_objects') === undefined,
          facts: given({
            createdAt: timeAt(i, 'created_at'), health: code(health, 'summary'), instances: countAt(i, 'instances'), maxInstances: countAt(i, 'max_instances'), activeInstances: countAt(at(health, 'instances'), 'active'),
            scheduling: code(i, 'scheduling_policy'), revisionNumber: countAt(i, 'version'), logs: boolAt(at(at(i, 'observability'), 'logs'), 'enabled'),
          }),
        };
      },
    });
    const objectState = !found?.readable ? 'unknown' : found.object === null ? 'none' : objects.has(found.object) ? 'assigned' : 'not-assigned';
    const from = { kind: 'container', providerId: subject } as const;
    out.push({
      account, subject, coverage, nodes: found ? [{ ...from, facts: { ...found.facts, objectState } }] : [],
      edges: objectState === 'assigned' ? [{ kind: 'dependsOn', from, to: { kind: 'durable-object', providerId: found!.object! } }] : [],
    });
  }
  return out;
};

export const READ_HELD: Readonly<Record<Exclude<Capability, 'workersAI'>, Reader>> = Object.freeze({ vectorize, aiGateway, workflows, containers });
export const heldCount = (scope: AssignedScope, capability: Capability): number => scope.resources.filter((r) => r.kind === KIND_OF[capability]).length;

export interface Model { readonly name: string; readonly task?: string }
export const readModels = ({ read }: Context, account: string) => read({
  operation: MODELS, place: { account }, items: asArray, identity: (m: Model) => m.name,
  project: (i): Model | null => {
    const [name, task] = [stringAt(i, 'name', /^@[a-z]+\/[A-Za-z0-9._/-]{1,100}$/), code(at(i, 'task'), 'name')];
    return name === undefined ? null : { name, ...(task === undefined ? {} : { task }) };
  },
});
