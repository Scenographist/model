// The fixture server of #94 with the job manager of #100 and an invented provider, over standard input.
// Only claude-code-run.mjs starts it: node jobs-server.mjs <file for what the server saw>
// Three calls have an effect on this world, so that a client can be seen in each situation:
//   job_get        a worker takes the oldest job once the answer has left
//   worker_inspect never answers, so the client has to give up
//   change_plan    the session is revoked once the answer has left
import { writeFileSync } from 'node:fs';
import { jobGateway, jobWorld } from '../../../../src/cloudflare/mcp/jobs/fixtures.ts';
import { frame, LineReader } from '../../../../src/cloudflare/mcp/server/framing.ts';
import { McpServer } from '../../../../src/cloudflare/mcp/server/protocol.ts';
import { installNetworkGuard } from '../../../../src/net/guard.ts';

installNetworkGuard('deny-all');
const w = jobWorld({ verifyMs: 0 }), { gateway, broker } = jobGateway(w), rest = broker.call.bind(broker), reader = new LineReader();
let stopped = 0, revoked = false;
const note = () => writeFileSync(process.argv[2], JSON.stringify({ sends: w.provider.sends.length, effects: w.provider.effects.length, stopped, revoked }));
broker.call = (e, s, signal) => (e.tool !== 'worker.inspect' ? rest(e, s, signal) : new Promise((_, no) => { signal.addEventListener('abort', () => { stopped++; note(); no(new Error('stopped')); }, { once: true }); }));
const server = new McpServer({ gateway, send: (m) => { process.stdout.write(frame(m)); } });
async function take(message) {
  await server.receive(message);
  const tool = message.method === 'tools/call' ? message.params?.name : null;
  if (tool === 'job_get') { const lease = await w.manager.lease(); if (lease) await w.manager.work(lease); }
  // The list changes with it, as it does when policy takes a permission away.
  if (tool === 'change_plan') { w.live.clear(); revoked = true; w.policy.set(['inventory.list']); }
  note();
}
note();
process.stdin.on('data', (chunk) => { for (const f of reader.push(chunk)) if (f.ok) void take(f.message); else server.unreadable(f.problem); });
process.stdin.on('end', () => { note(); process.exit(0); });
