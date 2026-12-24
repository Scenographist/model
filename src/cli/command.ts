import type { Outcome } from '../core/result.ts';

export interface CommandContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Repository root; local configuration is read from here. */
  readonly root: string;
}

/**
 * One CLI command. Add `src/cli/commands/<name>.ts` with this as its default
 * export: the CLI finds it by file name, so no shared list has to be edited.
 */
export interface Command {
  readonly summary: string;
  run(args: readonly string[], context: CommandContext): Promise<Outcome>;
}
