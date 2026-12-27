import { Refusal } from '../../../core/refusal.ts';
import { MODES, WANTS, type Decision, type History, type Kind, type Policy, type Reason, type Signal, type Suggestion } from './contract.ts';

const HOUR = 3_600_000, PERSON = /^person:[A-Za-z0-9._-]+$/, REF = /^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/;
const whole = (n: unknown, min: number) => Number.isSafeInteger(n) && (n as number) >= min;
export function checkPolicy(p: Policy): void {
  const bad = !REF.test(p.ref) || !REF.test(p.tenant) || !REF.test(p.environment) || !MODES.includes(p.mode) || !PERSON.test(p.owner) || (p.optIn !== null && (p.optIn.person !== p.owner || !whole(p.optIn.at, 0))) || !Array.isArray(p.approvers) || p.approvers.length > 20 || !p.approvers.every((a) => typeof a === 'string' && PERSON.test(a)) || new Set(p.approvers.map((a) => a.toLowerCase())).size !== p.approvers.length || (p.mode === 'supervised' && !p.approvers.length) || !whole(p.startsAt, 0) || !(whole(p.expiresAt, 0) && p.expiresAt > p.startsAt && p.expiresAt - p.startsAt <= 90 * 24 * HOUR) || !whole(p.staleAfterMs, 60_000) || !whole(p.cooldownMs, 60_000) || !whole(p.maxAttempts, 1) || p.maxAttempts > 5 || !whole(p.callsPerRefresh, 1) || !whole(p.dailyCalls, 0);
  if (bad) throw new Refusal('INVALID_POLICY', 'a policy needs an owner, who is also the one who opts in, approvers who are different people, an end within 90 days, and whole positive limits');
}

/** shadow.decide: class L. The rules are in docs/cloudflare/governance/shadow.md, in this order. */
export function decide(s: Signal, p: Policy, h: History, now: number): Decision {
  if (s.tenant !== p.tenant || s.environment !== p.environment) throw new Refusal('NOT_FOUND', 'there is no policy for this signal');
  const wants = Object.hasOwn(WANTS, s.kind) ? WANTS[s.kind as Kind] : 'unknown-action', answer = (suggestion: Suggestion, reason: Reason): Decision => ({
    suggestion, reason, expectedEffect: suggestion === 'refresh' ? { provider: 'read-only', calls: p.callsPerRefresh, local: 'one-snapshot' } : { provider: 'none', calls: 0, local: 'none' },
    escalation: suggestion === 'escalate' ? { to: p.owner, wants } : null, expiry: Math.min(now + HOUR / 4, Math.max(now, p.expiresAt)),
  });
  if (p.mode === 'disabled') return answer('nothing', 'disabled');
  if (wants !== 'refresh-inventory-snapshot') return answer('escalate', 'high-impact');
  if (!whole(s.at, 0) || s.at > now) return answer('escalate', 'clock');
  if (now - s.at > HOUR) return answer('nothing', 'old-signal');
  if (h.policyWithdrawn || now >= p.expiresAt || now < p.startsAt || !p.optIn || p.optIn.at > now) return answer('escalate', 'no-policy');
  if (s.ageMs === null || !Number.isFinite(s.ageMs) || s.ageMs < 0) return answer('escalate', 'unknown-age');
  if (s.ageMs < p.staleAfterMs) return answer('nothing', 'fresh');
  if (h.inProgress) return answer('nothing', 'in-progress');
  if (h.failedInARow >= p.maxAttempts) return answer('escalate', 'attempts');
  if (h.lastAttemptAt !== null && h.lastAttemptAt > now) return answer('escalate', 'clock');
  if (h.lastAttemptAt !== null && now - h.lastAttemptAt < p.cooldownMs) return answer('nothing', 'cooldown');
  if (h.callsToday + p.callsPerRefresh > p.dailyCalls) return answer('escalate', 'budget');
  return answer('refresh', 'stale');
}
