import type { ProductModules } from './product-modules.ts';

export type StrictResult =
  | { readonly refused: string }
  | { readonly refused?: undefined; readonly exitCode: number; readonly stdout: Buffer; readonly stderr: Buffer; readonly projectionDigest: string };

/** The product's Bubblewrap profile, as exported by scripts/intelligence/isolated-command.mjs. */
export interface StrictRunner {
  strictIsolationAvailable(): boolean;
  runStrictCommand(argv: readonly string[], options: { root: string; files: readonly string[]; timeoutMs: number }): StrictResult;
}

export const loadStrictRunner = (product: ProductModules): Promise<StrictRunner> => product.load<StrictRunner>('scripts/intelligence/isolated-command.mjs');

/** A host with no sandbox. Used to show the refusal; it never runs anything. */
export const NO_ISOLATION: StrictRunner = Object.freeze({
  strictIsolationAvailable: () => false,
  runStrictCommand: () => ({ refused: 'filesystem and network isolation are unavailable' }),
});
