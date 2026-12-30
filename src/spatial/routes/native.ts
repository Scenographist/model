/**
 * The question and the answer of `plan.facts` in `sceno-native` (#224): rooms, doors, solids and drawn routes of one
 * revision, and whether a body fits along each route. The answer is read-only. `assess` and the exact polygons of
 * `src/spatial/geometry` are the reference, and nothing in this repository depends on the program.
 */
import { sha256 } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import type { P2 } from '../geometry/exact.ts';
import type { Answer, Footprint, RouteScene, UnknownCode, Witness } from './contract.ts';

const CONTRACT = 'sceno.native.plan-facts/v1';
/** A solid with `measured: false` is only drawn. The plan can be in m, cm, mm, in or ft; the answer is in metres. */
export type NativePlan = Omit<RouteScene, 'units' | 'solids'> & { readonly units: 'm' | 'cm' | 'mm' | 'in' | 'ft' | null; readonly solids: readonly (RouteScene['solids'][number] & { readonly measured?: boolean })[] };
export interface NativeClearance {
  readonly answer: Exclude<Answer, 'partial'>;
  readonly witnesses: readonly Omit<Witness, 'detail'>[];
  readonly unknowns: readonly { readonly code: UnknownCode | 'UNMEASURED_SIZE'; readonly subject: string | null }[];
}
interface Extent { readonly id: string; readonly min: P2; readonly max: P2 }
/** `question` is the SHA-256 of the bytes of the question, and so of the plan that was sent. */
export type NativePlanFacts = { readonly contract: typeof CONTRACT; readonly question: string; readonly notice: string } & (
  | { readonly status: 'stale' | 'cannot-measure' }
  | {
    readonly status: 'facts';
    readonly scene: string;
    readonly revision: number;
    readonly units: 'm';
    readonly rooms: readonly (Extent & { readonly areaM2: number; readonly portals: readonly string[] })[];
    /** `widthM` is null if nobody measured the door. */
    readonly portals: readonly { readonly id: string; readonly centre: P2; readonly widthM: number | null }[];
    /** `rooms`: whose inside it shares. `inside`: it lies wholly in that one room. */
    readonly solids: readonly (Extent & { readonly rooms: readonly string[]; readonly inside: boolean })[];
    /** `rooms`, by point. `joined`: doors join the two ends, whatever fits through them. null if an end is in no room. */
    readonly routes: readonly { readonly id: string; readonly lengthM: number; readonly rooms: readonly (readonly string[])[]; readonly joined: boolean | null; readonly clearance: NativeClearance | null }[];
  });

/** The exact text to send. `revision` is the one that the asker is looking at. Without a body no clearance is asked for. */
export const planQuestion = (scene: NativePlan, revision: number, body: Footprint | null = null): string => JSON.stringify({ scene, revision, body }, (key, v: unknown) => {
  // JSON writes NaN as null, which means "not known" here.
  if (typeof v === 'number' && !Number.isFinite(v)) throw new Refusal('native-question', `${key} is ${v}`);
  return v;
});
/** Reads the answer to this very question, and refuses any other. */
export function readPlanFacts(sections: ReadonlyMap<number, { readonly bytes: Buffer }>, question: string): NativePlanFacts {
  let said: NativePlanFacts | null;
  try { said = JSON.parse(sections.get(1)?.bytes.toString('utf8') ?? 'null') as NativePlanFacts | null; }
  catch { throw new Refusal('native-answer', 'these are no facts of a plan'); }
  if (said?.contract !== CONTRACT || !['facts', 'stale', 'cannot-measure'].includes(said.status)) throw new Refusal('native-answer', 'these are no facts of a plan');
  if (said.question !== sha256(question)) throw new Refusal('native-answer', 'the answer is about another question');
  if (said.status === 'facts' && (said.units !== 'm' || ![said.rooms, said.portals, said.solids, said.routes].every(Array.isArray))) {
    throw new Refusal('native-answer', 'these are no facts of a plan');
  }
  return said;
}
