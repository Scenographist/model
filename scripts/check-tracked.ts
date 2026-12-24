import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from '../src/product/git.ts';
import { hygieneProblems, type TrackedFile } from '../src/repo-hygiene.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
// Untracked files count too, so a problem shows before it is committed.
const listed = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr.trim()}`);
const problems: string[] = [];
const files: TrackedFile[] = [];
for (const path of new Set(listed.stdout.toString('utf8').split('\0').filter(Boolean))) {
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (!stat) continue; // covered by the staged copy below
  if (!stat.isFile()) problems.push(`${path}: only regular files may be tracked`);
  else files.push({ path, bytes: readFileSync(join(root, path)) });
}
// A staged copy that differs from the working tree is what a commit would hold.
const changed = git(root, ['diff-files', '-z', '--name-only']).stdout.toString('utf8').split('\0').filter(Boolean);
for (const path of changed) {
  const staged = git(root, ['cat-file', 'blob', `:${path}`], { maxBytes: 256 * 1024 * 1024 });
  if (staged.status === 0) files.push({ path, bytes: staged.stdout });
}
problems.push(...hygieneProblems(files));
if (problems.length) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Tracked files: ${new Set(files.map((f) => f.path)).size} checked, no private state or model material.`);
}
