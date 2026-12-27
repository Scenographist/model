// Who may do what with which research file (#218). One operator's record names
// each file by its digest and answers seven questions one by one. Being able to
// open a file answers none of them, and what a file says about its own license
// is a claim. Private, like the manifest it lies next to.
import { requireThat } from "./ports.ts";
import { digestOf } from "./canonical.ts";
import type { Entitlements } from "./lineage.ts";
import type { Candidate, Use, UseRecord, UseRecords } from "./projection.ts";
import { subjectOf } from "../retrieval/corpus.ts";

export const PERMISSIONS_SCHEMA = "sceno.model.research-permissions/v1";
/** Each needs its own yes. None follows from another one. */
export const PERMISSIONS = ["read", "cite", "index", "embed", "evaluate", "train", "redistribute"] as const;
export type Permission = (typeof PERMISSIONS)[number];
/** `unknown` is the answer of somebody who looked and could not tell. It refuses, like `denied`. */
export const ANSWERS = ["granted", "denied", "unknown"] as const;

export interface FilePermission {
  readonly sha256: string;
  readonly answers: Readonly<Record<Permission, (typeof ANSWERS)[number]>>;
  /** What a yes rests on: the name of a license, or of a private agreement. Null only when nothing is granted. */
  readonly basis: string | null;
  readonly decidedBy: string;
  readonly decidedAt: string;
  readonly expiresAt: string;
  /** Set once and never taken back. The same bytes need a new version of the file to come in again. */
  readonly withdrawnAt: string | null;
}
export interface Permissions { readonly schema: typeof PERMISSIONS_SCHEMA; readonly project: string; readonly files: readonly FilePermission[] }

const DAY = 86_400_000, LONGEST = 366 * DAY;
const time = (v: unknown): number => (typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v) ? Date.parse(v) : NaN);
const closed = (v: unknown, keys: readonly string[], at: string): Record<string, unknown> => {
  requireThat(v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k)), "permissions-shape", at);
  return v as Record<string, unknown>;
};

export function checkPermissions(value: unknown): Permissions {
  const p = closed(value, ["schema", "project", "files"], "permissions");
  requireThat(p.schema === PERMISSIONS_SCHEMA && typeof p.project === "string" && /^[a-z0-9][a-z0-9._/-]{0,127}$/.test(p.project) && Array.isArray(p.files) && p.files.length <= 256, "permissions-shape");
  p.files.forEach((entry, i) => {
    const at = `file ${i + 1}`, f = closed(entry, ["sha256", "answers", "basis", "decidedBy", "decidedAt", "expiresAt", "withdrawnAt"], at), answers = closed(f.answers, PERMISSIONS, at);
    requireThat(typeof f.sha256 === "string" && /^[0-9a-f]{64}$/.test(f.sha256) && PERMISSIONS.every((k) => (ANSWERS as readonly unknown[]).includes(answers[k])), "permissions-shape", at);
    requireThat(f.basis === null || (typeof f.basis === "string" && f.basis.trim().length > 0 && f.basis.length <= 200), "permissions-basis", at);
    requireThat(f.basis !== null || !Object.values(answers).includes("granted"), "permissions-basis", at);
    // A program may prepare this file. A person answers for it.
    requireThat(typeof f.decidedBy === "string" && /^person:[A-Za-z0-9._-]{1,64}$/.test(f.decidedBy), "permissions-person", at);
    const from = time(f.decidedAt), to = time(f.expiresAt);
    requireThat(to > from && to - from <= LONGEST && (f.withdrawnAt === null || time(f.withdrawnAt) >= from), "permissions-time", at);
    // Nobody can cite, count or train on what may not be read.
    requireThat(answers.read === "granted" || !Object.values(answers).includes("granted"), "permissions-without-read", at);
  });
  requireThat(new Set(p.files.map((f) => (f as FilePermission).sha256)).size === p.files.length, "permissions-twice");
  return p as unknown as Permissions;
}

const NAMES: readonly (readonly [Permission, Use])[] = [["cite", "cite"], ["index", "index"], ["embed", "embed"], ["evaluate", "evaluate"], ["train", "train"], ["redistribute", "export"]];

/** Names one person's decision about one file. The same bytes under a later decision have another name. */
const decisionOf = (project: string, { withdrawnAt: _, ...f }: FilePermission): string => digestOf({ project, ...f });

/** What the lineage (#293) asks at each step. `current` may give the same object as long as nothing changed. */
export function entitlementsFrom(current: () => Permissions, clock: () => number, epoch: () => number): Entitlements {
  let seen: Permissions | null = null, files = new Map<string, FilePermission>();
  return {
    epoch,
    of(project, source, purpose) {
      const p = current();
      if (p !== seen) { files = new Map(checkPermissions(p).files.map((f) => [f.sha256, f])); seen = p; }
      const f = files.get(source), now = clock();
      // With such a clock nobody can tell. That is no withdrawal, and must not be written down as one.
      requireThat(Number.isFinite(now) && !(f?.withdrawnAt === null && time(f.decidedAt) > now), "clock-unusable");
      return f && p.project === project && answersFor({ ...p, files: [f] }, source, now)?.granted.includes(purpose) ? decisionOf(project, f) : null;
    },
  };
}

/** What may be done with one file now. Nothing recorded, withdrawn, not yet decided or run out: nothing. */
export function answersFor(p: Permissions, sha256: string, now: number): { readonly granted: readonly Permission[]; readonly expiresAt: number } | null {
  const f = p.files.find((x) => x.sha256 === sha256);
  // A withdrawal counts from the moment it is written, also with a clock that lags.
  if (!f || f.withdrawnAt !== null || !(time(f.decidedAt) <= now && time(f.expiresAt) > now)) return null;
  return { granted: PERMISSIONS.filter((k) => f.answers[k] === "granted"), expiresAt: time(f.expiresAt) };
}

/**
 * Use records for `project()`. A record made from several files may do only what
 * all of them allow, until the first of them runs out. `current` is asked each
 * time, so a withdrawal counts at the next question.
 */
export function recordsFrom(current: () => Permissions, candidates: readonly Candidate[], clock: () => number): UseRecords {
  const sources = new Map(candidates.map((c) => [subjectOf(c.chunk), c.sources]));
  return (project, subject): UseRecord | null => {
    const p = checkPermissions(current()), files = sources.get(subject);
    if (p.project !== project || !files?.length) return null;
    const each = files.map((s) => answersFor(p, s, clock()));
    if (each.some((e) => e === null)) return null;
    const all = each as NonNullable<(typeof each)[number]>[];
    return { uses: NAMES.filter(([k]) => all.every((e) => e.granted.includes(k))).map(([, use]) => use), expiresAt: Math.min(...all.map((e) => e.expiresAt)),
      decision: digestOf(files.map((s) => decisionOf(project, p.files.find((f) => f.sha256 === s) as FilePermission))) };
  };
}
