// A plan as text for the person who approves it. Only fields that passed the
// closed schemas are shown, so there is nothing to redact here.
import type { ChangePlan, Cost } from './plan.ts';

const cost = (c: Cost): string => (c.status === 'known' ? `${(c.monthlyMinor / 100).toFixed(2)} ${c.currency} a month (prices ${c.basis.slice(0, 12)})` : 'UNKNOWN: no price is recorded');
const SIGN = { add: '+', remove: '-', replace: '~' } as const;

export function renderPlan(p: ChangePlan): string {
  const people = p.approval.humans === 0 ? 'none' : `${p.approval.humans} ${p.approval.humans === 1 ? 'person' : 'people'} other than the actor, once, for this exact plan`;
  return [
    `${p.status === 'no-op' ? 'No change' : `${p.action} ${p.target.kind}`}: ${p.target.alias} (${p.target.environment}${p.target.isolated ? '' : ', shared'})`,
    `  plan      ${p.ref}`,
    `  project   ${p.projectRef}, account ${p.scopeRef}`,
    `  class     ${p.risk} (${p.riskReasons.join(', ') || 'no reason recorded'})`,
    `  approval  ${people}`,
    `  owner     ${p.owner.manager}, state version ${p.owner.stateVersion}`,
    `  sent by   ${p.dispatch === 'executor' ? `executor, ${p.operation?.id ?? ''}, needs "${p.operation?.permission ?? ''}"` : p.dispatch === 'none' ? 'nobody' : `a person, through ${p.owner.manager}`}`,
    `  effects   ${p.expectedEffects.join(', ') || 'only the resource itself'}`,
    `  cost      ${cost(p.estimatedCost)}`,
    `  valid     ${p.createdAt} to ${p.expiry}`,
    `  recovery  ${p.recovery.strategy}, aims at ${p.rollbackRef}, needs its own approval`,
    `  proof     ${p.verification.method === 'readback' ? `a read that shows "after", within ${p.verification.settleMs / 1000} s of settling` : 'only that the provider accepted it; the state is never shown'}`,
    `  before    ${p.beforeDigest}`,
    `  after     ${p.afterDigest}`,
    ...(p.dependencies.length ? ['  needs     ' + p.dependencies.map((d) => `${d.kind} ${d.ref}${d.state === 'planned' ? ' (planned)' : ''}`).join(', ')] : []),
    ...(p.setRef ? [`  part of   ${p.setRef}; the class covers the whole set`] : []),
    'changes:',
    ...(p.diff.length ? p.diff.map((c) => `  ${SIGN[c.change]} ${c.path || '/'}  ${c.change === 'add' ? c.after : c.change === 'remove' ? c.before : `${c.before} -> ${c.after}`}`) : ['  none']),
    '',
  ].join('\n');
}

export const PACKET_SCHEMA_ID = 'sceno.cloudflare.review-packet/v1';
/** What a person gets when the planner may not act: the change, and who has to make it. */
export interface ReviewPacket {
  readonly schema: typeof PACKET_SCHEMA_ID;
  readonly planRef: string;
  readonly planDigest: string;
  readonly manager: ChangePlan['owner']['manager'];
  readonly stateRef: string;
  readonly instruction: 'EDIT_WRANGLER_SOURCE' | 'EDIT_IAC_SOURCE' | 'APPLY_BY_HAND';
  /** Nothing in this repository applies a packet. */
  readonly applied: false;
  readonly text: string;
}
export function reviewPacket(p: ChangePlan): ReviewPacket {
  return {
    schema: PACKET_SCHEMA_ID, planRef: p.ref, planDigest: p.digest, manager: p.owner.manager, stateRef: p.owner.stateRef, applied: false, text: renderPlan(p),
    instruction: p.owner.manager === 'wrangler' ? 'EDIT_WRANGLER_SOURCE' : p.owner.manager === 'api' ? 'APPLY_BY_HAND' : 'EDIT_IAC_SOURCE',
  };
}
