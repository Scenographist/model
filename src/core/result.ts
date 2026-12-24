// The one document every CLI command prints, and the exit code it maps to.

export const CLI_RESULT_SCHEMA = 'sceno.model.cli-result/v1';

export type Status = 'ok' | 'refused' | 'error';
/** `not-used`: real inputs only. `synthetic`: every input was generated. `failed`: the generator broke. */
export type FixtureStatus = 'not-used' | 'synthetic' | 'failed';

export interface Outcome {
  readonly code: string;
  readonly status: Status;
  readonly reason: string | null;
  readonly productSha: string | null;
  readonly fixture: boolean;
  readonly fixtureStatus: FixtureStatus;
  readonly warnings: readonly string[];
  /** Command-specific JSON. */
  readonly data: unknown;
}

export interface CliResult extends Outcome {
  readonly schema: typeof CLI_RESULT_SCHEMA;
  readonly command: string | null;
}

export const EXIT: Readonly<Record<Status, number>> = Object.freeze({ ok: 0, error: 1, refused: 2 });

const BASE = { productSha: null, fixture: false, fixtureStatus: 'not-used', warnings: [], data: null } as const;

export const ok = (extra: Partial<Outcome> = {}): Outcome => ({ ...BASE, code: 'OK', reason: null, ...extra, status: 'ok' });
export const refused = (code: string, reason: string, extra: Partial<Outcome> = {}): Outcome =>
  ({ ...BASE, ...extra, code, reason, status: 'refused' });
export const failed = (reason: string, extra: Partial<Outcome> = {}): Outcome =>
  ({ ...BASE, ...extra, code: 'INTERNAL_ERROR', reason, status: 'error' });
