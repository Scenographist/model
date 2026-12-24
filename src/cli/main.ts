import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Refusal } from '../core/refusal.ts';
import { CLI_RESULT_SCHEMA, EXIT, failed, ok, refused, type CliResult, type Outcome } from '../core/result.ts';
import type { Command, CommandContext } from './command.ts';

const COMMANDS = new URL('./commands/', import.meta.url);
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

export const commandNames = (): string[] =>
  readdirSync(COMMANDS).filter((f) => f.endsWith('.ts')).map((f) => f.slice(0, -3)).filter((n) => NAME.test(n)).sort();

async function load(name: string): Promise<Command> {
  const module = (await import(new URL(`${name}.ts`, COMMANDS).href)) as { default: Command };
  return module.default;
}

const isBadArgument = (e: unknown): e is Error =>
  e instanceof Error && String((e as NodeJS.ErrnoException).code ?? '').startsWith('ERR_PARSE_ARGS_');

async function dispatch(name: string | undefined, args: readonly string[], context: CommandContext): Promise<Outcome> {
  if (name === undefined || name === 'help') {
    if (args.length) return refused('BAD_ARGUMENTS', 'help takes no arguments');
    const commands: Record<string, string> = {};
    for (const n of commandNames()) commands[n] = (await load(n)).summary;
    return name === 'help' ? ok({ data: { commands } }) : refused('NO_COMMAND', 'name a command', { data: { commands } });
  }
  if (!NAME.test(name) || !existsSync(new URL(`${name}.ts`, COMMANDS))) return refused('UNKNOWN_COMMAND', 'no such command; run `help` for the list');
  try {
    return await (await load(name)).run(args, context);
  } catch (error) {
    if (error instanceof Refusal) return refused(error.code, error.problems.join('; '));
    if (isBadArgument(error)) return refused('BAD_ARGUMENTS', error.message);
    // The message may hold a local path, so it goes to stderr and not into the result.
    console.error(error);
    return failed(`unexpected ${error instanceof Error ? error.name : 'error'}; see stderr`);
  }
}

/** Runs one command, prints exactly one JSON document and returns the exit code. */
export async function main(
  argv: readonly string[],
  { print = (text: string) => console.log(text), env = process.env, root = fileURLToPath(new URL('../../', import.meta.url)) }:
  { print?: (text: string) => void; env?: CommandContext['env']; root?: string } = {},
): Promise<number> {
  const [name, ...args] = argv;
  const outcome = await dispatch(name, args, { env, root });
  const result: CliResult = { schema: CLI_RESULT_SCHEMA, command: name !== undefined && NAME.test(name) ? name : null, ...outcome };
  print(JSON.stringify(result, null, 2));
  return EXIT[outcome.status];
}
