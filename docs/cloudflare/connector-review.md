# Review of the connector, 27 and 28 December 2026

**Once more on 28 December,** on the tree with 66 open branches (`ed7ada3c`): 4,100 checks, 0 failed, 70 blocked, in both ways to run. 1,516 checks in the other suites, 0 failed. 2,115 tests, 2,109 passed, 0 failed, 6 skipped. 34 of 34 runbooks as written. The 7 new tests come from the branches. The 70 blocked checks are the same kinds as before: 23 permissions that only the provider can confirm, and 47 operations that the suite cannot drive.

Every part ran three times on 27 December: on the tree with all open branches in the morning (`1a1bebe6`) and in the evening (`1dc84532`), and on main in the evening (`dc25890d`). Everything is simulated: no account, no network, no credential. **Nothing here qualifies the connector for a real account.** It stays switched off.

| Part | Command | Result |
| --- | --- | --- |
| All tests of the connector | `node bin/run-tests.mjs $(git ls-files 'tests/cloudflare/**/*.test.ts')` | 2,102 passed, 0 failed, 6 skipped: 5 need the product and 1 is for a run with every branch |
| Conformance | `node bin/run.mjs scripts/measure-conformance.ts` | 4,100 checks, 0 failed, 70 blocked. The same with stand-ins and with the real policy |
| Other suites: writes, releases, rollback, jobs, plans, optional services | the same | 1,516 checks, 0 failed |
| Runbooks | `node bin/run.mjs scripts/walk-runbooks.ts` | 34 of 34 went as written |

**Main against the open pull requests.** Main alone has 4,097 checks, 0 failed and 67 blocked. The difference is three of each kind, and all of it is the three views of `identity.inspect` ([212](https://github.com/Scenographist/model/pull/212)). No other number changed, and none between morning and evening. [The receipt of the morning](../../contracts/cloudflare/verification/conformance/receipts/2026-12-27-14.json) has the numbers by area.

## By issue

| Issue | Seen | Still open |
| --- | --- | --- |
| [62](https://github.com/Scenographist/model/issues/62) Architecture | The boundary, the versions and the refusal without a host hold | The two issues below it |
| [72](https://github.com/Scenographist/model/issues/72) Boundary and host | The owner chose one process with a local file. `requireHost(null)` still refuses | Machine, account, who pays, who operates and stops it, copies, how long records stay |
| [106](https://github.com/Scenographist/model/issues/106) Package | Lock, digest, no network, separate caches, and an upgrade with waiting work are tested against an imitation of the SDK | A build of the same digest by somebody else, the real SDK, a real reader and sender of state |
| [69](https://github.com/Scenographist/model/issues/69), [74](https://github.com/Scenographist/model/issues/74) Simulator | Two tenants, faults and limits give the same result each time. [322](https://github.com/Scenographist/model/pull/322) replays the whole inventory in one run | The review by a person |
| [102](https://github.com/Scenographist/model/issues/102) Conformance | As above. Defects that were put in on purpose are found | 23 permissions are proposals until the provider confirms them |
| [103](https://github.com/Scenographist/model/issues/103) Phase gates | All five phases are blocked, and no simulated receipt can change that | Real evidence for each phase |
| [70](https://github.com/Scenographist/model/issues/70), [105](https://github.com/Scenographist/model/issues/105) Runbooks | As above, with refusals, rotation, withdrawal and recovery | Somebody who wrote none of it walks through [the form](handbook/walkthrough-form.md) |

One more thing is unknown before any release on a real account: what the `etag` of a Worker version is. The code expects a digest, and refuses otherwise.
