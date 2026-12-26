// Builds a dossier whose rulings come from the rights graph, and keeps it where a withdrawal reaches it (#32, #33).
import { Refusal } from '../../core/refusal.ts';
import type { SceneContract } from '../../scene/contract/index.ts';
import type { ExperienceGraph } from '../../scene/graph/index.ts';
import type { ReadAuthority } from '../../scene/query/types.ts';
import { Downstream, ruling, type Rests } from '../rights/downstream.ts';
import type { RightsGraph } from '../rights/graph.ts';
import { buildHandoff } from './build.ts';
import type { AssetFacts, Dossier, HandoffInput } from './contract.ts';

/** The digest of every file that a dossier speaks of. */
export const filesOf = (d: Dossier): string[] => d.assets.flatMap((a) => (a.sha256 === null ? [] : [a.sha256]));

export interface Cleared { readonly sha256: string; /** The accepted package that holds the file, and what it is exported for. */ readonly rests: Rests }
export interface RecordInput extends Omit<HandoffInput, 'assets'> { readonly id: string; readonly files: Readonly<Record<string, Cleared>> }

/**
 * Nobody hands in a ruling here: each one is asked for now, for the reader of the dossier. A scene with a file that is
 * not cleared gives no recorded handoff. `buildHandoff` still shows what is missing.
 */
export function recordHandoff(contract: SceneContract, graph: ExperienceGraph, scene: unknown, authority: ReadAuthority, rights: RightsGraph, kept: Downstream<Dossier>, input: RecordInput): Dossier {
  const { id, files, ...rest } = input, project = graph.projectId;
  const assets = Object.fromEntries(Object.entries(files).map(([file, { sha256, rests: r }]): [string, AssetFacts] => {
    const d = rights.decide({ principal: input.principal, project, asset: r.asset, use: r.use, ...(r.take === null ? {} : { take: r.take }) });
    return [file, { sha256, rights: ruling(r.use, d) }];
  }));
  const dossier = buildHandoff(contract, graph, scene, authority, { ...rest, assets });
  if (!dossier.assets.length) throw new Refusal('nothing-to-record', 'this handoff names no file, so no right can reach it');
  const open = dossier.assets.filter((a) => a.rights !== 'allowed');
  if (open.length) throw new Refusal('files-not-cleared', `${open.length} of ${dossier.assets.length} files are not cleared for this handoff`);
  kept.add({ id, kind: 'handoff', project, rests: dossier.assets.map((a) => files[a.file]!.rests), from: [], value: dossier }, input.principal);
  return dossier;
}
