# Receiver profiles (#29)

`src/production/receivers` compares what came back from a file or an application with
a frozen source, for seven formats.

## Six outcomes, kept apart

| Outcome | What can fill it |
|---|---|
| produced | the file exists |
| parsed | an independent reader accepts the bytes |
| imported | a recorded run of the named application, at the exact pinned version, build and plugins |
| semantics | that run kept every field the intended use needs |
| roundTrip | a file written back by the application, read by neither our writer nor the application |
| accepted | a named reviewer, for this use, application and version |

Anything without evidence is `NOT_RUN`. A synthetic readback or a file check never
fills `imported`, so neither can qualify an application. A file is `qualified` only when
all six pass and no mandatory field was lost.

## Profiles

R required, O optional, L known to be lost or renamed on this route, – no place in the format.

| Field | GLB | USD | IFC | STEP | DXF | MVR | GDTF |
|---|---|---|---|---|---|---|---|
| identity | R | R | R | O | L | R | R |
| names | L | L | R | L | L | R | R |
| hierarchy | O | O | O | O | – | R | – |
| units, placement | R | R | R | R | R | R | – |
| dimensions | R | R | R | R | R | – | – |
| classes, openings | – | – | R | – | – | – | – |
| layers | – | – | – | – | R | – | – |
| materials | R | L | O | – | – | – | – |
| textures | R | O | – | – | – | – | – |
| lights | O | O | – | – | – | L | O |
| camera | O | R | – | – | – | – | – |
| animation, timing | O | O | – | – | – | – | – |
| focus, patch | – | – | – | – | – | R | – |
| definition | – | – | – | – | – | – | R |
| linked files | R | R | – | – | – | R | – |

Each profile also lists its uses and the fields that each use cannot lose. The same
FreeCAD run passes for a `build-sheet` and fails for a `named-assembly`.

| Format | Pinned receivers | Axes from scene (x, y, z) |
|---|---|---|
| GLB | Blender 4.0.2, Blender 5.3.1 (`6dba84d904e6`), Godot 4.7.2 | file (x, y, z) m; Blender (x, −z, y) m |
| USD | Blender 5.3.1 | file as stated by the stage, here Y up in cm |
| IFC | **none**; IfcOpenShell 0.9.0.post1 is a parser, and no Bonsai build is approved | (x, −z, y) m |
| STEP | FreeCAD 1.1.3 with OCCT 7.9.3 | (x, −z, y) mm; the product's native assembly export uses (x, z, y) |
| DXF | Blender 4.0.2 | (x, −z, y) in the drawing unit |
| MVR, GDTF | BlenderDMX 2.3.2 (`0928495a`) on Blender 5.3.1 | 1000 · (x, −z, y) mm |

Orientation is conjugated with the same axes, C·R·Cᵀ. No conversion is applied to a format it was not declared for.

### What each reader takes

| Format | Specification | Read | Refused | Listed as unread |
|---|---|---|---|---|
| GLB | glTF 2.0 | node tree, float positions, metallic-roughness materials, texture links, perspective cameras, punctual lights, translation keys | node matrices, sparse or packed accessors, every other required extension | skins, rotation, scale and weight keys, optional extensions |
| USD | text `#usda 1.0` | sublayers, unit, up axis, translate / rotateXYZ / scale, cubes, meshes, cameras, sphere lights, time samples | variants, classes, other transform operations, layers whose units differ, binary USD | – |
| IFC | IFC4, ISO 10303-21 text | straight sweeps of rectangles and polylines, voids, groups, map conversion | text that is not Part 21 | other shapes, per part |
| STEP | AP203 and AP214, ISO 10303-21 text | planes, right cylinders, lines, arcs, assemblies | text that is not Part 21 | other surfaces, per part |
| DXF | ASCII group codes | 3DFACE, layers, `$INSUNITS` for in, ft, mm, cm, m | binary DXF | other entities, as a problem |
| MVR | 1.6 (DIN SPEC 15801) | nested groups, fixtures, focus points, patch of the first break | other major versions, encrypted entries, compression other than STORE and DEFLATE | scene objects, supports, trusses, screens, projectors, later breaks |
| GDTF | 1.2 (DIN SPEC 15800) | geometry names, DMX modes and offsets, first beam angle | other major versions | channels repeated by geometry references |

The MVR and GDTF rows were checked against the official text,
[mvrdevelopment/spec](https://github.com/mvrdevelopment/spec) at `098d3791f77f0895bd859adf01864b4826e2006f`.
That check found six faults in the reader, now fixed:

- An address written as `Universe.Address`, such as `1.45`, was dropped without notice (MVR table 51).
- `Offset="None"` was counted as a channel. A beam without an angle lost its default of 25°.
- Trusses, screens and other objects were left out without notice.
- A file without a version, a fixture without a mode, and a layer that is turned were accepted.

The other rows describe this reader's code. They were not checked against the text of those standards.

### Files from outside

`src/production/bounded.ts` holds the limits: 64 MiB a file, 2,000,000 values a file may expand to,
64 USD layers, 256 points an IFC profile, 10,000 STEP occurrences. Beyond them, or when a structure is
not what the format says, the reader refuses with its own code. No record holds a number that is not
finite. Before this, a GLB of a few kilobytes could end the process: it named four billion values and a
step of zero between them.

Never run: Bonsai, Revit, Archicad, AutoCAD, LibreCAD, Unreal, Vectorworks, grandMA3.

## Matching

Objects match by id, or by a mapping the caller states. Labels are never used. A
match through a mapping is still reported as a lost identity.

## Historical cases, reproduced at product `0c376906`

**MVR fixture position.** The product's five nested rigs were written again at the pin
and read independently. All 15 fixtures are right in the file. A receiver that takes each
fixture's local matrix as a world matrix lands them 3.0 to 11.2 m away. Those 15 distances
match the stored BlenderDMX 2.3.2 measurements within 2 µm, and the turn of the four fixtures it does
not re-aim matches within 0.001°. The fault is therefore in how that receiver version handles groups. The
flat export has no groups and is not affected. BlenderDMX itself was not run here.

**IFC opening.** Reproduced in [cad-options.md](cad-options.md): with no site datum, the
wall and opening arrive as two proxies and the void relation is absent.

## Other observations at the pin

| File | Result |
|---|---|
| `scene.glb`, 9 objects | every checked field kept |
| `scene.usda` and four layers | boxes and camera kept; the referenced model files were not supplied, and each is reported |
| `layout.dxf` | shape, place and layers kept; identity and names lost |

```bash
npm test -- tests/production/receivers/receivers.test.ts
```

```bash
SCENO_PRODUCT_PATH=../scenographist SCENO_PRODUCT_MODULES=.scratch/product-modules npm test -- tests/production/receivers/product.test.ts
```

Observed: 16 and 6 tests, all pass.

```bash
npm test -- tests/production/receivers/hostile.test.ts
```

Observed: 16 tests, all pass. They include 3,600 damaged copies, 400 of each of nine good files. Each gives a finite record or a refusal.

## Limits

- No receiving application was run. Stored records are the product's own, made on the dates in their names.
- The damage is random and repeatable. It does not prove that no other file can stop a reader.
- `unread` appears in the report and does not change an outcome. Whether a missing truss matters is for the reviewer.
- The readers are small on purpose. GLB: float positions, no skins, matrices or compression; only translation keys. USD: text only, one transform stack, no variants. DXF: faces, not curves or dimension entities, which are reported as unread. MVR: the first DMX break only.
- glTF stores no gate, so a focal length is only comparable at a stated gate width.
- GDTF is graded as a definition. Nothing here says that it matches a real fixture.
- The nested-rig explanation was tested on positions, turns and focus links of one receiver version.

## Roll back

Revert the commit. Only `src/production/receivers`, `src/production/cad`,
`src/production/bounded.ts`, their tests and this page change.
