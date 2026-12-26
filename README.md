# Scenographist model

Local, offline-first engineering intelligence for Scenographist. This repository holds contracts, adapters and tests. It holds no model weights, no research documents and no product code, and nothing in it can run a real model.

## Start

You need Node 22.18 or a later 22.x release, npm and Git.

```bash
npm ci
```

```bash
npm run check
```

```bash
npm test
```

```bash
npm run --silent cli -- doctor --offline --fixture
```

Only `npm ci` uses the network. `--silent` stops npm from printing its own header before the JSON.

To check a real product repository, clone Scenographist/scenographist somewhere else and pass its path:

```bash
npm run --silent cli -- doctor --offline --product ../scenographist
```

The path can also come from `SCENO_PRODUCT_PATH`, or from an untracked `sceno.local.json`:

```json
{ "schema": "sceno.model.local-config/v1", "productPath": "../scenographist" }
```

## Commands

Every command prints one JSON document, `sceno.model.cli-result/v1`:

| Field | Meaning |
| --- | --- |
| `status` | `ok`, `refused` or `error` |
| `code` | Stable, machine-readable result name |
| `reason` | Why it was refused or failed, otherwise null |
| `productSha` | The commit that was read, otherwise null |
| `fixture`, `fixtureStatus` | Whether the inputs were synthetic |
| `warnings` | Things to know even when the status is `ok` |
| `data` | Command-specific detail |

Exit codes are 0 for `ok`, 2 for `refused` and 1 for an internal error.

To add a command, create `src/cli/commands/<name>.ts` with a `Command` as its default export. There is no list to edit.

## Layout

| Path | Contents |
| --- | --- |
| `bin/` | Plain JavaScript launchers that check the Node version first |
| `src/core/` | Results, refusals, clocks, digests and the closed JSON Schema validator |
| `src/net/` | The in-process network guard |
| `src/product/` | The product pin and read-only access to its Git objects |
| `src/cli/` | The commands |
| `src/policy/`, `src/admission/` | Who may do what with which file, and the product's signed decisions |
| `src/models/`, `src/runtime/` | Model metadata, routing and the gateway. No real model runs |
| `src/index/`, `src/retrieval/`, `src/memory/`, `src/research/` | Finding and citing source, evidence and research |
| `src/orchestration/`, `src/execution/`, `src/review/`, `src/ci/`, `src/assistant/` | Agent work, its sandbox and its review |
| `src/scene/`, `src/spatial/`, `src/production/`, `src/multimodal/` | Scenes, geometry and production files |
| `src/evaluation/`, `src/bench/` | Evaluation and measurements |
| `src/cloudflare/` | The Cloudflare connector. It has its own rules in `docs/cloudflare/` |
| `src/testing/` | Synthetic repositories and test setup |
| `tests/` | Mirrors `src/`; `tests/smoke/` covers the whole workspace |
| `docs/decisions/` | Why things are the way they are |
| [`docs/foundation-traceability.md`](docs/foundation-traceability.md) | Which requirement is met where, and what is open |

See [CONTRIBUTING.md](CONTRIBUTING.md) before starting work.
