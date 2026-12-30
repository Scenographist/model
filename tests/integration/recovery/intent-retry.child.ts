import { type Boundary, type Intent, execute } from './intent-fixture.ts';

const args = JSON.parse(process.argv[2]!) as { db: string; invocations: string; intent: Intent; stop: Boundary | null };
const outcome = execute(args.db, args.invocations, args.intent, 1, 1, (boundary) => {
  if (args.stop === boundary) process.kill(process.pid, 'SIGKILL');
});
process.stdout.write(outcome);
