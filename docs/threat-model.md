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

The engine compares identity labels. It does not authenticate anyone: the process that embeds it must know who is calling.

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

A decision lasts at most five minutes and is checked again at each use. A changed or withdrawn asset, a revoked grant or project, and a stop end it at once. A human approval covers one exact request and is spent by it.

To the caller, an unknown asset and another project's asset are both `not-visible`. The audit record keeps the difference.

## Threats

| Threat | What stops it | What is left |
| --- | --- | --- |
| Instructions in a brief, OCR, comment, metadata or tool output | Content cannot be an operator. A request marked as coming from content is denied. Text is carried as `untrusted-data` with a fence it cannot close. | The caller has to mark the origin honestly. A model can still be misled in what it writes, so its output is checked, not believed. |
| Archive traversal, links, bombs, nesting | The product's zip and gzip reader, one budget over all nested archives, depth 2 | Formats other than zip and gzip are refused, not read |
| Misleading extension, polyglot, program, macro, script | Content signature must match the extension. Active content is refused. | Signatures are a filter. The sandbox is the boundary. |
| Model weights or pickles as documents | Refused by signature | A format without a known signature is `unsupported-format` or fails as text |
| A parser bug | One process per file in the strict sandbox: no network, read-only input, no environment, time limit. Its answer is checked as untrusted input. | A kernel or Bubblewrap flaw |
| Parser memory use | V8 heap cap, 64 MiB expansion budget | The product profile sets no cgroup |
| Access lost while derived data remains | The derived cache purges an entry with its sources, project and parents | Copies made outside the cache |
| Audit log as a leak | Codes and keyed tags only | Whoever holds the key can match a known name |
| Audit log edited | Hash chain | Removing the newest entries shows only against a hash kept elsewhere |
| Generated patches, dependencies, publication | Path and target grants, human approval | Covered by the execution and review modules |
| GPU jobs, model acquisition | No operation for them exists, so they are denied | Later issues |

## Limits

| Limit | Value |
| --- | --- |
| Stored file | 12 MiB |
| Archive entries, all levels | 1,000 |
| Expanded bytes, all levels | 64 MiB |
| Nesting | 2 |
| Expansion ratio | 100 |
| Image pixels | 64 million |
| Parse time | 10 s |

A caller can lower a limit and cannot raise one. Text, Markdown, CSV, JSON, PNG, zip and gzip are accepted. PDF, Office files, 3D assets and source files are refused until a parser for them is reviewed.

If the sandbox does not start, the verdict is `unavailable`, and the file stays unreadable. There is no fallback parser.

State is in memory. A restart forgets grants, decisions and approvals, which denies. Quarantined bytes left on disk after a crash are unreachable and need deleting by hand.

## Run the tests

```bash
SCENO_PRODUCT_PATH=/path/to/scenographist npm test -- tests/policy/*.test.ts
```

Needs a product clone that contains the pin, and Bubblewrap. Without `SCENO_PRODUCT_PATH` the sandbox tests are reported as skipped. With it and without Bubblewrap they fail.
