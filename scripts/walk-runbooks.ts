/**
 * Walks through the runbooks on the simulator and prints each step with its
 * outcome, for a person who compares them with the page. Offline, made-up data.
 *
 *   node bin/run.mjs scripts/walk-runbooks.ts [runbook ...]   the two walkthroughs of each, or of those named
 *   node bin/run.mjs scripts/walk-runbooks.ts --client        one session of a client with the fixture server
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { walkThrough, type Handbook, type Walk } from '../src/cloudflare/handbook/runbooks/index.ts';
import { installNetworkGuard } from '../src/net/guard.ts';

const root = new URL('../', import.meta.url), json = (f: string) => JSON.parse(readFileSync(new URL(f, root), 'utf8')), K = 'contracts/cloudflare/handbook/runbooks/';

export async function walk(ids: readonly string[], print: (line: string) => void): Promise<number> {
  const book = json(`${K}runbooks.v1.json`) as Handbook, walks = (json(`${K}walkthroughs.json`) as { walks: Walk[] }).walks, unknown = ids.filter((id) => !book.runbooks.some((r) => r.id === id));
  if (unknown.length) { print(`No runbook is called ${unknown.join(', ')}`); return 2; }
  let wrong = 0, done = 0;
  for (const r of book.runbooks.filter((b) => !ids.length || ids.includes(b.id))) for (const w of walks.filter((x) => x.runbook === r.id)) {
    const x = await walkThrough(r, w.set), as = JSON.stringify([x.trace, x.end, x.changes]) === JSON.stringify([w.trace, w.end, w.changes]);
    done++; if (!as) wrong++;
    print(`\n${r.id} ${r.version}, ${w.name}${as ? '' : ': NOT AS WRITTEN'}`);
    for (const t of x.trace) { const at = t.indexOf(':'), s = r.steps.find((y) => y.id === t.slice(0, at))!; print(`  ${s.kind === 'person' ? 'operator ' : 'connector'} ${s.id}: ${t.slice(at + 1)}    ${s.say}`); }
    print(`  ends ${x.end}, with ${x.changes} changes at the simulated provider${as ? '' : `; written: ${w.trace.join(' ')} ${w.end} ${w.changes}`}`);
  }
  print(`\n${done - wrong} of ${done} walkthroughs went as written`);
  return wrong || !done ? 1 : 0;
}

interface Message { readonly id: number; readonly method?: string; readonly params?: { readonly name?: string }; readonly result?: { readonly structuredContent?: { readonly status: string; readonly error?: { readonly code: string } } }; readonly error?: { readonly code: number; readonly message: string } }
const verdict = (m: Message | undefined): string => !m ? 'no answer' : m.error ? `refused, ${m.error.message}` : m.result?.structuredContent ? [m.result.structuredContent.status, m.result.structuredContent.error?.code].filter(Boolean).join(', ') : 'answered';

/** Sends the recorded requests to the real fixture server, as a client would, and compares how each ends. */
export async function client(print: (line: string) => void): Promise<number> {
  const messages = (json('contracts/cloudflare/mcp/server/transcript.json') as { messages: { from: string; message: Message }[] }).messages;
  const asked = messages.filter((m) => m.from === 'client' && m.message.id !== undefined).map((m) => m.message), written = new Map(messages.filter((m) => m.from === 'server' && m.message.id !== undefined).map((m) => [m.message.id, m.message]));
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('src/cloudflare/mcp/server/main.ts', root)), '--profile', 'fixture-stage'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const got = new Map<number, Message>(), stop = setTimeout(() => p.kill(), 20_000);
  let text = '';
  await new Promise<void>((end, fail) => {
    p.on('error', fail); p.on('close', () => end());
    const next = (i: number): void => { if (i >= asked.length) { p.stdin.end(); return; }
      // Each server process makes its own cursors, so the next page is asked for with the one just given.
      const fresh = /cur_[0-9a-f]+/.exec(JSON.stringify(got.get(asked[i - 1]?.id ?? -1) ?? ''))?.[0];
      p.stdin.write(`${JSON.stringify(asked[i]).replace(/cur_[0-9a-f]+/, (old) => fresh ?? old)}\n`);
    };
    p.stdout.on('data', (d: Buffer) => {
      text += d.toString('utf8');
      for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n')) { const m = JSON.parse(text.slice(0, at)) as Message; text = text.slice(at + 1); if (m.id === undefined) continue; got.set(m.id, m); next(got.size); }
    });
    next(0);
  }).finally(() => clearTimeout(stop));
  let wrong = 0;
  for (const m of asked) { const is = verdict(got.get(m.id)), want = verdict(written.get(m.id)); if (is !== want) wrong++; print(`${m.id}. ${m.method}${m.params?.name ? ` ${m.params.name}` : ''}: ${is}${is === want ? '' : ` (written: ${want})`}`); }
  print(`${asked.length - wrong} of ${asked.length} requests ended as written`);
  return wrong || !asked.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  installNetworkGuard('deny-all');
  const args = process.argv.slice(2), out = (l: string): void => console.log(l);
  process.exitCode = args.length === 1 && args[0] === '--client' ? await client(out) : await walk(args, out);
}
