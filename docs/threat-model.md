# Threat model and policy

This covers `src/policy`: what may be read, parsed, shown to a local model, run, written or sent, and who decides. It starts from the product's own `docs/intelligence/threat-model.md` at `0c3769060f444938eb1e9a7a3e7d8a85b444665f`.

Everything is offline. The tests use synthetic files only.

## What is trusted

| Trusted | Not trusted |
| --- | --- |
| Operators in the engine's configuration. Humans can do more than services. | Agents and models. None can be an operator, issue a grant or approve a request. |
| Asset facts that an operator recorded: project, origin, classes, rights | Anything a request says about an asset. A request has no field for it. |
| Product modules at the pin, re-hashed from the commit down | The product working tree, branches, replace refs |
| The Bubblewrap profile, when a probe starts it now | A setting that says isolation exists |

The engine compares identity labels. It does not authenticate anyone: the process that embeds it must know who is calling. That process also decides who may put a file into quarantine: storing needs no decision, reading does.

## Decisions

An allow needs all of these. Anything missing is a denial.

1. No emergency stop. An external switch in any state except `false` counts as engaged.
2. The instruction came from an operator, not from content.
3. A live grant for this principal, project, purpose, operation, and exact tool, path or target. At most 24 hours.
4. A recorded asset in the same project, with known provenance, a class and a clean inspection.
5. Every requirement of the strictest class.

| Class | Read | Parse | Model input | Run tool | Process asset | Write worktree | Send out |
| --- | --- | --- | --- | --- | --- | --- | --- |
| public | yes | isolation | yes | isolation | isolation | yes | synthetic + human |
| internal | yes | isolation | yes | isolation | isolation | yes | no |
| confidential | yes | isolation | no | no | isolation + human | no | no |
| licensed | rights | rights + isolation | no | rights + isolation | rights + isolation | no | no |
| safety-critical | yes | isolation | human | no | isolation + human | human | no |

An asset with several classes, or a batch, gets the strictest result. Training is always denied.

A decision lasts at most five minutes and is checked again at each use. A changed or withdrawn asset, a revoked grant or project, and a stop end it at once. A human approval covers one exact request on the facts as they were, and is spent by it. Any of those events also ends it. Use `consume` for an action that cannot be undone, so that one decision gives one action. An allowed decision names its principal, tool, paths, target and destination, and the classes and origins of its assets. The code that acts on it must compare them, and must start its own sandbox: `recheck` does not probe isolation again.

To the caller, an unknown asset and another project's asset are both `not-visible`. The audit record keeps the difference.

## Threats

| Threat | What stops it | What is left |
| --- | --- | --- |
| Instructions in a brief, OCR, comment, metadata or tool output | Content cannot be an operator. A request marked as coming from content is denied. Text is carried as `untrusted-data` with a fence it cannot close. | The caller has to mark the origin honestly. A model can still be misled in what it writes, so its output is checked, not believed. |
| Archive traversal, links, bombs, nesting | The product's zip and gzip reader, one budget over all nested archives, depth 2 | Formats other than zip and gzip are refused, not read |
| Misleading extension, polyglot, program, macro, script | Content signature must match the extension. Active content is refused. A PNG may hold only pixel data and small fixed-size chunks, and its pixels must inflate to exactly the stated size. | Bytes hidden between zip entries are not reported. Signatures are a filter. The sandbox is the boundary. |
| Model weights or binary pickles as documents | Refused by signature | A format without a known signature is `unsupported-format` or is read as text. An old text pickle counts as text; nothing here loads it. |
| A parser bug | One process per file in the strict sandbox: no network, read-only input, no environment, time limit. Its answer is checked as untrusted input. | A kernel or Bubblewrap flaw |
| Parser memory use | V8 heap cap, 64 MiB expansion budget | The product profile sets no cgroup |
| Access lost while derived data remains | The derived cache purges an entry with its sources, project and parents | Copies made outside the cache |
| Audit log as a leak | Codes and keyed tags only | Whoever holds the key can match a known name |
| Audit log edited | Hash chain | Removing the newest entries, or rewriting the whole log, shows only against a hash kept elsewhere |
| A patch that hides what it changes | Renames and copies are refused. Changed paths come from the trees before and after. | A person still has to read the change |
| A repository that runs a program through a filter, hook or attribute | Jobs work in a private copy of one commit, hashed again, without the source's settings. Writers' worktrees need a repository without such settings, and hooks are switched off. | A person may still run git in that repository by hand |
| Generated code that escapes or reads the answer | Strict sandbox for every run. Scripts and base commit are fixed by a person. Public tests cannot read the sealed script. Its correct output, and what a failed fix printed, are in no receipt. | Candidate code shares a process with the public tests, so only the sealed output and the unchanged runs prove a repair. The sealed script lies in the base commit, so it is not a secret: a fix can recognize its caller and behave only there. The reviewer has to look for that. Each sealed verdict says one bit, and a repeat is refused only until a restart. |
| A job that outlives the process that asked for it | A watcher in a session of its own ends every process of the job and removes its files when the owner is gone. So does the owner itself after each job. | Someone who kills the watcher as well. Then only the kernel's limits are left, and they do not end a job that sleeps |
| Code that exhausts the host | Time, output, heap and data-segment limits | There is no cgroup. As container root the process limit does not hold. |
| A stale or second supervisor | Epochs, one lock, and removal only of a worktree of the same epoch | One host only. A leftover lock needs a person. |
| A forged receipt, review or CI bundle | A packet asks the service that made each record whether it did, and checks that a receipt's own runs show a repair | Whoever embeds this must connect those questions to the real services. `issued` forgets on restart, which blocks. The packet shows which repository the CI ran in and does not judge it. |
| An approval used for something else | It covers one request: place, branch, actor, lease epoch, body, patch, packet and expiry. The broker spends it once. | Only a fake transport exists. A real one must first check that the branch still holds the approved tree. |
| Private text or live references in a draft | Known shapes, looked for with hidden characters removed; text is made inert, and withheld if anything looks private. Binary files block a packet. | Shapes are a filter. Some secrets pass, such as a password made of plain words, so a person reads the draft before approval. A commit ID in free text stays as it is. |
| Dependency, CI or migration changes | Recognized by path, and they block a packet | An unusual file name is only a source change, inside the allowed paths |
| GPU jobs, model acquisition | No operation for them exists, so they are denied | Later issues |

## Limits

| Limit | Value |
| --- | --- |
| Stored file | 12 MiB |
| All waiting files | 1,000 files, 256 MiB |
| Archive entries with folders, all levels | 1,000 |
| Expanded bytes, all levels | 64 MiB |
| Nesting | 2 |
| Expansion ratio | 100 |
| Image pixels | 64 million, and the pixel data counts as expanded bytes |
| Parse time | 10 s |

A caller can lower a limit and cannot raise one. Text, Markdown, CSV, JSON, PNG, zip and gzip are accepted. PDF, Office files, 3D assets and source files are refused until a parser for them is reviewed.

If the sandbox does not start, the verdict is `unavailable`, and the file stays unreadable. There is no fallback parser.

State is in memory. A restart forgets grants, decisions and approvals, which denies. Quarantined bytes left on disk after a crash are unreachable and need deleting by hand.

## Run the tests

```bash
SCENO_PRODUCT_PATH=/path/to/scenographist npm test -- tests/policy/*.test.ts
```

Needs a product clone that contains the pin, and Bubblewrap. Without `SCENO_PRODUCT_PATH` the sandbox tests are reported as skipped. With it and without Bubblewrap they fail.
