/**
 * Opens every fixture in the applications that a settings file names, and writes their
 * accounts down. docs/receiver-qualification.md says how to install them.
 *
 *   node tests/production/receivers/apps/run.ts <settings.json> <work folder> <out.json>
 *
 * settings: { "blender-5.3.1": [command…], "blender-4.0.2": […], "godot": […], "freecad": […], "parsers": […], "dmxSource": <clone>, "only": [run ids]? }
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DMX_BUILD, RUNS, inputBytes, judge, summary, type App, type Run } from './runs.ts';
import { writeFiles } from './write-files.ts';

const here = fileURLToPath(new URL('.', import.meta.url)), [settingsFile, folder, out] = process.argv.slice(2);
if (!settingsFile || !folder || !out) throw new Error('usage: run.ts <settings.json> <work folder> <out.json>');
const set = JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<App | 'parsers', string[]> & { dmxSource: string; only?: string[] }, work = resolve(folder);
if (existsSync(work)) throw new Error(`${work} exists; give a new folder`);
mkdirSync(work, { recursive: true });
writeFiles(join(work, 'files'));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
function call(command: readonly string[], args: readonly string[], env: Record<string, string> = {}): void {
  const r = spawnSync(command[0]!, [...command.slice(1), ...args], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...env }, encoding: 'utf8', timeout: 180_000 });
  if (r.status !== 0) throw new Error(`${command[0]} ended with ${r.status ?? r.signal}\n${`${r.stdout}\n${r.stderr}`.slice(-2000)}`);
}
function dmxZip(): { zip: string; build: string } {
  const git = (...a: string[]) => spawnSync('git', ['-C', set.dmxSource, ...a], { encoding: 'utf8' }).stdout.trim(), zip = join(work, 'dmx.zip'), build = git('rev-parse', 'HEAD');
  if (build !== DMX_BUILD) throw new Error(`the BlenderDMX clone is not at ${DMX_BUILD}`);
  call(['git'], ['-C', set.dmxSource, 'archive', '--format=zip', '-o', zip, build]);
  return { zip, build };
}
let packed: { zip: string; build: string } | null = null;
const accounts = new Map<string, unknown>();
function open(r: Run): { account: unknown; returned: Buffer | null; beside: string[] } {
  const input = join(work, 'files', r.input), account = join(work, `${r.id}.json`), home = join(work, `${r.id}-returned`), again = r.again ? join(home, r.again) : null;
  if (again) mkdirSync(home);
  if (r.app === 'godot') {
    const project = join(work, r.id), [side] = r.input.split('/');
    mkdirSync(project); writeFileSync(join(project, 'project.godot'), 'config_version=5\n');
    for (const f of ['scene.glb', 'oak.png']) copyFileSync(join(work, 'files', side!, f), join(project, f));
    copyFileSync(join(here, 'godot_dump.gd'), join(project, 'dump.gd'));
    call(set.godot, ['--headless', '--path', project, '--import']);
    call(set.godot, ['--headless', '--path', project, '-s', 'dump.gd', '--', account, 'res://scene.glb']);
  } else if (r.app === 'freecad') {
    const home = join(work, 'freecad-home'); mkdirSync(home, { recursive: true });
    call(set.freecad, [join(here, 'freecad_dump.py')], { FC_IN: input, FC_OUT: account, ...(again ? { FC_AGAIN: again } : {}), HOME: home, QT_QPA_PLATFORM: 'offscreen' });
  } else if (r.app === 'dmx') {
    // One import serves the rig and its fixture type. Each file gets an empty user folder: the extension remembers profiles.
    if (!accounts.has(r.input)) {
      packed ??= dmxZip();
      const env: Record<string, string> = { BLENDER_USER_RESOURCES: join(work, `user-${r.id}`) }; mkdirSync(join(work, `user-${r.id}`));
      call(set['blender-5.3.1'], [join(here, 'dmx_dump.py'), '--', 'install', packed.zip], env);
      call(set['blender-5.3.1'], [join(here, 'dmx_dump.py'), '--', input, account], env);
      accounts.set(r.input, { ...JSON.parse(readFileSync(account, 'utf8')), build: packed.build });
    }
    return { account: accounts.get(r.input), returned: null, beside: [] };
  } else call(set[r.app], [join(here, 'blender_dump.py'), '--', input, account, ...(again ? [again] : [])]);
  return { account: JSON.parse(readFileSync(account, 'utf8')), returned: again ? readFileSync(again) : null, beside: again ? (readdirSync(home, { recursive: true }) as string[]).filter((f) => f !== r.again && statSync(join(home, f)).isFile()).sort() : [] };
}
const runs = RUNS.filter((r) => !set.only || set.only.includes(r.id)).map((r) => {
  const { account, returned, beside } = open(r), result = summary(judge(r, account, returned ?? undefined, beside));
  console.log(r.id, JSON.stringify(result.stages), result.mandatory.length);
  return { id: r.id, app: r.app, format: r.format, use: r.use, input: { file: r.input, sha256: sha(inputBytes(r)) }, account, ...(returned ? { returned: { file: r.again, sha256: sha(returned), base64: returned.toString('base64'), beside } } : {}), result };
});
call(set.parsers, [join(here, 'parsers.py'), join(work, 'files'), join(work, 'parsers.json')]);
writeFileSync(out, `${JSON.stringify({ schema: 'scenographist-receiver-runs/1', system: `${process.platform} ${process.arch}`, runs, parsers: JSON.parse(readFileSync(join(work, 'parsers.json'), 'utf8')) }, null, 1)}\n`);
