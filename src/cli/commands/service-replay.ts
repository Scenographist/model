import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Refusal } from '../../core/refusal.ts';
import { ok, refused } from '../../core/result.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { inspectReplay } from '../../service/replay/replay.ts';
import { contentOf } from '../../storage/chained-log.ts';
import type { Command } from '../command.ts';

const MAX_BYTES = 64 * 1024 * 1024;

const command: Command = {
  summary: 'What the model service remembers of its requests, read only: service-replay --offline --file <path>',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, file: { type: 'string' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    if (!values.file) return refused('BAD_ARGUMENTS', 'name the file with --file');
    installNetworkGuard('deny-all');
    let fd: number;
    try { fd = openSync(values.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { throw new Refusal('STORE_MISSING', 'the store cannot be opened'); }
    try {
      const { size } = fstatSync(fd);
      if (!fstatSync(fd).isFile() || size > MAX_BYTES) throw new Refusal('STORE_DAMAGED', 'this is not a store');
      return ok({ data: { ...inspectReplay(contentOf(readFileSync(fd))) } });
    } finally { closeSync(fd); }
  },
};

export default command;
