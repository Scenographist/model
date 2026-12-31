# Connector boundary (#72)

Status: offline boundary implemented. The owner selected the sandbox host shape.
The machine, account and operating decisions remain open (see [Host decision](#host-decision)).

The connector has one core and two thin ways in: an MCP adapter for agents and a
library for applications. The third integration, ChatGPT's, stays outside: a
person uses it for research, and it never reaches the core. Agents and
applications send an envelope to a `BrokerPort`. Only the broker decides, and only a future host
outside this repository may ever hold a credential or reach Cloudflare.

```
 agent ── stdio MCP adapter ──┐
                              ├─► BrokerPort.call(envelope, session, signal) ─► core ─► [separate sandbox host: commissioning pending] ─► Cloudflare
 application ── library ──────┘        ▲
                                       └ session: issued by the host, never by a model
 operator ── ChatGPT integration ─► its own provider session. Research only. No path to the core.

 this repository: contracts, fakes, fixtures, scans. No credential, no socket.
 product repository: deployment tools and the scene MCP service. Not touched.
```

## Use it

```ts
import { FakeBroker, SessionIssuer } from './src/cloudflare/architecture/boundary/index.ts';

const issuer = new SessionIssuer(clock);          // stays with the host
const broker = new FakeBroker({ clock, holds: issuer.holds, operations, audit });
const result = await broker.call(envelope, issuer.issue(facts), signal);
```

- The envelope is `{ tool, input }` and nothing else. `tool` and `input` come
  from the catalogue (#73). It has no field for an account, an address, an
  approval or a role.
- A session is accepted only from the broker's own issuer. A copy with the same
  fields is not a session.
- `call` resolves with a result, also for a denial or an input that is not valid
  (`denied` with the code `INVALID`). It rejects with a `Refusal` only if there is
  no request id to answer: a UUID in lower case.
- The fake refuses fields that the operation does not list. It does not check the
  values. `resolveCall` of the catalogue (#73) does both.
- A denied call does not say why or whether the target exists. The trace does.
- If the audit record cannot be written, there is no answer.

A success and a refusal, from
[`trace.v1.json`](../../../contracts/cloudflare/architecture/boundary/trace.v1.json):

| Call | Result | Trace | Sent out |
| --- | --- | --- | --- |
| `worker.inspect` on a granted Worker | `ok`, warning `simulated` | `allowed`, `granted` | nothing |
| `worker.deploy` | `denied`, `DENIED` | `denied`, `write-without-provider` | nothing |

## Four things that are easy to confuse

| | ChatGPT's hosted Cloudflare integration | Official Cloudflare API MCP server | This broker | Application library |
| --- | --- | --- | --- | --- |
| Who uses it | A person, for research | A supervised operator, for research | Agents, over stdio MCP (#94) | Our own applications |
| What it can do | Search docs and the API description, and execute calls | Run general code against the whole API | Only reviewed operations | The same reviewed operations |
| Whose authority | The signed-in person's | The token it is given | A project's own profile and grants (#75, #83) | The same |
| Audit and approval | Not ours | Not ours | Ours (#84) | Ours |
| Gives local agents a credential or session | No | Must not | No | No |
| May be used for a connector write | No | No | Later, after approval | Later, after approval |

Having the first two available is not permission to use them, and what they
return is not evidence until a person has recorded it.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| Language | TypeScript, erasable syntax | Shared schemas, the official SDK and the product's and this repository's Node tooling are all TypeScript |
| Python | Client only | Useful for notebooks and evaluation. A second core would be a second set of rules |
| Rust | Optional isolated helper | Only for a measured need, as a separate process with a closed interface |
| Cloudflare API MCP | Supervised alternative for research | It runs general code, so it cannot hold to reviewed operations |
| Wrangler or `cf` | Neither inside the core | The product owns Wrangler (locked at 4.171.1) for builds and deployments. A command line takes flags and reads ambient credentials. `cf` can be assessed again when there is a host |
| Terraform or Pulumi | Evidence of who owns a resource | A resource that either manages is changed there, not by this connector. Neither is adopted here |
| Official SDK | Not a dependency yet | `cloudflare` 5.2.0 is in the product's lockfile only because another package needs it. Do not import it from there. A host would pin its own |

## Who owns what

The product was read at `4e14073f4b0c0be226cd02ddb2e8de7794086776`. That is
not the pin of this repository, `0c3769060f444938eb1e9a7a3e7d8a85b444665f`,
which this work does not change.

| Part | Owner | The connector may |
| --- | --- | --- |
| `worker/services/mcp/server.ts`: MCP for scenes | Product | Nothing. It serves users with scene tokens, and connector tools never go there |
| `scripts/deployment/preflight.ts`: `inspect`, `Intent`, `Report` | Product | Read a report as evidence |
| `scripts/deployment/remote.ts`: `verifyRemote` | Product | Read its result. It takes a token and calls the provider, so it is never imported |
| `scripts/deployment/receipt.ts`, `release-evidence.ts` | Product | Read receipts. A receipt with mode `fixture` proves nothing live |
| `scripts/deployment/operate.ts`: deployments | Product | Nothing. The product keeps ownership of deployment |
| `src/net/guard.ts`: blocks sockets here | This repository | Rely on it in tests. It is not a sandbox |
| https://github.com/Scenographist/model/pull/60: policy, admission and sandboxed execution | That pull request | Read. It was still a proposal when this was written |
| `src/cloudflare/`, `contracts/cloudflare/`, `docs/cloudflare/` | Connector issues, one writer each | Own |

## What keeps the boundary

`src/cloudflare/architecture/boundary/scan.ts` reads the syntax of every file.
In `src/cloudflare/`, and in `src/core/`, which it may import, it refuses network and process modules, `fetch` and its
relatives, computed imports and evaluated code, `process.env`, the names of
shared Cloudflare credentials, every package, and imports from `src/product/` or
outside the repository. The compiler resolves each name, so a parameter that is
called `fetch` is fine, and does not hide a use of the real one elsewhere in the file.
A relative import has to name a file that the scan reads, or JSON: Node also runs a
file without an extension, and loads native code. Links are refused.

In the rest of the repository, tests included, and in the manifest, its scripts and
the lockfile, it refuses provider packages, also under another name or from another place. So the offline model cannot import a provider client:
none is installed, and nothing it can reach has network code.

It also refuses runtime dependencies, except the three that
[decision 0002](../../decisions/0002-runtime-dependencies.md) names, each at one version.

An exception needs an entry with a reason in `exceptions.v1.json`. If its file
exists and no longer needs it, the tests fail. The two for the catalogue wait for
#73.

`importsOf(text)` gives the imports of a file, and `null` for each place where the
code gets at something that cannot be named, for the build graph of #106.

The test process also blocks sockets, and the tests check that nothing tried.

**Remaining risk.** The scan finds mistakes. Code that is written to hide, for
example through `constructor.constructor`, needs a reviewer. The socket guard
does not reach child processes or native code. A process that runs as the
person who owns a credential can read it, so the host must be a separate
identity: that is part of the host decision.

## Versions

The core, each adapter and each project profile are released separately.

- The core has a contract version `major.minor`, now `1.0`. A new optional field
  or tool raises the minor version. Anything that an existing caller could
  notice raises the major version.
- An adapter and a profile each name the contract they need. They run with the
  same major version and at least that minor version. `checkCompatible` refuses
  everything else. There are no ranges and no fallback.
- A profile also has a schema version, which the core lists if it can read it.

### Another organization adopts it

1. Install the same package version, checked against its published digest (#106).
2. Create a new profile, token set, audit store, ledger, queue and cache. Copy
   none of them, and point none of them at an existing deployment.
3. Create a new `SessionIssuer`. Sessions, references and continuations of one
   deployment mean nothing in another.
4. Run the offline checks, then the activation checklist of #106.

To leave, revoke the tokens and remove that deployment's stores. No other
deployment is affected, because nothing is shared.

## Host decision

| Option | For | Against |
| --- | --- | --- |
| Separate package or repository | Own identity, release and review. Smallest damage if it goes wrong | One more thing to maintain |
| Product repository, isolated package | Next to the deployment code | Shares its CI, secrets and reviewers with the product |
| This repository | None | Not allowed: it is offline, and `requireHost` refuses it |

The owner accepted option A in [the host decision packet](host-decision.md). It uses a separate package, one process, one sandbox project, and a durable local file journal.

| Field | Value |
| --- | --- |
| Decision | Separate package, one process, local file journal, one sandbox project |
| Decided by | Repository owner, as recorded in #72 |
| Date | 26 December 2026 UTC |
| Public record | [Host decision receipt](https://github.com/Scenographist/model/issues/72#issuecomment-8105892191) |

Commissioning still requires the named machine and account, budget responsibility,
operators and revocation authority, independently protected copies and journal head,
recovery limits and retention. The sandbox host shape is recorded separately from
the [activation checklist](../../../contracts/cloudflare/architecture/broker-release/activation-checklist.v1.json).
An absent host record still makes `requireHost(null)` refuse.

## Roll back

Revert this documentation update to restore the earlier decision packet. The recorded owner decision remains linked in #72, and the offline broker behavior is unchanged by this record.
