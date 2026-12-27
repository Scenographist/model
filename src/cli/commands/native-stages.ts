import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ok, refused } from '../../core/result.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { REVIEWED_STAGE_KEYS } from '../../native-operations/promotion/decision.ts';
import { readStages } from '../../native/route.ts';
import { inspectTrips } from '../../native-operations/promotion/trips.ts';
import { readContent } from '../../storage/chained-log.ts';
import type { Command } from '../command.ts';

const command: Command = {
  summary: 'How far each native operation may go, and why not further, read only: native-stages --offline [--trips <path>]',
  async run(args, { root }) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, trips: { type: 'string' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    installNetworkGuard('deny-all');
    const stages = readStages(JSON.parse(readFileSync(`${root}contracts/native-compute/stages.v1.json`, 'utf8'))), kept = values.trips === undefined ? null : inspectTrips(readContent(values.trips));
    return ok({
      warnings: ['No decision is signed and no key is reviewed, so nothing native can answer. This shows the files, not a running service.', ...(kept ? [] : ['Trips are unknown: name the store with --trips'])],
      data: {
        reviewedKeys: REVIEWED_STAGE_KEYS,
        stages: stages.map((s) => {
          const trip = kept?.trips.find((t) => t.capability === s.capability) ?? null, above = s.stage === 'canary' || s.stage === 'active';
          const why = [...(trip ? ['TRIPPED'] : []), ...(s.blockedBy ? ['STAGE_BLOCKED'] : []), ...(above ? ['DECISION_MISSING', ...(REVIEWED_STAGE_KEYS === null ? ['AUTHORITY_UNREVIEWED'] : [])] : ['STAGE_UNAPPROVED'])];
          return { capability: s.capability, version: s.version, stage: s.stage, effective: trip ? 'off' : above ? 'shadow' : s.stage, why, programSha256: s.approval?.programSha256 ?? null, receiptSha256: s.approval?.receiptSha256 ?? null, serving: kept?.serving.includes(s.capability) ?? null, trip };
        }),
      },
    });
  },
};

export default command;
