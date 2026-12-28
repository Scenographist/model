# Foundation issues: requirement, source, test

What the foundation issues ask for and where it is. Checked on 26 December 2026 against `main` at `26909698`.

- **Done**: there is code, and a test that fails without it.
- **Part**: the gap is named.
- **Owner**: a person has to decide or act.

The owner confirmed on 26 December 2026 that a person reviewed the merged pull requests. What still needs the owner is marked.

## Workspace, product and admission

| Issue | Requirement | Source | Test | State |
| --- | --- | --- | --- | --- |
| #2 | Check and test pass offline after a locked install | `bin/`, `src/net/` | `tests/smoke/network.test.ts` | Done |
| #2 | A missing input is refused, a fixture is marked | `src/cli/` | `tests/smoke/doctor.test.ts` | Done |
| #2 | A launcher on another Node refuses with exit code 2 | `bin/node-version.mjs` | `doctor.test.ts` | Done |
| #2 | No private state or model material is tracked | `src/repo-hygiene.ts` | `repository.test.ts` | Done. By name and a few text patterns only |
| #3 | All 2,681 files, with unknown coverage kept apart | `src/product/inventory.ts` | `tests/product/inventory.test.ts` | Done. Runs only with a product checkout |
| #3 | A comparison never changes the lock | `src/product/lock.ts` | `drift.test.ts` | Done. Same condition |
| #3 | The product is identified by its repository number | `contracts/product-lock.json` | `reader.test.ts` | Part. Git objects do not hold the number, so only commit, tree and origin are checked against the clone |
| #5 | Each class and operation has an expected answer | `src/policy/rules.ts` | `tests/policy/engine.test.ts` | Done |
| #5 | Unknown origin, no isolation, expired rights and other projects are refused | `src/policy/engine.ts` | `engine.test.ts` | Done |
| #5 | Files are quarantined before they are parsed | `src/policy/quarantine.ts`, `src/research/intake.ts` | `quarantine.test.ts`, `tests/research/intake.test.ts` | Done. The command line connects no intake until the owner names the operators |
| #5 | Lost access ends sessions of work, and everything derived from the source goes | `src/policy/engine.ts`, `quarantine.ts` | `engine.test.ts`, `quarantine.test.ts` | Done |
| #5 | One stop ends everything, and only a person restarts it | `src/policy/engine.ts` | `engine.test.ts` | Done |
| #6 | Decisions pass the product's validators | `src/admission/reader.ts` | `tests/admission/admission.test.ts` | Done. Runs only with a product checkout |
| #6 | Each read asks again about expiry, revocation, keys, epoch and stop, and drops what came from a changed source | `src/admission/` | `admission.test.ts` | Done. Runs only with a product checkout |
| #6 | Unsupported kinds are refused by type | `src/admission/contracts.ts` | `admission.test.ts` | Done |
| #6 | A proposal enables no loading or indexing | `src/admission/extension-proposal.ts` | `admission.test.ts` | Done |
| #6 | Terms, conversion, receipts, needs, withdrawal | `src/models/dossier.ts` | `tests/models/dossier.test.ts` | Done. It also names every build that a withdrawal reaches |
| #6 | A checkpoint can be admitted | none | none | Not possible. Admission/v1 has no such subject, and `authorizes` stays `false` |

## Connector

| Issue | Requirement | Source, in `src/cloudflare/` | Test, in `tests/cloudflare/` | State |
| --- | --- | --- | --- | --- |
| #72 | A fake read works and a write without a provider is refused | `architecture/boundary/` | `architecture/boundary/` | Done |
| #72 | A scan finds network code, shared tokens and product imports | `boundary/scan.ts` | `boundary.test.ts` | Done |
| #72 | Where the broker runs | `docs/cloudflare/architecture/host-decision.md` compares machines and stores | none | **Owner** |
| #75 | Expired, revoked and unverified grants are refused, with no other profile in their place | `identity/profile/authority.ts` | `identity/profile/authority.test.ts` | Done |
| #75 | The same alias in two projects never crosses, and a rotated token ends old cursors | `authority.ts` | `authority.test.ts` | Done |
| #75 | `identity.inspect` is an operation | `identity/profile/fragment.ts` | `verification/conformance/inspections.test.ts` | Done. Registered, with expectations by another author. The broker for reads does not serve local operations |
| #82 | Ten pages, two retries, one deadline, and a short list says so | `architecture/transport/` | `transport.test.ts`, `hostile.test.ts` | Done |
| #82 | A lost answer never causes a second write | `transport.ts` | `transport.test.ts` | Done |
| #83 | Sensitive writes need a person, also under another name | `identity/policy/rules.ts` | `identity/policy/policy.test.ts` | Done |
| #83 | One of 100 attempts gets a grant | `policy/engine.ts` | `policy.test.ts`, `planned.test.ts` | Done, inside one process, and on the planner's host too |
| #83 | An approval is good for exactly what was approved | `policy/approvals.ts`, `broker-release/host/` | `policy/binding.test.ts`, `broker-release/planned.test.ts` | Done |
| #83 | No write leaves after its approval has ended | `broker-release/host/`, `changes/hosted/hosted.ts` | `changes/hosted/state.test.ts` | Done |
| #84 | Nothing is sent before the record, and a crash leaves a known unknown | `identity/audit/` | `audit.test.ts`, `crash.test.ts` | Done. A crash while a lost write is settled is covered too |
| #84 | One effect per request, and no project sees another | `audit/ledger.ts` | `audit.test.ts` | Done |
| #84 | A store for more than one process or machine | `audit/journal.ts` | none | Part. `FileJournal` is for one process. The rest depends on #72 |
| #104 | Each operation is documented once, and nothing unsupported looks enabled | `handbook/reference/` | `handbook/reference/reference.test.ts` | Done. Run the generator again after each change of the catalogue |
| #104 | How to add and remove a project | `docs/cloudflare/handbook/runbooks.md` | `handbook/runbooks/` | Done as text, by the runbooks "Install and enroll one project" and "Withdraw access". There is no command that does it |
| #106 | Two projects share a version and nothing else | `architecture/broker-release/` | `integration.test.ts`, `limits.test.ts` | Done |
| #106 | The planner runs on the real policy, ledger and store | `broker-release/host/` | `planned.test.ts` | Done, on a simulated provider |
| #106 | A real client package with evidence of its integrity | none | none | **Owner**. No provider package is installed |

## Whether the tests notice a broken rule

On 28 December 2026 the code of the profile, policy, ledger, transport, server and broker host was damaged in 240 places, picked at random out of 2,611. Each time one comparison was turned around, or one check was left out.

| | Places |
| --- | --- |
| Noticed by the tests of that day | 194 |
| Noticed since by the tests named `guards.test.ts` and two tests next to them | 29 |
| Not noticed | 17 |

No damage means a fault in the code: the code was right, and nobody would have seen it break. The gaps that mattered most were that a sensitive answer is never kept for a second caller, that recovery evidence must still hold before anybody is asked to approve a destructive plan, that records and plans must both be on disk, and that two names for one resource are refused.

The 17 are a second check behind another one, the two command lines that write contracts, and the wording or class of an internal error. By reading, none lets a request through that is refused today. That is not proven for each. The other 2,371 places were not tried.

## Decisions that were checked

| Decision | Evidence |
| --- | --- |
| Three exact runtime dependencies ([0002](decisions/0002-runtime-dependencies.md)) | The versions are those of the product's lockfile at the pin. `boundary.test.ts` refuses any other package and any other version |
| No provider package | `boundary.test.ts` reads both manifests |
| [0001](decisions/0001-workspace.md) says there are no runtime dependencies | Replaced by 0002, and marked there |

No new decision was needed for this.

## Tests that CI skips

CI has no product checkout and no Bubblewrap, so it skips the tests that need them. They pass on Linux with both:

```bash
npm ci --ignore-scripts --prefix /path/to/scenographist
```

```bash
SCENO_PRODUCT_PATH=/path/to/scenographist SCENO_PRODUCT_MODULES=/path/to/scenographist npm test
```

The checkout must be clean and at the pinned commit. Without `SCENO_PRODUCT_MODULES`, 13 tests of geometry and production files fail with `PRODUCT_MODULES_MISSING`. Without Bubblewrap, the policy says `isolation-unavailable` and parses nothing.
