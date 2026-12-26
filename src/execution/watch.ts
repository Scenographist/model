// Waits until the owner of a job is done or gone, then ends the job and removes its directory. Started only by ProcessJobs, in a session of its own.
import { rmSync } from 'node:fs';
import { sweep } from './sweep.ts';

const dir = process.argv[2]!;
// Nobody writes here. The end comes when the owner closes the pipe, and the kernel closes it when the owner is killed.
process.stdin.resume();
process.stdin.on('error', () => {});
await new Promise<void>((resolve) => process.stdin.on('close', () => resolve()));
await sweep(dir);
rmSync(dir, { recursive: true, force: true });
