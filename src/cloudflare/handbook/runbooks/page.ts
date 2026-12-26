import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Handbook } from './contract.ts';
import { PROBES } from './desk.ts';
import { print } from './handbook.ts';

/** Which tool of the connector does what a probe does. Null when there is none. */
export type Tools = Readonly<Record<string, { readonly operation: string | null; readonly note: string }>>;
export const readTools = (): Tools => (JSON.parse(readFileSync('contracts/cloudflare/handbook/runbooks/tools.v1.json', 'utf8')) as { probes: Tools }).probes;
const toolTable = (tools: Tools): string => `## Tools behind the steps

The walkthroughs ask the simulator. This is the tool of the connector that does the same. A dash means that there is none.

| Step | Does | Tool | Note |
|---|---|---|---|
${Object.entries(PROBES).map(([k, p]) => `| ${k} | ${p.says} | ${tools[k]?.operation ? `\`${tools[k].operation}\`` : '-'} | ${tools[k]?.note ?? ''} |`).join('\n')}

`;

/** The parts of the page that do not come from the data. */
const intro = `# Runbooks (CF-H2)

What to do when something happens with the Cloudflare connector. **Nothing here was tried on a real account.** Each runbook was walked through on the simulator, once with a good end and once with a failed recovery.

- An operator takes every step marked **Operator only**. The connector cannot.
- Every change needs its own approval. An answer that is lost is never a reason to send again.
- There are no commands to copy that change something. That is on purpose.

Example of a success: \`deployment-uncertain\` loses the answer to a deployment, reads the state, finds the approved version and ends \`done\` with one change.
Example of a refusal: with other versions in use than in the table below, \`version-downgrade\` ends \`stopped\` before any call.

## Set up a client

No client is connected to a real provider. The server of #94 offers made-up data. A client that starts local MCP servers gets:

\`\`\`json
{ "mcpServers": { "cloudflare-fixture": { "command": "node", "args": ["src/cloudflare/mcp/server/main.ts", "--profile", "fixture-stage"] } } }
\`\`\`

Claude Code reads this from \`.mcp.json\` in the project, and Claude Desktop from its own configuration file with a full path. This page was not tried with either.

## Upgrade a profile in stages

| Stage | Has | Before the next stage |
|---|---|---|
| 1. Fixture | Made-up data, no token | The walkthroughs pass |
| 2. Read-only | One token for one project in development | CF-P1 with real evidence, and a sign-off |
| 3. Development changes | A second token for development only | CF-P2, with a separately approved test in a sandbox |
| 4. Production with a person | Each change approved one at a time | CF-P3 and CF-P4 |

Only stage 1 exists today. To go back a stage, withdraw the token of the higher one.

`, outro = `## Templates

In \`contracts/cloudflare/handbook/runbooks/templates/\`: onboarding, triage, migration, rollback and release note.

## Replay a runbook

Each step with its outcome, on the simulator:

\`\`\`
node bin/run.mjs scripts/walk-runbooks.ts token-rotation
\`\`\`

## Change a runbook

1. Edit \`runbooks.v1.json\`, and write the expected steps in \`walkthroughs.json\` by hand.
2. Print this page again. A test compares it with the data:

\`\`\`
node --disable-warning=ExperimentalWarning src/cloudflare/handbook/runbooks/page.ts
\`\`\`

The check refuses a missing outcome, a step that leads nowhere, a circle, a change without its own approval, a lost answer that is not looked at, a placeholder, an identifier, a private path, a credential name, a command that changes something, an expired handbook and other versions.

It also says when the handbook has expired. The tests use a fixed date, so they stay green after that.

## Limits

- The probes talk to the simulator directly, not through the tools in the table above. The tools for production (#99) were only tried on the simulator.
- The operator's answers in a walkthrough come from a file. Nobody has practised these runbooks.
- **Nobody independent has walked through them.** #105 asks for that before it can close. [walkthrough-form.md](walkthrough-form.md) is the form for that person.

## Roll back

Remove the \`handbook/runbooks\` directories and this file.
`;

export const page = (h: Handbook): string => `${intro}${print(h)}\n${toolTable(readTools())}${outro}`;
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const h = JSON.parse(readFileSync('contracts/cloudflare/handbook/runbooks/runbooks.v1.json', 'utf8')) as Handbook;
  writeFileSync('docs/cloudflare/handbook/runbooks.md', page(h));
  if (Date.now() >= Date.parse(h.expiresAt)) { console.error(`The handbook expired on ${h.expiresAt.slice(0, 10)}. Somebody has to review it.`); process.exitCode = 1; }
}
