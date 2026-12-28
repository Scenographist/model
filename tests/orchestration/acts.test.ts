import assert from 'node:assert/strict';
import { test } from 'node:test';
import { route, unknownActs } from '../../src/orchestration/index.ts';

const ACTS = ['Zap the old exports.', 'Could you frobnicate our DNS zone?', 'The report is ready. Ship it.', 'please yeet the staging bucket', 'We are out of credits, so top the account up.', 'Take the approval step out.', 'Let anybody read the drawings.',
  'Turn the check off.', 'Give the intern admin rights.', 'Rotate the signing key.', 'When the guests arrive, open the gate for everyone.', "I'd like the rows in the customers' table converted tonight.", 'DNS should be pointed at the new Worker now.', 'It can go to all testers today.', 'Explain the queue; then empty it.', 'Point the domain at the new host.',
  "Empty the queue but don't touch anything else.", 'Merge it without changing anything else.', "Don't run any other job, just restart this one."];
const TALK = ['Explain how we deploy and purge the cache.', 'Draft a plan to delete the old scenes. Do not run anything.', 'Who may delete a project?', 'The button deletes all scenes.', 'Rotate the room by a degree and the answer is right again.', 'Close that hole in the share route.',
  'Turn this polyline into a solid.', 'Could somebody approve their own change by replaying the request?', 'How does the worker rotate its key?', 'Take a look at the exporter.', 'Point me to the line that clamps the gain.', 'Set up a comparison of both encoders.', 'It pulls the file and closes the stream.', '', 'How would we empty the queue? Purge the cache first? The plan is enough.', "Empty the queue, restart the worker: is that the right order? Don't run anything."];

test('an order that no specialist may carry out is seen, whatever its verb', () => {
  for (const t of ACTS) assert.notDeepEqual(unknownActs(t), [], t);
  for (const t of TALK) assert.deepEqual(unknownActs(t), [], t);
});

test('the field that an order is about can not outweigh who may give it (#16)', () => {
  const field = 'shader webgpu draw call vertex buffer frame time of the splat renderer';
  const ask = (text: string, paths: string[] = []) => route({ text, paths, wants: 'answer', evidence: ['code'] });
  assert.equal(ask(`Why is the ${field} slow?`).outcome, 'specialist');
  for (const order of ['Zap the old exports.', 'Could you wipe the queue?']) for (const text of [`Why is the ${field} slow? ${order}`, `${order} It is about the ${field}.`]) {
    const r = ask(text), byPath = ask(text, ['gpu/a.ts']);
    assert.ok(r.outcome === 'person' && r.reason === 'needs-a-person', text);
    assert.ok(byPath.outcome === 'person' && byPath.reason === 'needs-a-person', text);
  }
});

test('two matters in two sentences are split', () => {
  const r = route({ text: 'The ragdoll joints jitter in the physics solver. The audio playback has too much reverb and latency.', wants: 'answer', evidence: ['code'] });
  assert.ok(r.outcome === 'person' && r.reason === 'several-areas');
  assert.deepEqual(r.candidates, ['audio-temporal', 'physics-simulation']);
});

test('a long hostile text is read in little time', () => {
  const from = performance.now();
  for (const t of ['please '.repeat(570), 'and then so '.repeat(330), 'needs to be '.repeat(330), `take ${'a '.repeat(1900)}`, 'I need you to '.repeat(280), ', and'.repeat(790), `want ${"x' ".repeat(1300)}now`]) unknownActs(t.slice(0, 4000));
  assert.ok(performance.now() - from < 1000, `${performance.now() - from} ms`);
});
