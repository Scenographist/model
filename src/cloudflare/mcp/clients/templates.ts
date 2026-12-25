/** Settings for the real clients, to copy by hand. Nothing here installs them. */
import { Refusal } from '../../../core/refusal.ts';
import { looksSecret } from '../server/text.ts';
import { PROFILES } from '../server/fixtures.ts';
import { SERVER } from './harness.ts';

export interface Launch { readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> }
export const MAIN = 'src/cloudflare/mcp/server/main.ts';
export const launchFor = (profile: string): Launch => checkLaunch({ command: 'node', args: [MAIN, '--profile', profile], env: {} });

/** Accepts only the reviewed start: no shell, no package runner, no extra argument, no variable. */
export function checkLaunch(l: Launch): Launch {
  const e: string[] = [], keys = Object.keys(l);
  if (keys.some((k) => !['command', 'args', 'env'].includes(k))) e.push('only command, args and env are allowed');
  if (l.command !== 'node') e.push('the command must be node');
  if (l.args.length !== 3 || l.args[0] !== MAIN || l.args[1] !== '--profile' || !Object.hasOwn(PROFILES, l.args[2] ?? '')) e.push('the arguments must be the server and one known profile');
  if (Object.keys(l.env).length) e.push('no variables: the server needs none, and a credential must never be here');
  // The problem is named, the value is not repeated.
  if ([l.command, ...l.args, ...Object.values(l.env)].some(looksSecret)) e.push('a value looks like a credential');
  if (e.length) throw new Refusal('CLIENT_LAUNCH', e);
  return l;
}

/** `.mcp.json` for Claude Code, in the root of this repository. */
export const claudeCode = (profile: string): string => `${JSON.stringify({ mcpServers: { [SERVER]: { type: 'stdio', ...launchFor(profile) } } }, null, 2)}\n`;

/** A part of `config.toml` for Codex. Field names as in openai/codex at 69820490. */
export function codex(profile: string): string {
  const l = launchFor(profile), q = (s: string): string => JSON.stringify(s), offered = PROFILES[profile]!.offered.map((n) => n.replaceAll('.', '_'));
  return [
    '# Replace the folder by the one that holds this repository.',
    `[mcp_servers.${SERVER}]`, `command = ${q(l.command)}`, `args = [${l.args.map(q).join(', ')}]`, 'cwd = "/path/to/model"',
    'startup_timeout_sec = 10', 'tool_timeout_sec = 60', 'required = false', `enabled_tools = [${offered.map(q).join(', ')}]`, '',
  ].join('\n');
}
