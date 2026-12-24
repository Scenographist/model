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

## Limits

- No receiving application was run. Stored records are the product's own, made on the dates in their names.
- The readers are small on purpose. GLB: float positions, no skins, matrices or compression; only translation keys. USD: text only, one transform stack, no variants. DXF: faces, not curves or dimension entities, which are reported as unread. MVR: the first DMX break only.
- glTF stores no gate, so a focal length is only comparable at a stated gate width.
- GDTF is graded as a definition. Nothing here says that it matches a real fixture.
- The nested-rig explanation was tested on positions, turns and focus links of one receiver version.

## Roll back

Revert the commit. Only `src/production/receivers`, its tests and this page change.
