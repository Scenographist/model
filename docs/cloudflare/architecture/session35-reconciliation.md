# Cloudflare connector evidence reconciliation

This dated receipt refreshes the evidence for [#62](https://github.com/Scenographist/model/issues/62), [#63](https://github.com/Scenographist/model/issues/63) and [#69](https://github.com/Scenographist/model/issues/69). The Model input is `9118f10a849f75f15d031fad2d3a1064d8cd8256`. The historical Product audit, the supported pin, and observed Product main remain distinct. [Machine receipt and source digests](../../../contracts/cloudflare/architecture/reconciliation/session35.v1.json)

## Boundary and ownership

The Model repository owns TypeScript fixtures, a closed operation catalogue, schemas and logic shared by the library and narrow MCP gateway. Only a separately commissioned host may resolve credentials and send provider requests. Product owns scene identity, deployment preflight, release and receipts. The managed ChatGPT integration and the vendor's general API MCP remain supervised operator research surfaces. The selected initial topology is a separate package, one process, one sandbox project, and a durable local file journal. The machine, account, budget, operator and backup authorities still need an owner decision. [Owner decision record](https://github.com/Scenographist/model/issues/72#issuecomment-8105892191)

| Interface | Version and scope at this review |
| --- | --- |
| Broker core and adapter | Core contract 1.0; the profile and adapter declare compatible versions. Installation and policy bind one project environment. |
| Model provider wire | Fixed HTTP and fake SDK use the same narrow operations and simulated sender. The Model dependency graph has no provider SDK. |
| Product at the supported pin and observed main | Wrangler 4.171.1 is direct. Cloudflare 5.2.0 is a transitive lock entry at both revisions. The package proposal identifies its SDK separately and needs review at the actual host. |
| Authentication and identity | Scoped sessions, resource handles and credential leases. Rotation invalidates old cursors; token health is not proof of permission. |
| Provider evidence | A release needs a reviewed catalogue, exact host installation policy, verified package graph and independent confirmations. Provider callable operations require route and permission observations. |

The supported Product pin is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. The issue's historical Product audit is `4e14073f4b0c0be226cd02ddb2e8de7794086776`. Observed Product main is `a40697ba2f4b3dbf68554070a7067f1f6173d56f`. The receipt records Wrangler and SDK lock integrity alongside exact Product Git text hashes. Product source was read only. [Product's release entry point](https://github.com/Scenographist/scenographist/blob/a40697ba2f4b3dbf68554070a7067f1f6173d56f/scripts/deployment/operate.ts)

## Delivery dependencies

Catalogue [#73](https://github.com/Scenographist/model/issues/73) and transport [#82](https://github.com/Scenographist/model/issues/82) are closed. The typed MCP gateway [#94](https://github.com/Scenographist/model/issues/94) runs in the offline composition and its issue remains open. Identity depends on [#75](https://github.com/Scenographist/model/issues/75), operation policy [#83](https://github.com/Scenographist/model/issues/83), and audit [#84](https://github.com/Scenographist/model/issues/84). Policy and audit are closed. The simulator feeds open conformance [#102](https://github.com/Scenographist/model/issues/102) and qualification [#103](https://github.com/Scenographist/model/issues/103). Reuse those contracts and their exact digests in follow-on sessions.

## Offline acceptance

| Case | Receipt |
| --- | --- |
| #72 boundary | Committed read/denial trace, version refusal, and scan of connector/core imports, known provider packages and shared credential names. [Boundary](boundary.md) |
| #75 identity | Current profile, policy, audit and hosted inspection tests cover expiry, revocation, unverified grants, shared aliases and rotated cursors. The local inspection operation binds each of its three views to existing authority and stays offline. Independent acceptance of the merged registration and host wiring remains open. [Profile guide](../identity/profile.md) · [Inspection registration](https://github.com/Scenographist/model/pull/212) · [Host tests](https://github.com/Scenographist/model/pull/368) |
| #74 simulator | Existing fresh-process determinism and negative controls for cross-project results, unregistered operations, planted canaries and repeated effects passed. Confirm independent acceptance of this main-tree receipt. [Simulator guide](../verification/simulator.md) |
| #106 broker | Existing package integrity, cache and credential separation, approval expiry, rollback and unresolved-write tests passed. Real state reader and sender, selected host rollout, independent package reproduction and the reviewed activation checklist remain pending. [Broker release](broker-release.md) |
| #62 paired trace | Each of three lanes read 6 Aurora and 3 Borealis items in five requests, then refused a foreign target and a foreign cursor before dispatch. Fixed REST and fake SDK used the same library port and the MCP lane used the SDK over the same simulator. Each lane had zero effects. The Worker staged version and deployment and rollback checks are in the existing dev-release suite. |

The 156-file base Cloudflare subtree passed **2,203 tests**, failed none, and skipped one integration-only test that needs all branches. It ran under a loopback-only kernel namespace and the Model network guard. The exact base had nine successful hosted check runs when inspected. `npm run check` and `npm run --silent cli -- doctor --offline --fixture` passed. The doctor's Product revision identifies its synthetic source, separate from the supported Product pin.

To reproduce the base subtree, run `node bin/run-tests.mjs` with the tracked paths matching `tests/cloudflare/**/*.test.ts`. For the new paired test, run `node bin/run-tests.mjs tests/cloudflare/architecture/session35-parity.test.ts`. Existing tests cover generated schema integrity, pagination loops, 429/5xx behavior, approval expiry, redaction, duplicate effect detection and append-only recovery. Run `node bin/run.mjs scripts/assess-stages.ts` for the canonical gate assessment.

Nine repetitions of the existing 1,000-row DNS simulator stream used 10 pages of 100 items each and produced the same trace digest. On Linux x86_64 / AMD EPYC 9V74 with five CPUs available, the local page stream measured p50 15.82 ms, p95 39.41 ms, sampled RSS high-water 123,912 KiB, and zero effects. These are measurements of a single Node process and synthetic transport.

## Phase and review handoff

| Phase | Recorded state | Remaining proof and reviewer |
| --- | --- | --- |
| CF-P1 | Blocked | Authorized sandbox inventory and a separate blind task assessment. The account owner authorizes the scope and an independent reviewer checks identities, relations, denials and tool results. |
| CF-P2 | Blocked | Twenty paired development build, deploy and rollback rehearsals and a separately authorized sandbox run. The release owner and an independent operator verify effects and recovery. |
| CF-P3 | Failed review gate | Independently adjudicated holdout findings by two people and accepted CF-P2 evidence. The security reviewer owns the assessment. |
| CF-P4 | Blocked | Accepted predecessor and supervised rollback and incident drill receipts with approved recovery targets. The release and incident owners review each outcome. |
| CF-P5 | Failed review gate | Reviewed authorized shadow decisions, working kill switch, owner-set budget and expiry and accepted predecessor. The operations owner and an independent reviewer confirm the receipts. |

Keep contracts and tests under the Model boundary. The owner selects the concrete sandbox and durable custody, an independent builder verifies the actual installed artifact, and a separately authorized operator approves any provider activity. Rollback of this evidence refresh removes the receipt and paired test. It leaves the canonical scorecard, hosted Product state and approval policy authoritative. [Gate definitions and denominators](../verification/scorecard.md)
