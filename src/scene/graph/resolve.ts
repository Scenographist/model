import { digestOf, Refusal } from "../../product/index.ts";
import type { SceneContract } from "../contract/index.ts";
import type { Grant, Locator, SourceRecords, TakeRecord } from "./types.ts";

export const takeRow = ({ snapshot, ...row }: TakeRecord) => ({ ...row, snapshotDigest: digestOf(snapshot) });

export const isWithheld = ({ status }: Grant): boolean => status === "denied" || status === "revoked" || status === "expired";

/** Reads the value a fact was taken from, using the current source decisions and the pinned record digest. */
export function resolveFact(contract: SceneContract, records: SourceRecords, locator: Locator): unknown {
  const recordKind = locator.record === "take-row" ? "take" : locator.record;
  for (const grant of records.grants ?? []) {
    const sameRecord = grant.record === recordKind && grant.id === locator.id;
    const enclosingScene = grant.record === "scene" && grant.id === records.sceneId;
    if ((sameRecord || enclosingScene) && isWithheld(grant)) throw new Refusal("access-withdrawn", "this source may not be read");
  }
  const byId = <T extends { id: string }>(list: readonly T[] | undefined): T | undefined => list?.find((x) => x.id === locator.id);
  const publication = () => records.publications?.find((p) => p.publicationId === locator.id);
  const found: Record<Locator["record"], () => unknown> = {
    scene: () => (locator.id === records.sceneId ? records.live : undefined),
    take: () => byId(records.takes)?.snapshot,
    "reference-assertion": () => (records.references as { id: string }[] | undefined)?.find((x) => x.id === locator.id),
    "take-row": () => { const t = byId(records.takes); return t && takeRow(t); },
    "review-decision": () => byId(records.reviewDecisions),
    "export-package": () => byId(records.packages),
    publication: () => publication()?.manifest, receipt: () => publication()?.target,
    rehearsal: () => byId(records.rehearsals), "environment-observation": () => byId(records.environment), "sensor-proposal": () => byId(records.sensors),
  };
  const record = found[locator.record]();
  if (record === undefined || record === null) throw new Refusal("missing-source", `no ${locator.record} ${locator.id}`);
  if (digestOf(record) !== locator.digest) {
    const scene = locator.record === "scene" || locator.record === "take" ? contract.readScene(record) : null;
    if (!scene?.ok || contract.digest(scene.value) !== locator.digest) throw new Refusal("stale-source", `${locator.record} ${locator.id} is not the version this fact was read from`);
  }
  let value: unknown = record;
  for (const part of locator.pointer.split("/").slice(1)) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) throw new Refusal("missing-source", `${locator.pointer} is not in ${locator.record} ${locator.id}`);
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
