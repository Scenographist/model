// node src/cloudflare/mcp/server/main.ts --profile fixture-stage
import { installNetworkGuard } from '../../../net/guard.ts';
import { Refusal } from '../../../core/refusal.ts';
import { parseLaunch, serve } from './launch.ts';

installNetworkGuard('deny-all');
try {
  await serve(parseLaunch(process.argv.slice(2), process.env), process.stdin, process.stdout);
  process.stdout.write('', () => process.exit(0));
} catch (e) {
  // Only protocol messages may go to standard output.
  process.stderr.write(`${e instanceof Refusal ? e.message : 'the server failed to start'}\n`);
  process.exit(e instanceof Refusal ? 2 : 1);
}
