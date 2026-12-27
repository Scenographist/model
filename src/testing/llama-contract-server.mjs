// Speaks the HTTP of llama-server and holds no model. It runs as a real,
// confined process, so that everything around the model can be tested. Its
// answers come from the request. argv: socket, facts, mode.
import { createServer } from 'node:http';

const [, , socket, json, mode = 'good'] = process.argv, facts = JSON.parse(json);
const words = (t) => t.split(/\s+/).filter(Boolean).length;
let busy = false, polls = 0;
const started = Date.now();

createServer(async (req, res) => {
  const send = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
  let text = '';
  for await (const c of req) text += c;
  const body = text ? JSON.parse(text) : {}, prompt = body.messages?.[0]?.content ?? '';
  if (req.url === '/health') return mode === 'loading' && polls++ < 3 ? send({ error: { code: 503, message: 'Loading model', type: 'unavailable_error' } }, 503) : send({ status: 'ok' });
  if (req.url === '/props') return send({ default_generation_settings: { n_ctx: facts.contextTokens }, total_slots: 1, chat_template: mode === 'template' ? 'other' : facts.template, build_info: facts.buildInfo, is_sleeping: false });
  if (req.url === '/v1/models') return send({ object: 'list', data: [{ id: facts.modelId, object: 'model' }] });
  if (req.url === '/lora-adapters') return send([]);
  if (req.url === '/tokenize') return send({ tokens: body.content.split(' ').map((w) => w.length) });
  if (req.url === '/slots') return send([{ id: 0, is_processing: busy }]);
  if (req.url === '/v1/chat/completions/input_tokens') return send({ object: 'response.input_tokens', input_tokens: words(prompt) });
  if (req.url !== '/v1/chat/completions') return send({ error: { code: 404 } }, 404);

  if (mode === 'crash') process.exit(1);
  if (mode === 'oom') { const held = []; for (;;) { held.push(Buffer.alloc(32 * 1024 ** 2, 1)); await new Promise((r) => setTimeout(r, 5)); } }
  if (mode === 'redirect') { res.writeHead(307, { location: 'http://192.0.2.1/' }); return res.end(); }
  busy = true;
  // Upstream frees the slot when the connection closes.
  res.on('close', () => { if (mode !== 'deaf') setTimeout(() => { busy = false; }, 50); });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const part = (choices, more = {}) => res.write(`data: ${JSON.stringify({ choices, created: 0, id: 'chatcmpl-contract', model: facts.modelId, object: 'chat.completion.chunk', ...more })}\n\n`);
  const one = (delta, finish_reason = null) => part([{ finish_reason, index: 0, delta }]);
  one({ role: 'assistant', content: null });
  if (prompt === 'stall') return res.write(':\n\n');
  const answer = body.response_format && mode !== 'invalid' ? '{"answer":"contract"}' : 'contract answer';
  for (const piece of answer.match(/.{1,4}/gs)) one({ content: piece });
  one({}, 'stop');
  part([], { usage: { completion_tokens: words(answer), prompt_tokens: words(prompt), total_tokens: words(answer) + words(prompt), prompt_tokens_details: { cached_tokens: 0 } }, timings: { cache_n: 0, prompt_n: words(prompt), prompt_ms: 1, predicted_n: words(answer), predicted_ms: Date.now() - started } });
  res.end('data: [DONE]\n\n');
}).listen(socket);
