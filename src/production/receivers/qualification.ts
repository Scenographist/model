/** Prints what each application has shown so far, from recorded runs. `docs/receiver-qualification.md` holds the same tables. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { FORMATS, type Stage, type State } from './contract.ts';
import { PROFILES } from './profiles.ts';

export interface RecordedRun {
  readonly id: string; readonly format: string; readonly use: string; readonly input: { readonly file: string };
  readonly account: { readonly tool: string; readonly version: string };
  readonly result: { readonly stages: Readonly<Record<Stage, State>>; readonly qualified: boolean; readonly mandatory: readonly string[] };
}
/** A pin without a run keeps its row, so that a missing run stays in sight. */
export function qualificationTable(runs: readonly RecordedRun[]): string {
  const rows = FORMATS.flatMap((f) => {
    const p = PROFILES[f];
    if (!p.receivers.length) return [`| ${f} | none approved | – | – | – | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |`];
    return p.receivers.flatMap((r) => {
      const who = `| ${f} | ${r.name} ${r.version} | ${[r.build ?? 'not pinned', ...Object.entries(r.plugins).map(([n, v]) => `${n} ${v}`)].join('<br>')} |`;
      const mine = runs.filter((x) => x.format === f && x.account.tool === r.name && x.account.version === r.version);
      return mine.length ? mine.map((x) => `${who} ${x.input.file} | ${x.use} | ${(['imported', 'semantics', 'roundTrip', 'accepted'] as const).map((s) => x.result.stages[s]).join(' | ')} |`) : [`${who} – | – | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |`];
    });
  });
  return ['| Format | Application | Build and plugins | File | Use | imported | semantics | roundTrip | accepted |', '|---|---|---|---|---|---|---|---|---|', ...rows].join('\n');
}
export const usesTable = (): string => ['| Format | Use | Must keep |', '|---|---|---|', ...FORMATS.flatMap((f) => Object.entries(PROFILES[f].uses).map(([use, fields]) => `| ${f} | ${use} | ${fields.join(', ')} |`))].join('\n');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { runs } = JSON.parse(readFileSync(new URL('../../../docs/evidence/receiver-runs.json', import.meta.url), 'utf8')) as { runs: RecordedRun[] };
  console.log(`${qualificationTable(runs)}\n\n${usesTable()}`);
}
