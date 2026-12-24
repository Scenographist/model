/** What no request of a connector may have, whatever it is for. Used by the checks of changes, releases and recoveries. */
import { loadRequests } from '../../../../src/cloudflare/verification/conformance/index.ts';
import { leaks, matchRoute, type Simulator } from '../../../../src/cloudflare/verification/simulator/index.ts';

const { calls } = loadRequests('contracts/cloudflare/verification/conformance/requests.json');
export function requestProblems(sim: Simulator, q: { readonly method: string; readonly path: string; readonly query?: object; readonly body?: unknown }): string[] {
  const name = `${q.method} ${(matchRoute(q.method as 'GET', q.path)?.route.template ?? q.path).replace(/\{[^}]+\}/g, '{}')}`;
  return [...leaks(sim, [q.path, q.query, q.body]).map((l) => `a request carries ${l}`), ...Object.keys(q.query ?? {}).filter((k) => !(calls[name]?.query ?? []).includes(k)).map((k) => `${name} also sends query ${k}`)];
}
