// What the picture of the small theatre needs and its take does not say.
import type { HandoffInput, Look } from '../../../src/production/journey/rehearse.ts';

export const python = process.env.SCENO_BPY_PYTHON ?? '';
export const LOOK: Look = { candela: 900, floor: [0.5, 0.5, 0.5], solids: [0.6, 0.45, 0.3] };
/** Both lights are on from frame 48. The points lie before the crate, where neither light is blocked. */
export const VIEW: HandoffInput['view'] = { frame: 60, points: [[1, 2.2], [2.5, 2.3], [3.5, 2.3]] };
export const drawing = (isolation: 'sandbox' | 'process' = 'process'): NonNullable<HandoffInput['renderer']> => ({ python, isolation, timeoutMs: 60_000, settings: { backend: 'cpu', width: 288, height: 192, samples: 64, seed: 7, bounces: 0, threads: 4, exposure: 1, memoryBytes: 4 * 2 ** 30 } });
