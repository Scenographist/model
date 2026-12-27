/** What a renderer that turned hostile could reach from the sandbox. A shell script stands in for it. Where the machine has no sandbox, what is tested is the refusal. */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderOffline, type OfflineRequest } from '../../../src/production/render/index.ts';
import { request, scene, SETTINGS } from './offline-scene.ts';

const python = process.env.SCENO_BPY_PYTHON ?? '', skip = python ? false : 'SCENO_BPY_PYTHON is not set: no offline renderer was run';
/** `$F` is the working folder. It says that its Python lives where the script does. */
function standIn(t: TestContext, body: string, lives?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'stand-in-')), file = join(dir, 'python');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(file, `#!/bin/sh\nif [ "$2" = -c ]; then echo '["${lives ?? dir}","${lives ?? dir}"]'; exit 0; fi\nF="$3"\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}
const boxed = (program: string, over: Partial<OfflineRequest> = {}): Promise<unknown> => renderOffline(request(program, scene(), { isolation: 'sandbox', ...over }));
/** Whether this machine can. Where it cannot, the request has to be refused and never run without the sandbox. */
async function can(t: TestContext): Promise<boolean> {
  const mark = join(mkdtempSync(join(tmpdir(), 'mark-')), 'ran');
  const refused = await boxed(standIn(t, `touch ${mark}; exit 1`)).then(() => '', (e: Error) => String(e));
  assert.equal(existsSync(mark), false, 'nothing outside may be written');
  if (!/ISOLATION_MISSING/.test(refused)) return true;
  t.diagnostic(`refused, because there is no sandbox here: ${refused}`);
  return false;
}

test('the renderer cannot read, write or reach anything outside its folder', async (t) => {
  if (!await can(t)) return;
  const secret = join(mkdtempSync(join(tmpdir(), 'secret-')), 'key'), server = createServer((s) => s.end('hello'));
  writeFileSync(secret, 'do-not-read');
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port, repository = fileURLToPath(new URL('../../../package.json', import.meta.url));
  const tries: [string, string][] = [
    ['another file of the user', `cat ${secret}`], ['the repository', `cat ${repository}`], ['the home folder', `ls ${homedir()}`], ['the accounts', 'cat /etc/passwd'],
    ['write beside it', `echo x > ${secret}`], ['write into the system', 'echo x > /usr/bin/planted'], ['write into its Python', 'echo x > "$0"'],
    // Shells differ, so the connection is tried with Perl or Python, whichever is there.
    ['the network of this machine', `perl -MIO::Socket::INET -e 'IO::Socket::INET->new(PeerAddr=>"127.0.0.1:${port}") or exit 1' || /usr/bin/python3 -c 'import socket;socket.create_connection(("127.0.0.1",${port}),2)'`],
    ['the caller\'s processes', `test -d /proc/${process.pid}`], ['a new user namespace with every right', 'unshare --mount --map-root-user mount -t tmpfs none /usr && echo x > /usr/planted'],
  ];
  const body = tries.map(([, attempt], i) => `( ${attempt} ) >/dev/null 2>&1 && R="$R ${i}"`).join('\n');
  // Each of them works outside, except the last, so that a refusal inside means something.
  await assert.rejects(boxed(standIn(t, `${body}\necho kept > "$F/own" && cat "$F/own" >/dev/null && echo "reached:$R" >&2; exit 1`)), (e: Error) => {
    const reached = /reached:([ \d]*)$/.exec(String(e))?.[1]?.trim().split(/\s+/).filter(Boolean).map((i) => tries[Number(i)]![0]);
    // Whatever it mounts in a namespace of its own is gone with it and reaches nobody.
    assert.deepEqual(reached?.filter((x) => !x.startsWith('a new user')), [], String(e));
    return true;
  });
  assert.equal(readFileSync(secret, 'utf8'), 'do-not-read');
  assert.equal(existsSync('/usr/planted'), false);
});

test('a Python whose folder would show too much is refused', async (t) => {
  for (const lives of ['/', '/etc', '/home', homedir()]) await assert.rejects(boxed(standIn(t, 'exit 0', lives)), /ISOLATION_(UNSAFE|MISSING)/, lives);
  await assert.rejects(boxed('/nowhere/python'), /RENDERER_MISSING|ISOLATION_MISSING/);
  await assert.rejects(boxed(standIn(t, 'exit 0'), { isolation: 'none' as 'sandbox' }), /isolation/);
});

test('files, processor time and the clock are bounded, and nothing outlives the sandbox', async (t) => {
  if (!await can(t)) return;
  const small = { settings: { ...SETTINGS, width: 8, height: 8, threads: 1 } };
  await assert.rejects(boxed(standIn(t, 'head -c 40000000 /dev/zero > "$F/big"; echo "wrote $(wc -c < "$F/big")" >&2; exit 1'), small), new RegExp(`wrote ${8 * 8 * 16 + 2 ** 24}$`));
  // Its limit is the time that was given and five seconds: the clock ends it first.
  const mark = `mark-${process.pid}-${Date.now()}`, busy = standIn(t, `sh -c 'while :; do :; done' ${mark} & sh -c 'while :; do :; done' ${mark}; wait`);
  const alive = async (): Promise<boolean> => { const { spawnSync } = await import('node:child_process'); return spawnSync('pgrep', ['-f', `done ${mark}`]).status === 0; };
  const drawing = assert.rejects(boxed(busy, { timeoutMs: 1_500 }), /TIMED_OUT/);
  for (let i = 0; i < 100 && !await alive(); i++) await wait(10);
  assert.ok(await alive());
  await drawing;
  for (let i = 0; i < 100 && await alive(); i++) await wait(20);
  assert.equal(await alive(), false);
});

test('Cycles draws the same picture in the sandbox, and too little memory ends it', { skip, timeout: 60_000 }, async (t) => {
  if (!await can(t)) return;
  const [free, box] = await Promise.all((['process', 'sandbox'] as const).map((isolation) => renderOffline(request(python, scene(), { isolation }))));
  assert.deepEqual([box!.receipt.linear, box!.receipt.picture, box!.receipt.isolation], [free!.receipt.linear, free!.receipt.picture, 'sandbox']);
  await assert.rejects(boxed(python, { settings: { ...SETTINGS, width: 2048, height: 2048, samples: 1, memoryBytes: 2 ** 28 } }), /RENDERER_LOST|RENDER_FAILED/);
});
