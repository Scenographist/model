# CAD and BIM fidelity (#28)

`src/production/cad` grades what arrived in a STEP or IFC file against what was
authored. Volume is one line of the grade. Identity, names, classes, solid form,
placement, openings, hierarchy, site and healing are the others.

| Fidelity | Meaning |
|---|---|
| `full` | Every aspect that was checked passes |
| `partial` | A solid arrived and something else was lost |
| `none` | No part arrived as a solid |

No grade says that a receiving application accepts the file, that an engineer
approves it, or that it is fit for fabrication. Every grade states that.

## Reference shapes

| Shape | Expected volume | Also required |
|---|---|---|
| Block | 1 × 2 × 3 = 6 m³ | corners |
| Wall with opening | 4 × 3 × 0.2 − 1 × 2 × 0.2 = **2.0 m³** | `IfcRelVoidsElement` from this opening to this wall |
| Bored plate | 0.5 × 0.4 × 0.02 − π · 0.1² · 0.02 m³ | two cylindrical faces |
| Turned L bracket | 3 m³ | corners after a 90° turn and a move; parent relation |
| Site datum | | (1, 0, 0) lands at 1.0002 · (cos 30°, sin 30°) from the datum |

The right volume with no void relation is `partial`. A fine mesh with the right
volume is `partial` too, because it is not the exact solid.

## Readers

**STEP** (`step.ts`) measures solids from their own surfaces, V = ⅓ ∮ r·n dA, with
closed forms for planes, right cylinders, lines and arcs. It makes no triangles
and refuses other surfaces. It also checks that every edge is used exactly twice, in opposite
directions, and that faces point outwards.

**IFC** (`ifc.ts`) reads swept rectangles and polylines, classes, GlobalIds, void
relations, groups and map conversion. A host loses only the openings that are
related to it.

**Stored runs** (`records.ts`) read results the product recorded with
IfcOpenShell 0.9.0.post1, FreeCAD 1.1.3 (OCCT 7.9.3) and cadquery-ocp 7.9.3.1.1. Any
other version is refused until its record has been checked.

## Observed at product `0c376906`

| Input | Result |
|---|---|
| Wall written with a site datum | `full`: 2.0 m³, `IFCWALL`, void relation present |
| Same wall written **without** a site datum | `partial`: 2.4 m³, two `IFCBUILDINGELEMENTPROXY`, **no void relation**. The window is a second solid inside the wall |
| Build-sheet STEP, platform | `full` in the file |
| The same in the stored FreeCAD 1.1.3 run | `partial`: volumes and bounds pass, part names are lost |
| Nested STEP assembly with a bore | hand values, this reader and stored OCCT 7.9.3 agree within 10⁻¹³ m³ |

The second row is the historical missing-opening case, reproduced with the product's own
writer at the pin. The product labels that export as a proxy, so it is a known limit, not a hidden fault.

```bash
npm test -- tests/production/cad/cad.test.ts
```

```bash
SCENO_PRODUCT_PATH=../scenographist SCENO_PRODUCT_MODULES=.scratch/product-modules npm test -- tests/production/cad/product.test.ts
```

Observed: 9 and 5 tests, all pass. Without a product repository the second file is skipped.
[geometry.md](spatial/geometry.md) explains how to prepare the packages.

## Decision table

Registry metadata read on 24 December 2026. **Nothing here was installed or run in
this repository.** "Stored" means the product recorded a run.

| Option | Version | License | Isolation | Releases, last 12 months | Reads | Speed, memory, numeric loss | Names |
|---|---|---|---|---|---|---|---|
| OCCT through `cadquery-ocp` | stored 7.9.3.1.1; latest 8.0.1.1.0 | Apache-2.0 binding, LGPL-2.1 OCCT | native wheel, about 62 MB; separate Python process | 5 | exact STEP solids, XDE assembly | not measured; stored volumes within 10⁻¹³ m³ | assembly ids kept in the stored run |
| FreeCAD | stored 1.1.3 with OCCT 7.9.3 | not rechecked here | separate application | not checked | exact STEP solids | not measured | solid names **lost** in the stored run |
| `opencascade.js` | 1.1.1 | LGPL-2.1 | WebAssembly, 67 MB unpacked | 0; last release 2020 | exact STEP solids | not measured | not tested |
| `replicad-opencascadejs` | 1.2.1 | LGPL-2.1 | WebAssembly, 49 MB unpacked | 6 | a chosen part of OCCT | not measured | not tested |
| `occt-import-js` | 0.0.23 | LGPL-2.1 | WebAssembly, 12 MB unpacked | 0; last release 2024 | STEP to **meshes only** | not measured | not tested |
| IfcOpenShell | stored 0.9.0.post1, also the latest | LGPL-3.0-or-later | native wheel; separate Python process | 3 | IFC entities and geometry | not measured; stored vertices within 3 × 10⁻¹² m | GlobalIds kept in the stored run |
| `web-ifc` | 0.0.81 | MPL-2.0 | WebAssembly, 26 MB unpacked | 7 | IFC entities, **meshes only** | not measured | not tested |

What this supports:

- **IFC checks:** keep IfcOpenShell in a separate process, as the product's scripts do. It is a parser and kernel, not a receiving application.
- **STEP checks:** `cadquery-ocp` in a separate process. Re-record the fixtures on 8.x before accepting it; the major version changed since the stored run.
- **In the browser:** no recommendation. A mesh-only reader cannot meet an exact-solid requirement.
- **LGPL parts:** keep them in their own process and get a rights review before shipping any binary.

No dependency is added.

## Limits

- Slanted sweeps, turned rectangle profiles, Boolean results, B-spline surfaces, cones and mapped items are reported as unsupported.
- STEP colours, layers and validation properties are not read.
- Healing is graded from a before-and-after record. No healing was run here.
- Speed and memory need a run on approved binaries.

## Roll back

Revert the commit. Nothing outside `src/production/cad`, its tests and this page changes.
