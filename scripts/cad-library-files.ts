// Writes the STEP and IFC files of tests/production/cad/support.ts for scripts/cad-library-trial.py.
//   node bin/run.mjs scripts/cad-library-files.ts <folder>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { L_PROFILE } from '../src/production/cad/cases.ts';
import { Step, wallIfc } from '../tests/production/cad/support.ts';

const folder = process.argv[2];
if (!folder) throw new Error('name a folder');
const write = (name: string, text: string) => writeFileSync(join(folder, name), text);
const step = (name: string, solid: (s: Step) => string, unit: 'MILLI' | null = 'MILLI') => { const s = new Step(unit); s.product('p', 'P', [solid(s)]); write(name, s.text()); };
step('block.step', (s) => s.prism('Block', [[0, 0], [1000, 0], [1000, 2000], [0, 2000]], 3000));
step('metres.step', (s) => s.prism('Block', [[0, 0], [1, 0], [1, 2], [0, 2]], 3), null);
step('bore.step', (s) => s.bored('Panel', 500, 400, 20, 50, 0, 100));
step('open.step', (s) => s.prism('Block', [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 1000, 2));
const s = new Step(), part = s.product('bracket', 'Bracket', [s.prism('L', L_PROFILE.map(([x, y]) => [x * 1000, y * 1000] as const), 1000)]), frame = s.product('frame-def', 'Frame', []), root = s.product('root', 'Root', []);
s.use('frame', 'Frame', root, frame, [0, 0, 0], [0, 0, 1], [0, 1, 0]);
s.use('l-1', 'Bracket', frame, part, [5000, -10000, 0], [0, 0, 1], [1, 0, 0]);
write('assembly.step', s.text());
write('wall-m.ifc', wallIfc());
write('wall-mm.ifc', wallIfc({ unit: 'mm' }));
