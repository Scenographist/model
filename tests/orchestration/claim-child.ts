// One of two processes that claim the same subtask at the same moment.
import { Supervisor } from '../../src/orchestration/index.ts';
import { bench, MINUTE } from './helpers.ts';

const [root, key, agent] = process.argv.slice(2) as [string, string, string];
const b = await bench();
const supervisor = new Supervisor({ ...b.options, root });
process.stdout.write('ready\n');
await new Promise((r) => process.stdin.once('data', r));
const a = supervisor.claim(key, 'doorway-2', agent, MINUTE);
process.stdout.write(`${a.granted ? 'granted' : a.reason}\n`);
process.exit(0);
