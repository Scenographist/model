// One reconciliation from a private directory to a private report. The CLI prints
// only what this returns: counts, never a row, an identifier or a path.
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { Refusal } from "../core/refusal.ts";
import { ARCHIVE_LIMITS } from "./archive.ts";
import { denyAllPolicy, requireThat, type PolicyPort } from "./ports.ts";
import { reconcile } from "./reconcile.ts";
import { encodeReport, publicSummary, readRegular, requirePrivate, storeOnce, type PublicSummary } from "./report.ts";

/** Generated data needs no grant. Everything else waits for the policy module (#5). */
const fixturePolicy: PolicyPort = { decide: () => ({ allow: true, reason: "synthetic-fixture" }) };

export function reconcileDirectory({ source, out, now, policy }: { source: string; out: string; now: number; policy?: PolicyPort }): PublicSummary {
  const target = resolve(out);
  let root: string;
  try { root = realpathSync(source); } catch { throw new Refusal("source-directory-missing", "the source directory cannot be read"); }
  requirePrivate(target);
  const bytes = readRegular(join(root, "manifest.json"), 4 * 1024 ** 2);
  requireThat(bytes, "manifest-missing");
  let manifest: unknown;
  try { manifest = JSON.parse(bytes.toString("utf8")); } catch { throw new Refusal("manifest-shape", "manifest.json is not valid JSON"); }
  const fixture = (manifest as { fixture?: unknown } | null)?.fixture === true;
  const report = reconcile(manifest, {
    policy: policy ?? (fixture ? fixturePolicy : denyAllPolicy), principal: "local-operator", now,
    read: (path) => {
      const file = join(root, path);
      // A linked directory inside the source could lead anywhere.
      let parent: string;
      try { parent = realpathSync(join(file, "..")); } catch { return null; }
      requireThat(parent === resolve(file, ".."), "source-is-a-link");
      return readRegular(file, ARCHIVE_LIMITS.bytes);
    },
  });
  storeOnce(target, encodeReport(report));
  return publicSummary(report);
}
