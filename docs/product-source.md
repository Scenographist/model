# Product source (#3)

`src/product/` reads one locked product revision from Git objects and says what is in it, what changed and which claims went stale.

```bash
npm run --silent cli -- product status --product ../scenographist
```

```bash
npm run --silent cli -- product inventory --file worker/durable/SceneGraph.ts
```

```bash
npm run --silent cli -- product drift --to <full commit id>
```

## What it guarantees

- **One revision.** `contracts/product-lock.json` names the commit, tree, blob count and the blobs of nine interfaces. A dirty checkout, another HEAD, another origin or any mismatch is refused. A test holds the lock and `src/product/pin.ts` together.
- **Objects only.** Every blob is hashed again before use. No working-tree file is opened, and a missing object is a refusal and not a fetch.
- **No second extractor.** Declarations, imports, routes and test reach come from the product's `scenographist.repo-graph/v1` builder, run from the pin. This module adds spans, signatures and the files outside that graph's roots.
- **Source is not runtime.** Every inventory carries `runtime: not-observed` and `deployed: not-observed`. A binding in `wrangler.toml` is `declared`, and one in an example file is `example`.
- **Incremental equals full.** Facts are reused only for the same path, blob and graph builder. The output is byte-identical.
- **Nothing accepts a new revision.** `drift` prints a proposed lock. A person commits it.

`explainFreshness` returns `current`, `moved`, `recheck` or `stale` for a claim, with the reason and the import chain that carried the change.

## Measured at `0c3769060f444938eb1e9a7a3e7d8a85b444665f`

| Item | Count |
| --- | ---: |
| Tracked files | 2,681 |
| Files with declarations read / metadata only | 1,701 / 980 |
| Source and migration files with a static test link | 756 |
| Analysed, no static test link | 90 |
| Test link unknown | 143 |
| Routes | 227 |
| Test files, of which in a CI lane | 597, 507 |
| Migrations | 35 |

A rehearsal against the previous merge, `5a22e68d8677d8ac1129304f1adac0078b21b623`, reported five differing files, five declarations and one test, and left the lock alone.

## Limits

- A static test link means a test imports the file, directly or not. It doesn't mean that a line ran.
- Computed imports, SQL reached at run time and files without a test lane are listed as unknown.
- `Scenographist-Product-Map.csv` was not supplied, so there is no comparison with it.
- The repository id in the lock comes from issue #3 and was not looked up separately.

## Rollback

Revert the commit. Nothing outside this repository is written.
