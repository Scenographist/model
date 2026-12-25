import { inputDigestOf, type SourceRecords } from "../../../src/scene/graph/index.ts";
import { openSceneQuery, type PlanEvidence, type ReadAuthority, type Result, type Workspace } from "../../../src/scene/query/index.ts";
import type { Proposer } from "../../../src/scene/proposals/index.ts";
import { contract } from "../support.ts";
import { project } from "../graph/support.ts";

export const everything: ReadAuthority = { mayRead: () => true };
/** Hides the listed `kind:key` pairs, and whole takes as `take:id`. */
export const without = (...hidden: string[]): ReadAuthority => ({ mayRead: ({ kind, key }) => !hidden.includes(`${kind}:${key}`) });

export async function workspaceOf(records: SourceRecords, plan?: PlanEvidence): Promise<Workspace> {
  const c = await contract(), live = await project(records), revisions: Workspace["revisions"][number][] = [{ graph: live, snapshot: records.live, ...(plan ? { plan } : {}) }];
  for (const t of records.takes ?? []) revisions.push({ graph: await project(records, t.id), snapshot: t.snapshot });
  return { revisions, current: () => ({ revision: live.revision, sceneDigest: live.sceneDigest, inputDigest: inputDigestOf(records), productCommit: c.productCommit, registrationDigest: c.registrationDigest }) };
}
export async function assistant(records: SourceRecords, authority: ReadAuthority = everything, plan?: PlanEvidence, proposer?: Proposer) {
  const workspace = await workspaceOf(records, plan), engine = await openSceneQuery(await contract(), workspace, authority, proposer), { projectId, sceneId } = records;
  const base = (of: string, number: number | null) => ({ principal: "reader-1", projectId, sceneId, revision: { of, number } });
  return {
    engine, workspace,
    say: (text: string, locale = "en", of = "live"): Result => engine.answer({ ...base(of, null), ask: { text, locale } }),
    query: (query: unknown, of = "live", number: number | null = null): Result => engine.answer({ ...base(of, number), ask: { query } }),
  };
}
/** One word for a result: the first value, the thing asked about, or the refusal. */
export const gist = (r: Result): unknown => (r.status === "answered" ? r.claims.map((c) => c.value) : r.status === "needs-answers" ? `? ${r.questions.map((q) => q.about).join(" ")}` : `! ${r.reason}`);
