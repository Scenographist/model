// Runs one job and exits. Started only by ProcessJobs, under its limits.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256 } from '../core/digest.ts';
import { safePath } from '../policy/engine.ts';
import type { StrictRunner } from '../policy/strict-runner.ts';
import { git } from '../product/git.ts';
import type { Job, JobResult } from './jobs.ts';

interface Exec {
  worktreeAt(repo: string, sha: string): { dir: string; remove(): void };
  patchOf(dir: string, sha: string): { bytes: Buffer; digest: string };
  patchFiles(dir: string, bytes: Buffer): { files?: string[]; special?: string | null; error?: string };
  verifySealedPatch(o: object): object;
}

/** Looks at the sandbox from inside, without Node's own permission model, so that what it reports is the sandbox's doing. */
const PROBE = `
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { connect } from 'node:net';
const attempt = (f) => { try { f(); return true; } catch { return false; } };
const hostFiles = ['/etc/passwd', '/etc/hostname', '/root', '/home', '/usr/bin/git', '/var', process.argv[2]].filter((p) => existsSync(p));
const report = { environment: Object.keys(process.env).sort(), interfaces: readdirSync('/proc/sys/net/ipv4/conf').filter((n) => !['all', 'default', 'lo'].includes(n)).concat(Object.keys(networkInterfaces()).filter((n) => n !== 'lo')), processes: readdirSync('/proc').filter((n) => /^\\d+$/.test(n)).length, hostFiles, projectWritable: attempt(() => writeFileSync('/project/x', 'x')) };
const socket = connect({ host: '192.0.2.1', port: 9, timeout: 2000 });
const done = (networkError) => { process.stdout.write(JSON.stringify({ ...report, networkError })); process.exit(0); };
socket.on('connect', () => done(null)); socket.on('error', (e) => done(e.code)); socket.on('timeout', () => done('timeout'));
`;

async function run(job: Job, root: string): Promise<JobResult> {
  const load = async <T>(name: string): Promise<T> => (await import(pathToFileURL(join(root, 'scripts/intelligence', name)).href)) as T;
  const strict = await load<StrictRunner>('isolated-command.mjs');
  if (!strict.strictIsolationAvailable()) return { refused: 'isolation-unavailable' };
  const tmp = process.cwd();
  if (job.kind === 'probe') {
    const dir = join(tmp, 'probe');
    mkdirSync(dir);
    writeFileSync(join(dir, 'probe.mjs'), PROBE);
    const r = strict.runStrictCommand([process.execPath, 'probe.mjs', tmp], { root: dir, files: ['probe.mjs'], timeoutMs: 10_000 });
    return r.refused !== undefined ? { refused: r.refused } : { value: JSON.parse(r.stdout.toString('utf8')) };
  }
  const exec = await load<Exec>('controlled-exec.mjs');
  if (job.kind === 'sealed') {
    const { repository: repo, baseSha: startSha, patch, files: publicFiles, kind: _, ...rest } = job;
    return { value: exec.verifySealedPatch({ ...rest, repo, startSha, patch: Buffer.from(patch, 'base64'), publicFiles }) };
  }
  const tree = exec.worktreeAt(job.repository, job.baseSha);
  try {
    const listing: string[][] = [];
    for (const text of job.patches) {
      const bytes = Buffer.from(text, 'base64');
      // Git lists only the new name of a rename or copy, which would hide the file it takes away.
      if (/^(?:rename|copy) (?:from|to) /m.test(bytes.toString('latin1'))) return { refused: 'unsafe-patch' };
      const listed = exec.patchFiles(tree.dir, bytes);
      if (listed.error || listed.special || !listed.files?.length || !listed.files.every((f) => safePath(f) && !/(?:^|\/)\.git(?:\/|$)/i.test(f))) return { refused: 'unsafe-patch' };
      if (git(tree.dir, ['-c', 'core.hooksPath=/dev/null', 'apply', '--index', '--whitespace=nowarn', '-'], { input: bytes }).status !== 0) return { refused: 'patch-does-not-apply' };
      listing.push(listed.files);
    }
    const resultTree = git(tree.dir, ['write-tree']).stdout.toString('utf8').trim();
    if (job.kind === 'combine') {
      const { bytes, digest } = exec.patchOf(tree.dir, job.baseSha);
      return { value: { listed: listing, patch: bytes.toString('base64'), digest, files: exec.patchFiles(tree.dir, bytes).files, resultTree } };
    }
    const r = strict.runStrictCommand(job.argv, { root: tree.dir, files: job.files, timeoutMs: job.timeoutMs });
    if (r.refused !== undefined) return { refused: r.refused };
    return { value: { exitCode: r.exitCode, stdout: r.stdout.toString('base64'), outputSha256: sha256(r.stdout), projectionDigest: r.projectionDigest, resultTree } };
  } finally {
    tree.remove();
  }
}

const chunks: Buffer[] = [];
for await (const c of process.stdin) chunks.push(c as Buffer);
let answer: JobResult;
try {
  answer = await run(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Job, process.argv[2]!);
} catch {
  answer = { refused: 'job-failed' };
}
process.stdout.write(JSON.stringify(answer));
