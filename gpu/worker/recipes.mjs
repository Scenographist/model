// What a node with this worker may run, in the form of the product's native/agent/recipes.ts.
// One recipe per kind of device, because the product matches a job to a node by that kind.
const entry = 'worker/recipe.mjs', runtime = 'node', version = '1';

export const CPU_RECIPES = [
  { id: 'native.light', version, entry, runtime, device: 'cpu', inputs: ['scene'], outputs: ['light', 'receipt'] },
];
export const GPU_RECIPES = [
  { id: 'native.rays', version, entry, runtime, device: 'cpu', inputs: ['scene'], outputs: ['hits', 'receipt'] },
  { id: 'native.rays.simulated', version, entry, runtime, device: 'gpu-simulated', inputs: ['scene'], outputs: ['hits', 'receipt'] },
  { id: 'native.rays.gpu', version, entry, runtime, device: 'gpu', enforcedLimits: true, inputs: ['scene'], outputs: ['hits', 'receipt'] },
];
