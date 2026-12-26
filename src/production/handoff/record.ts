// Builds a dossier whose rulings come from the rights graph, and keeps it where a withdrawal reaches it (#32, #33).
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import type { SceneContract } from '../../scene/contract/index.ts';
import type { ExperienceGraph } from '../../scene/graph/index.ts';
import type { ReadAuthority } from '../../scene/query/types.ts';
import { openView } from '../../scene/query/view.ts';
import { ruling, type About, type Downstream, type Rests } from '../rights/downstream.ts';
import type { RightsGraph } from '../rights/graph.ts';
import { buildHandoff } from './build.ts';
import type { AssetFacts, Dossier, HandoffInput } from './contract.ts';

/** A take, with the document that its graph was made from. */
export interface Stage { readonly graph: ExperienceGraph; readonly scene: unknown }
/** A dossier leaves out what its reader may not see, so it belongs to that reader alone. */
export interface Kept { readonly principal: string; readonly dossier: Dossier; /** Whether it quotes a report of a receiver. Such text can speak of anything in the scene. */ readonly quotes: boolean }

/**
 * All that comes from this take. What a receiver reported is not in the take, and neither is the one question that follows from it.
 * The digest of the graph also covers records of other takes, so a new comment elsewhere would close every dossier.
 */
const fromScene = ({ interoperability: _i, humanChecks, digest: _d, source: { graphDigest: _g, ...source }, ...rest }: Dossier): string =>
  digestJson({ ...rest, source, humanChecks: humanChecks.filter((h) => h.role !== 'receiving application user') });

/**
 * What `Downstream` has to know about a kept dossier. It may be read by the person it was made for, for as long as the
 * same take would still give that person the same dossier. `stageOf` finds the take again, or gives null.
 */
export const aboutHandoffs = (contract: SceneContract, authority: ReadAuthority, stageOf: (source: Dossier['source']) => Stage | null): About<Kept> => ({
  files: ({ dossier }) => dossier.assets.map((a) => (a.rights === 'allowed' && a.sha256 !== null ? a.sha256 : 'not-cleared')),
  visible: ({ principal, dossier, quotes }, reader) => {
    const stage = reader === principal ? stageOf(dossier.source) : null;
    if (!stage) return false;
    const assets = Object.fromEntries(dossier.assets.map((a): [string, AssetFacts] => [a.file, { sha256: a.sha256, rights: { allowed: a.rights === 'allowed', reasons: a.reasons } }]));
    try {
      // The builder shows a report only to somebody who may see everything.
      if (quotes && openView(stage.graph, principal, authority).partial) return false;
      return fromScene(buildHandoff(contract, stage.graph, stage.scene, authority, { purpose: dossier.purpose, principal, formats: dossier.interoperability.map((i) => i.format), assets })) === fromScene(dossier);
    } catch (e) { if (e instanceof Refusal) return false; throw e; }
  },
});

export interface Cleared { readonly sha256: string; /** The accepted package that holds the file, and what it is exported for. */ readonly rests: Rests }
export interface RecordInput extends Omit<HandoffInput, 'assets'> { readonly id: string; readonly files: Readonly<Record<string, Cleared>> }

/**
 * Nobody hands in a ruling here: each one is asked for now, for the reader of the dossier. If any file of the scene is
 * not cleared, or the reader may not name it, no handoff is recorded. `buildHandoff` still shows what that reader may
 * see of it. That a path stands for these bytes is the caller's word: the rights graph knows bytes, not paths.
 */
export function recordHandoff(contract: SceneContract, authority: ReadAuthority, stage: Stage, rights: RightsGraph, kept: Downstream<Kept>, input: RecordInput): Dossier {
  const { id, files, ...rest } = input, { graph, scene } = stage, project = graph.projectId;
  const assets = Object.fromEntries(Object.entries(files).map(([file, { sha256, rests: r }]): [string, AssetFacts] => {
    const d = rights.decide({ principal: input.principal, project, asset: r.asset, use: r.use, ...(r.take === null ? {} : { take: r.take }) }), rule = ruling(r.use, d);
    // Each file must be in its own package, not in just any package of this handoff.
    return [file, { sha256, rights: rule.allowed && !rights.holds(r.asset, sha256) ? { allowed: false, reasons: ['file-not-listed'] } : rule }];
  }));
  const dossier = buildHandoff(contract, graph, scene, authority, { ...rest, assets });
  if (graph.takeId === null) throw new Refusal('needs-a-take', 'an approval is for one take, and a live scene can still change');
  // Never handed out: only to learn whether this reader's dossier leaves a file out.
  const whole = buildHandoff(contract, graph, scene, { mayRead: () => true }, { purpose: rest.purpose, principal: rest.principal, formats: rest.formats });
  // One answer for all of it. A take without files has nothing that a right could reach.
  if (!whole.assets.length || dossier.assets.length !== whole.assets.length || dossier.assets.some((a) => a.rights !== 'allowed' || files[a.file]!.rests.take !== graph.takeId)) throw new Refusal('files-not-cleared', 'a handoff needs files, and every file of the take has to be cleared for this handoff and this reader');
  const rests = [...new Map(dossier.assets.map((a) => files[a.file]!.rests).map((r) => [digestJson(r), r])).values()];
  kept.add({ id, kind: 'handoff', project, rests, from: [], value: { principal: input.principal, dossier, quotes: Boolean(input.reports?.length) && !openView(graph, input.principal, authority).partial } }, input.principal);
  return dossier;
}
