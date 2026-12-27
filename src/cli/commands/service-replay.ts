import { parseArgs } from 'node:util';
import { ok, refused } from '../../core/result.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { inspectReplay } from '../../service/replay/replay.ts';
import { readContent } from '../../storage/chained-log.ts';
import type { Command } from '../command.ts';

const command: Command = {
  summary: 'What the model service remembers of its requests, read only: service-replay --offline --file <path>',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, file: { type: 'string' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    if (!values.file) return refused('BAD_ARGUMENTS', 'name the file with --file');
    installNetworkGuard('deny-all');
    return ok({ data: { ...inspectReplay(readContent(values.file)) } });
  },
};

export default command;
