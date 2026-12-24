# 0002: Runtime dependencies

Status: proposed, for the owner of the shared manifest (issue #2) to review. Needed by issues #3, #8 and #9.

## Decision

Three exact runtime dependencies, each at the version in the product's lockfile at the pin:

| Package | Why |
| --- | --- |
| `typescript` 5.9.3 | The product's graph builder imports it, and the symbol index binds references with it. It was already a development dependency. |
| `zod` 4.6.7 | The product's scene schemas are Zod objects. |
| `polygon-clipping` 0.15.7 | `shared/scene.ts` imports it for footprint overlap. It brings `robust-predicates` and `splaytree`. |

## Why not copy the schemas

`src/product/loader.ts` runs the product's own modules from pinned Git blobs. A copied schema would be a second contract that drifts. The loader resolves packages from this workspace only, and refuses any package or built-in that the caller did not list.

Install scripts stay off. None of the three opens a network connection.

## Rollback

Remove the packages together with `src/product/loader.ts` and everything that imports it.
