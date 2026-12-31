# Development release of a Worker

Takes one built commit of the product to one isolated development Worker, and
says which of eight steps is proven. Uploading a version and sending traffic to
it are two changes with two approvals.

Everything here runs against a made-up Cloudflare. Nothing was ever deployed
with it, and it cannot reach preview or production.

## The steps

```text
prepared ──► build-initiated ──► build-completed ──► version-uploaded
                 (P)                                      (P)
                                                           │
healthy ◄── deployment-observed ◄── traffic-deployed ◄── version-verified
                                          (P)
```

`(P)` changes something at Cloudflare and needs its own plan and approval from
the [change planner](planner.md). The other steps only look.

| Step | Proven by |
| --- | --- |
| `prepared` | The product's identity receipt and preflight report, the stored artifact, the migrations, and what serves now |
| `build-initiated` | Workers Builds lists the run. For a direct upload the build ran outside |
| `build-completed` | That run succeeded, for this commit, with the two approved commands. For a direct upload the artifact's content has the approved digest |
| `version-uploaded` | The version is listed |
| `version-verified` | Artifact, commit, bindings, compatibility date and flags, migration tag and Worker equal the package, and it gets no traffic |
| `traffic-deployed` | The deployment sends 100% to that version |
| `deployment-observed` | That version answers |
| `healthy` | A valid health receipt for this release: every check passed, the page was opened in a browser, and frontend and API belong together |

A release is `ready` for its next step, `waiting`, `held`, `failed` or `done`.
`held` means it took too long: 20 minutes for a build, 5 for a version or
traffic, 10 for health. It can still be looked at again. A release that nobody
can verify stays `held`. It never becomes healthy.

## Two recipes

| Recipe | Plans | Who uploads |
| --- | --- | --- |
| `workers-build` | build, traffic | The build itself, with `npx wrangler versions upload` |
| `direct-upload` | upload, traffic | This adapter |

A release uses one of them. The usual deploy command of a build trigger,
`npx wrangler deploy`, serves traffic at once. So a trigger with any other
command than the two in
[`release.json`](../../../contracts/cloudflare/changes/dev-release/release.json)
is refused with `TRIGGER_SIDE_EFFECT` or `BUILD_COMMAND_NOT_PINNED`. The trigger
is read again right before the build starts. The reviewed digest covers
everything Cloudflare says about it. It must have exactly one plain branch and be
the only trigger of the Worker.

## From the product

These formats belong to the product. `product.ts` reads them, and a test
compares it with the product's own code at the pinned commit.

| Input | Rule here |
| --- | --- |
| Identity receipt | Valid, and of the commit that is released |
| Preflight report | Target `preview`, no error, and `remote: verified` (exit code 0). Only its digest and codes are kept |
| Migrations | The database has exactly those of the commit. The product migrates first and deploys after, so `MIGRATIONS_PENDING` sends you to a separate approval. A new class migration is refused: it needs a full deploy |
| Health receipt | Valid, of this release, and "verified" by the product's own rule. Frontend and API both name this commit |

The product's preflight knows no development target. A development release uses
the configuration of its `preview` target with other resources. The shared
`scenographist-preview` Worker is always refused.

## A release

```text
package: artifactDigest 925fe341… -> f4912d2f…, sourceCommit 11111111… -> 22222222…

prepared             ready    PREPARED
build-initiated      ready    BUILT_OUTSIDE
build-completed      ready    ARTIFACT_CHECKED
build-completed      waiting  UPLOAD_OPENED
version-uploaded     ready    VERSION_UPLOADED
version-verified     ready    STAGED
version-verified     waiting  TRAFFIC_OPENED
traffic-deployed     ready    TRAFFIC_MOVED
deployment-observed  ready    SERVING
healthy              done     VERIFIED
```

In this run the answer to the traffic change was lost. It was found by looking,
and sent once. The receipt
([schema](../../../contracts/cloudflare/changes/dev-release/release-receipt.schema.json))
names the version, the deployment, both product receipts and the ledger entries.
It always says `"evidence": "simulated"`.

A refusal:

```text
Refusal: PREFLIGHT_INCOMPLETE: the preflight did not compare the target
```

## After a lost answer or a crash

The release stores which plan it is about to run before it runs it. Whoever
picks it up asks the ledger about that plan:

- no entry: nothing was sent, and the plan may still run once;
- an open entry: only look, until it is known;
- a closed entry: go on, or ask for a new plan.

A step may be tried three times, each with a new plan and approval. Before a new
try it looks whether the earlier one is there after all. A change without an
answer stays open for 15 minutes, for this release and for every other one of the
same Worker. Only then it counts as not applied.

A call that is repeated after its step has ended gives the outcome of that step
and sends nothing.

## When something is wrong

| Code | Meaning | What to do |
| --- | --- | --- |
| `BUILD_FAILED`, `BUILD_CANCELLED` | The build ended without a version | Read its log at Cloudflare, fix the commit, prepare a new release. For the same commit raise `buildRun` |
| `BUILD_RUNNING`, `BUILD_QUEUED` and `held` | No end after 20 minutes | Look at the build. Do not start another one |
| `BUILD_OTHER_COMMANDS` | The run did not use the approved commands | Find out who changed the trigger |
| `VERSION_MISMATCH` | `fields` names what differs | Nothing serves it. A changed artifact means the build is not reproducible |
| `UNDECLARED_TRAFFIC_CHANGE`, `OTHER_RELEASE`, `SUPERSEDED` | Someone or something else moved traffic | Stop and find out who. Prepare a new release from what serves now |
| `DEPLOYMENT_UNKNOWN` | Traffic or artifact evidence is incomplete, inaccessible or uncertain | Wait for a complete read. The release carries no health receipt and is held if the observation window ends |
| `OUTCOME_UNKNOWN` and `held` | A change was sent, and nobody knows if it landed | Keep looking. The target stays reserved |
| `UNHEALTHY`, `RELEASE_PAIR_INCOMPATIBLE` | The version serves, and it is not good | Going back is its own approved plan (#99) |
| `SERVING_VERSION_UNKNOWN` | What serves now has no known source, or a binding this code cannot read | Deploy a known version by hand first |
| `PROVENANCE_MISSING`, `PROVENANCE_OTHER` | The store has no build record for the artifact, or one of another commit, lockfile or command | Build the commit again and store the record with it |
| `SECRETS_DIFFER` | The newest version has other secrets. Every upload keeps those | Add or remove the secret first, as a change of its own (#98) |
| `ASSETS_DIFFER` | A direct upload keeps the static files of the newest version, and this release has others | Use `workers-build` |
| `NEWEST_CHANGED` | Someone uploaded a version after `prepare`, so other files and secrets would be kept | Prepare again |
| `BUILD_RUN_WRONG`, `BUILD_RUN_TAKEN` | Someone built this commit meanwhile | Prepare again with the next number |
| `HEALTH_UNKNOWN` | No receipt, or not enough proof | Run the product's smoke with the browser step |

## Limits

- Only simulated. Permission names, paths and answers come from the
  documentation and were never tried.
- **Blocks real use:** the artifact digest is compared with the `etag` that
  Cloudflare shows for a version. The simulator uses the digest itself there. As
  long as nobody knows what the real `etag` is computed from, every release stops
  at `prepare` with `SERVING_VERSION_UNKNOWN`, and nothing is sent.
- `workers-build` needs a reproducible build: the digest is approved before
  Workers Builds makes the artifact.
- The version that serves now must say where it came from. A Worker that was
  deployed by hand is refused until that is settled.
- A write that lands more than about 16 minutes late could follow a second,
  separately approved one. Cloudflare offers no key that would prevent it.
- The artifact covers the Worker's modules. That the static files are those of the
  release rests on the build record, and on the build id and asset checks of the
  health receipt at the end.
- Whoever keeps the artifacts attests the build record. Nothing here can check it.
- A binding with any field this code does not know is refused. Real answers may
  have more fields than the simulated ones.
- The variables of a build trigger have their own endpoint, which is not read.
- `npx wrangler versions upload` uses the top level of `wrangler.toml`. If that
  does not give the development bindings, the release ends as `VERSION_MISMATCH`.
- The product's preflight report and health receipt carry no time, and the report
  names no commit. Whoever supplies them vouches for that.
- Seven reads are needed. #86 owns them, and its catalogue entries do not cover
  all of them yet.

## Roll back

Revert the pull request. It has no state, and nothing calls it.
