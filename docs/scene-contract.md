# Scene contract (#8)

`src/scene/contract/` runs the product's own scene validators from the pin. It defines no scene schema.

| Call | Does |
| --- | --- |
| `readScene(value)` | Parses and validates a scene, then freezes a copy |
| `bind(scene, …)` | Ties a batch to scene id, revision and digest |
| `dryRun(scene, envelope)` | Predicts one batch on a copy. It never writes and never rebases |
| `carryMounted(…)` | Lists what moves with a parent, since parents don't transform children |
| `compatibility()` | The generated table in `contracts/scene-compatibility.json` |

- **Coordinates:** metres and degrees, X then Y then Z, Y up, right-handed. Positions are world positions of box centres.
- **Limits, read from the product:** 500 objects, 1,000,000 bytes of scene, 1–1,000 operations, 2,000,000 bytes of request.
- **Digest:** SHA-256 of canonical JSON, equal to the product's own.
- **Refusals** carry a stable code and the HTTP status the product would use. Tests cover stale base, missing parent, locked object, duplicate id, unregistered kind or setting, changed registrations, bad units and CAD edits.

## One rule is repeated

The rule that only a CAD Apply may change authored CAD sits in a private Worker method and can't be called. It is repeated here. If its source at the pin changes, loading fails with `server-rule-drift`.

## Limits

- A prediction can't know the live revision, scene or asset ownership, or provenance the server adds. Each result lists these under `notEvaluated`.
- The fixtures are synthetic and by the same author as the code. They show agreement with the product's validators and nothing about real scenes.

## Rollback

Revert the commit.
