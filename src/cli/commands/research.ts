import { parseArgs } from "node:util";
import { systemClock } from "../../core/clock.ts";
import { Refusal } from "../../core/refusal.ts";
import { ok, refused } from "../../core/result.ts";
import { installNetworkGuard } from "../../net/guard.ts";
import { exportRequest } from "../../research/export-request.ts";
import { preflightDirectory, reconcileDirectory, sourcesDirectory } from "../../research/run.ts";
import type { Command } from "../command.ts";

const research: Command = {
  summary: "Reconcile private research exports: research reconcile --source <dir> --out <file> [--ledger <file>]. What to export: research request. Whether an export is complete: research preflight --source <dir>. Every source with its rights: research sources --source <dir> --out <file>",
  async run(args, _context) {
    const { values, positionals } = parseArgs({ args: [...args], strict: true, allowPositionals: true, options: { source: { type: "string" }, out: { type: "string" }, ledger: { type: "string" } } });
    const only = (...names: string[]): boolean => positionals.length === 1 && Object.keys(values).sort().join() === names.join();
    if (positionals[0] === "request" && only()) return ok({ data: exportRequest(), fixture: false, fixtureStatus: "not-used" });
    if (positionals[0] === "preflight" && only("source")) {
      installNetworkGuard("deny-all");
      try {
        const found = preflightDirectory({ source: values.source!, now: systemClock.now() }), extra = { data: found, fixture: found.fixture, fixtureStatus: found.fixture ? "synthetic" as const : "not-used" as const, warnings: ["No row was read and nothing was permitted."] };
        return found.complete ? ok(extra) : refused("EXPORT_INCOMPLETE", "see the state of each requested file", extra);
      } catch (error) {
        if (error instanceof Refusal) return refused(error.code.toUpperCase().replaceAll("-", "_"), error.problems.join("; "));
        throw error;
      }
    }
    if (positionals[0] === "sources" && only("out", "source")) {
      installNetworkGuard("deny-all");
      try {
        const found = sourcesDirectory({ source: values.source!, out: values.out!, now: systemClock.now() });
        return ok({ data: found, fixture: found.fixture, fixtureStatus: found.fixture ? "synthetic" : "not-used", warnings: ["No document was read and no right was given. The list is private."] });
      } catch (error) {
        if (error instanceof Refusal) return refused(error.code.toUpperCase().replaceAll("-", "_"), error.problems.join("; "));
        throw error;
      }
    }
    if (positionals.length !== 1 || positionals[0] !== "reconcile" || values.source === undefined || values.out === undefined)
      return refused("BAD_ARGUMENTS", "use: research reconcile --source <dir> --out <file> [--ledger <file>]");
    installNetworkGuard("deny-all");
    let summary;
    try {
      summary = reconcileDirectory({ source: values.source, out: values.out, ...(values.ledger === undefined ? {} : { ledger: values.ledger }), now: systemClock.now() });
    } catch (error) {
      if (error instanceof Refusal) return refused(error.code.toUpperCase().replaceAll("-", "_"), error.problems.join("; "));
      throw error;
    }
    const extra = { data: summary, fixture: summary.fixture, fixtureStatus: summary.fixture ? "synthetic" as const : "not-used" as const,
      warnings: [...(summary.fixture ? ["SYNTHETIC: every row was generated"] : []), "No entry is admitted. Every purpose stays denied."] };
    return summary.complete ? ok(extra) : refused("RECONCILIATION_INCOMPLETE", "a source could not be used or an expectation failed; see the counts and the private report", extra);
  },
};

export default research;
