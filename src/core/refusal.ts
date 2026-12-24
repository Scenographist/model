/**
 * An expected, fail-closed "no". `code` is stable and machine-readable; the CLI
 * turns it into status `refused`, exit 2. Anything else thrown is a bug, exit 1.
 */
export class Refusal extends Error {
  readonly code: string;
  readonly problems: readonly string[];

  constructor(code: string, problems: string | readonly string[]) {
    const list = typeof problems === 'string' ? [problems] : [...problems];
    super(`${code}: ${list.join('; ')}`);
    this.name = 'Refusal';
    this.code = code;
    this.problems = list;
  }
}
