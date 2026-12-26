/** Turns readbacks into the six outcomes. It has no path from a file check or a synthetic run to a qualified application. */
import { Refusal } from '../../core/refusal.ts';
import { compare } from './compare.ts';
import { STAGES, type Comparison, type Field, type Outcome, type Profile, type Readback, type ReceiverPin, type Source, type Stage } from './contract.ts';

export interface Acceptance { readonly reviewer: string; readonly role: string; readonly application: string; readonly version: string; readonly use: string; readonly decision: 'accept' | 'reject' }
export interface Evidence {
  readonly source: Source;
  readonly use: string;
  /** The application the file is meant for. */
  readonly target: { readonly name: string; readonly version: string };
  readonly writer: string;
  readonly file?: Readback;
  readonly application?: Readback;
  /** What a file written by the application says, read by something other than our writer. */
  readonly returned?: Readback;
  readonly acceptance?: Acceptance;
  readonly mapping?: Readonly<Record<string, string>>;
}
export interface Report {
  readonly stages: Readonly<Record<Stage, Outcome>>;
  readonly qualified: boolean;
  readonly losses: { readonly mandatory: readonly string[]; readonly other: readonly string[] };
  /** Valid content of the file that no comparison above covers. */
  readonly unread: readonly string[];
  readonly comparisons: { readonly file: Comparison | null; readonly application: Comparison | null; readonly returned: Comparison | null };
}
const pass = (why: string): Outcome => ({ state: 'PASS', why }), fail = (why: string): Outcome => ({ state: 'FAIL', why }), notRun = (why: string): Outcome => ({ state: 'NOT_RUN', why });

/** The pin that this run meets exactly, or the reason that none does. */
function pinFor(profile: Profile, r: Readback): ReceiverPin | string {
  const named = profile.receivers.filter((p) => p.name === r.by.name);
  if (!named.length) return `${r.by.name} is not a pinned receiver for ${profile.format}`;
  const pin = named.find((p) => p.version === r.by.version);
  if (!pin) return `${r.by.name} ${r.by.version} is not pinned; known: ${named.map((p) => p.version).join(', ')}`;
  if (pin.build !== null && pin.build !== r.by.build) return `build ${r.by.build ?? 'unknown'} is not the pinned ${pin.build}`;
  for (const [name, v] of Object.entries(pin.plugins)) if (r.by.plugins[name] !== v) return `${name} ${r.by.plugins[name] ?? 'unknown'} is not the pinned ${v}`;
  if (JSON.stringify(pin.frame.axes) !== JSON.stringify(r.frame.axes)) return `the readback uses axes ${r.frame.name}, the pin uses ${pin.frame.name}`;
  return pin;
}
function losses(c: Comparison, needed: readonly Field[]) {
  const text = (f: Field) => c.fields[f].findings.map((x) => `${f}: ${x}`);
  const bad = (f: Field) => c.fields[f].status !== 'kept' && c.fields[f].status !== 'not-in-source';
  return {
    mandatory: needed.filter(bad).flatMap((f) => (c.fields[f].findings.length ? text(f) : [`${f}: not measured`])),
    other: (Object.keys(c.fields) as Field[]).filter((f) => !needed.includes(f)).flatMap(text),
  };
}

export function qualify(profile: Profile, e: Evidence): Report {
  const needed = Object.hasOwn(profile.uses, e.use) ? profile.uses[e.use]! : undefined;
  if (!needed) throw new Refusal('UNKNOWN_USE', `${profile.format} has no use called ${e.use}`);
  const s = Object.fromEntries(STAGES.map((x) => [x, notRun('no evidence')])) as Record<Stage, Outcome>;
  const run = (r: Readback | undefined) => (r ? compare(profile, e.source, r, e.mapping) : null);
  const file = run(e.file), application = run(e.application), returned = run(e.returned);
  if (e.file) {
    if (e.file.evidence !== 'file') throw new Refusal('WRONG_EVIDENCE', 'the file slot takes a readback of the file itself');
    s.produced = pass(`written by ${e.writer}`);
    s.parsed = e.file.problems.length ? fail(e.file.problems.join('; ')) : pass(`read by ${e.file.by.name}; this says nothing about an application`);
  }
  let mandatory: string[] = [], other: string[] = [];
  const fileLoss = file && losses(file, needed);
  if (fileLoss) { mandatory.push(...fileLoss.mandatory.map((x) => `in the file: ${x}`)); other.push(...fileLoss.other.map((x) => `in the file: ${x}`)); }

  const app = e.application;
  const wrong = !app ? 'no run of the application' : app.by.name !== e.target.name || app.by.version !== e.target.version ? `the run was ${app.by.name} ${app.by.version}, not ${e.target.name} ${e.target.version}` : app.evidence !== 'application' ? `the ${app.evidence} readback is not a run of ${app.by.name}` : pinFor(profile, app);
  const real = typeof wrong !== 'string';
  if (!real) s.imported = s.semantics = s.roundTrip = notRun(wrong);
  if (application) {
    const l = losses(application, needed);
    mandatory.push(...l.mandatory.map((x) => `after import: ${x}`)); other.push(...l.other.map((x) => `after import: ${x}`));
    if (real) {
      s.imported = app!.problems.length ? fail(app!.problems.join('; ')) : pass(`${app!.by.name} ${app!.by.version}, ${app!.by.options}`);
      s.semantics = l.mandatory.length ? fail(`${l.mandatory.length} losses that ${e.use} cannot take`) : pass(`every field that ${e.use} needs was kept`);
    }
  }
  if (returned && real) {
    const l = losses(returned, needed);
    mandatory.push(...l.mandatory.map((x) => `after return: ${x}`)); other.push(...l.other.map((x) => `after return: ${x}`));
    // A writer and reader that share a fault agree with each other, so the reader has to be a different one.
    s.roundTrip = e.returned!.by.name === e.writer || e.returned!.by.name === app!.by.name ? notRun(`${e.returned!.by.name} read a file from its own side`)
      : e.returned!.evidence !== 'file' ? notRun('the returned file itself was not read')
      : e.returned!.problems.length ? fail(e.returned!.problems.join('; '))
      : l.mandatory.length || s.semantics.state !== 'PASS' ? fail(l.mandatory.length ? 'the returned file lost something mandatory' : 'the import already failed') : pass(`read back by ${e.returned!.by.name}`);
  }
  const a = e.acceptance;
  if (a) {
    if (a.use !== e.use || a.application !== e.target.name || a.version !== e.target.version) s.accepted = notRun('the decision is about another use, application or version');
    else if (!a.reviewer.trim() || !a.role.trim()) s.accepted = notRun('no named reviewer');
    else if (a.decision === 'reject') s.accepted = fail(`rejected by ${a.role}`);
    else s.accepted = s.semantics.state === 'PASS' ? pass(`accepted by ${a.role} for ${a.use}`) : notRun('nobody can accept a result that was not measured or that failed');
  }
  mandatory = [...new Set(mandatory)]; other = [...new Set(other)];
  return { stages: s, qualified: STAGES.every((x) => s[x].state === 'PASS') && !mandatory.length, losses: { mandatory, other }, unread: e.file?.unread ?? [], comparisons: { file, application, returned } };
}
