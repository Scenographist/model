import { parseArgs } from "node:util";
import { systemClock } from "../../core/clock.ts";
import { Refusal } from "../../core/refusal.ts";
import { ok, refused } from "../../core/result.ts";
import { installNetworkGuard } from "../../net/guard.ts";
import { reconcileDirectory } from "../../research/run.ts";
import type { Command } from "../command.ts";

const research: Command = {
  summary: "Reconcile private research exports: research reconcile --source <dir> --out <file> [--ledger <file>]",
  async run(args, _context) {
    const { values, positionals } = parseArgs({ args: [...args], strict: true, allowPositionals: true, options: { source: { type: "string" }, out: { type: "string" }, ledger: { type: "string" } } });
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
