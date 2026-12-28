// A real process that speaks the worker protocol and holds no model. Its
// answers come from a hash. argv: socket, identity as JSON, how to misbehave.
import { createHash } from 'node:crypto';
import { symlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createServer } from 'node:http';

const [socket, identityText, mode = 'good'] = process.argv.slice(2);
const schema = 'sceno.model.worker/v1', identity = JSON.parse(identityText);
const words = (t) => t.split(/\s+/).filter(Boolean).length;
const started = Date.now();
const hoard = [];
let active = 0;
const eat = () => { for (;;) hoard.push(Buffer.alloc(16 * 1024 * 1024, 1)); };

if (mode === 'exit') process.exit(3);
if (mode === 'large') for (let i = 0; i < 64; i++) hoard.push(Buffer.alloc(16 * 1024 * 1024, 1));
if (mode === 'files') setTimeout(() => { for (let i = 0; i < 2; i++) writeFileSync(`${dirname(socket)}/${i}`, Buffer.alloc(40 * 1024 * 1024)); }, 300);
if (mode === 'silent') setInterval(() => {}, 1000);
else createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    const json = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ schema, ...value })); };
    if (req.url === '/v1/health') return json({ state: mode === 'slow' && Date.now() - started < 300 ? 'loading' : mode === 'failed' ? 'failed' : 'ready', failure: mode === 'failed' ? 'HARDWARE_UNSUPPORTED' : null });
    if (req.url === '/v1/identity') return json({ runtime: { name: 'no-weight-worker', version: '1' }, identity: mode === 'impostor' ? { ...identity, modelDigest: '0'.repeat(64) } : identity, capabilities: { structuredOutput: true, images: false, kvBytesPerToken: 0 } });
    if (req.url === '/v1/count') return json({ id: body.id, inputTokens: words(body.prompt) });
    if (req.url === '/v1/idle') return json({ active });
    if (req.url !== '/v1/generate') return json({}, 404);
    if (mode === 'redirect') { res.writeHead(307, { location: 'http://192.0.2.1/' }); return res.end(); }
    let gone = false, n = 0;
    res.on('close', () => { gone = true; });
    active++;
    const send = (event) => new Promise((resolve) => { if (gone || res.write(`data: ${JSON.stringify({ id: body.id, n: n++, ...event })}\n\n`)) resolve(); else { res.once('drain', resolve); res.once('close', resolve); } });
    try {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const answer = body.outputSchema ? '{"answer":"synthetic"}' : createHash('sha256').update(`${body.seed}:${body.prompt}`).digest('hex').slice(0, 16);
      if (mode === 'log') for (let i = 0; i < 2000; i++) await new Promise((r) => process.stderr.write(`${body.prompt} `.repeat(64), r));
      if (mode === 'oom') { await send({ type: 'text', text: 'a' }); eat(); }
      if (mode === 'crash') { await send({ type: 'text', text: 'a' }); process.exit(1); }
      if (mode === 'stall') { await send({ type: 'text', text: 'a' }); while (!gone) await new Promise((r) => setTimeout(r, 10)); return; }
      if (mode === 'deaf') { await send({ type: 'text', text: 'a' }); for (;;); }
      if (mode === 'flood') while (!gone) await send({ type: 'text', text: 'x'.repeat(1024) });
      if (mode === 'malformed') { res.write('data: {"id":1,\n\n'); return res.end(); }
      if (mode === 'late') { await send({ type: 'end', stopReason: 'stop', usage: { inputTokens: words(body.prompt), outputTokens: 0 } }); await send({ type: 'text', text: 'late' }); }
      if (mode === 'skip') n++;
      if (mode === 'unsupported') { await send({ type: 'failed', failure: 'HARDWARE_UNSUPPORTED' }); return res.end('data: [DONE]\n\n'); }
      for (const part of answer.match(/.{1,4}/g)) await send({ type: 'text', text: part });
      if (mode === 'cut') return res.destroy();
      await send({ type: 'end', stopReason: 'stop', usage: { inputTokens: words(body.prompt), outputTokens: 1 } });
      res.end('data: [DONE]\n\n');
    } finally { active--; }
  });
}).listen(mode === 'link' ? `${socket}.real` : socket, () => { if (mode === 'link') symlinkSync(`${socket}.real`, socket); });
