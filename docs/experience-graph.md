# Experience graph (#20)

A read-only view of product records as typed entities and edges. It is built for
one scene revision and thrown away. The product keeps the only scene. Nothing
here can write to it, and no graph id is stored anywhere.

```ts
import { projectExperience, loadReaders, compareGraphs } from "../src/scene/graph/index.ts";

const contract = await loadSceneContract(reader);       // pinned product code
const readers = await loadReaders(contract);
const graph = await projectExperience(contract, readers, records, { revisionOf: "live" }); // or a take id
```

`records` holds what the product stores: the scene, takes, reference assertions,
reviews, packages, publications and rehearsals. External readings, sensor
proposals and rights decisions are supplied beside them. The product's own code
at the pin validates and reads each product record.

## What a fact carries

- **Identity:** `project/scene#kind:nativeKey`, made only from product ids. Two
  objects with one label stay two. Equal ids in two projects never meet.
- **Source:** record, record digest and a JSON Pointer. `resolveFact` checks the
  supplied current decisions for the scene and source before reading the value.
  An earlier locator is refused if the record changed or either grant closed.
- **Status:** `valid`, `unresolved` (something it needs is absent), `unsupported`
  (stored but not interpreted) or `withheld` (no right to see it).
- **Provenance:** stored, derived or external. A derived fact names its method and
  inputs.
- **Units, frame, author, grant** and the code that validated it. The product
  commit on the graph is the validator version.

## The fourteen areas

| Area | Mapping | Read from | Known gap |
|---|---|---|---|
| Intent | stored | `shared/authoring-constraints.ts` | free brief text is not linked to objects |
| References | stored | `shared/brief-reference-evidence.ts` | names draft outputs; nothing stored maps those to objects |
| Spatial structure | stored | `shared/lens/experience/saved.ts`, `shared/scene.ts` | which spaces an opening connects |
| Semantic objects | stored | `shared/scene.ts` | |
| Geometry | stored | `shared/scene.ts` | a generated mesh is known only by its box |
| Materials and light | stored | `shared/scene.ts`, `shared/lens/stage/schema.ts` | no photometric output |
| Visitor experience | stored | `shared/lens/experience/saved.ts` | walkability is a geometry question (#24) |
| Environment | external | sun setting in `shared/lens/arch/schema.ts` | no daylight, acoustic or climate record |
| Time | stored | `shared/playback/score48.ts` | |
| Sensors | missing | | no sensor or actuator record; proposals have no physical authority |
| Constraints | derivable | `shared/authoring-constraints.ts` | two rule kinds; no code, safety or access check |
| Simulation | external | `shared/playback/offline-rehearsal.ts` | rehearsals are not stored; no seed or convergence |
| Revisions and approvals | stored | `shared/takes.ts`, `migrations/0007_review.sql` | a decision has no digest, and its reviewer name is only typed in |
| Deliverables | stored | `shared/export/take-publication.ts`, `migrations/0008_exports.sql` | purpose, losses in detail, file digests of unpublished packages |

Every graph lists the gaps that apply to it in `areas`. Settings no area reads,
such as `lens-film` or `sound`, appear as `unsupported` with a digest.

## Change over time

A graph is never patched. `staleReasons` says why one may no longer be used: scene
revision or content, input records or rights, product commit, or registrations.
A review link that expires is enough.

`compareGraphs(before, after)` matches by id and reports:

- renames, changed fields and changed rights;
- **tombstones** for ids the document no longer has, with whatever still points at them;
- **not supplied** for takes, packages and other separate records the later build was
  not given. A missing record is not a deletion;
- derived facts whose inputs changed.

`timeline` gives the revisions over which each identity held the same content.
Changes between supplied revisions are placed at the next supplied one.

## Refused

Invalid scenes (product code and message kept), two documents claiming one
revision, two records with one key, records of another scene, a publication whose
digest does not match, a rehearsal that does not replay, a take that is its own
ancestor, a wrong unit, an unknown graph version, and a closed grant on the
revision itself. A closed grant on another record keeps its place and drops its
content, including file names.

## Limits

- Rights come from the caller. A record without a decision is `unknown`, never
  `granted`. Connecting the policy layer (#6) is still to do.
- An edge states a relation the records hold. It is not a geometry or safety verdict.
- All tests use synthetic scenes. Record shapes for D1 rows are typed here from the
  migrations; no database was read.

## Check and roll back

```bash
SCENO_PRODUCT_PATH=../scenographist npm test -- tests/scene/graph/graph.test.ts
```

To roll back, revert the commit. Only `src/scene/graph`, its tests and this page change.
