import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { readTrainingRequest, trainingPermit } from '../../admission/training-grant.ts';
import { systemClock } from '../../core/clock.ts';
import { ok, refused } from '../../core/result.ts';
import type { Command } from '../command.ts';

const MAX_BYTES = 16_384;

const command: Command = {
  summary: 'Say whether one training run is permitted; the request is read from standard input: training-permit --offline --step begin|keep',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, step: { type: 'string' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    const { step } = values;
    if (step !== 'begin' && step !== 'keep') return refused('INVALID_ARGUMENTS', '--step is begin or keep');
    const bytes = readFileSync(0);
    let value: unknown = null;
    try { if (bytes.length <= MAX_BYTES) value = JSON.parse(bytes.toString('utf8')); } catch { /* refused below */ }
    const request = readTrainingRequest(value);
    if (!request) return refused('INVALID_REQUEST', 'standard input is not a closed training-request/v1 document');
    // No authority is known here, so there is none to load. An option for one would be a way around the review.
    const { permit, denials } = trainingPermit(null, request, { authority: null, scope: { tenant: 'none', project: 'none' }, machine: { fingerprint: '0'.repeat(64), device: 'cpu' }, clock: systemClock }, step);
    return permit ? ok({ data: { permit } }) : refused('TRAINING_NOT_AUTHORIZED', denials[0]!.reason, { data: { request, denials } });
  },
};

export default command;
