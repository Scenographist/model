# Receiver qualification (#29)

Six of the seven formats were opened in the applications that the profiles pin, on 26 December 2026, on Linux without a screen. IFC has no pinned application, and only a parser read it.
**Nothing here is qualified.** Qualification also needs a named person who accepts the result for one use, and nobody has.

The files are the small fixtures of this repository, not exports of the product. `imported` means that the application
at the pinned version opened the file. `semantics` means that every field that the use needs was still there.

## Results

| Format | Application | Build and plugins | File | Use | imported | semantics | roundTrip | accepted |
|---|---|---|---|---|---|---|---|---|
| glb | Blender 4.0.2 | not pinned | good/scene.glb | engine-scene | PASS | PASS | NOT_RUN | NOT_RUN |
| glb | Blender 4.0.2 | not pinned | bad/scene.glb | engine-scene | PASS | FAIL | NOT_RUN | NOT_RUN |
| glb | Blender 5.3.1 | 6dba84d904e6 | good/scene.glb | engine-scene | PASS | PASS | PASS | NOT_RUN |
| glb | Blender 5.3.1 | 6dba84d904e6 | bad/scene.glb | engine-scene | PASS | FAIL | NOT_RUN | NOT_RUN |
| glb | Godot 4.7.2 | not pinned | good/scene.glb | engine-scene | PASS | PASS | NOT_RUN | NOT_RUN |
| glb | Godot 4.7.2 | not pinned | bad/scene.glb | engine-scene | PASS | FAIL | NOT_RUN | NOT_RUN |
| usd | Blender 5.3.1 | 6dba84d904e6 | good/root.usda | timed-previs | PASS | FAIL | FAIL | NOT_RUN |
| usd | Blender 5.3.1 | 6dba84d904e6 | bad/root.usda | timed-previs | PASS | FAIL | NOT_RUN | NOT_RUN |
| usd | Blender 5.3.1 | 6dba84d904e6 | rate/root.usda | timed-previs | PASS | FAIL | NOT_RUN | NOT_RUN |
| ifc | none approved | – | – | – | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| step | FreeCAD 1.1.3 | OCCT 7.9.3 | good/deck.step | build-sheet | PASS | PASS | PASS | NOT_RUN |
| step | FreeCAD 1.1.3 | OCCT 7.9.3 | bad/deck.step | build-sheet | PASS | FAIL | NOT_RUN | NOT_RUN |
| dxf | Blender 4.0.2 | not pinned | good/layout.dxf | layout-reference | PASS | PASS | NOT_RUN | NOT_RUN |
| dxf | Blender 4.0.2 | not pinned | bad/layout.dxf | layout-reference | PASS | PASS | NOT_RUN | NOT_RUN |
| dxf | Blender 4.0.2 | not pinned | good/millimetres.dxf | layout-reference | PASS | FAIL | NOT_RUN | NOT_RUN |
| mvr | BlenderDMX 2.3.2 | 0928495a92a33ff1c4c2a4036d90f0c84669d3e8<br>Blender 5.3.1+6dba84d904e6 | good/flat.mvr | lighting-rig | PASS | PASS | NOT_RUN | NOT_RUN |
| mvr | BlenderDMX 2.3.2 | 0928495a92a33ff1c4c2a4036d90f0c84669d3e8<br>Blender 5.3.1+6dba84d904e6 | good/nested.mvr | lighting-rig | PASS | FAIL | NOT_RUN | NOT_RUN |
| mvr | BlenderDMX 2.3.2 | 0928495a92a33ff1c4c2a4036d90f0c84669d3e8<br>Blender 5.3.1+6dba84d904e6 | bad/flat.mvr | lighting-rig | PASS | FAIL | NOT_RUN | NOT_RUN |
| gdtf | BlenderDMX 2.3.2 | 0928495a92a33ff1c4c2a4036d90f0c84669d3e8<br>Blender 5.3.1+6dba84d904e6 | good/flat.mvr | fixture-definition | PASS | PASS | NOT_RUN | NOT_RUN |
| gdtf | BlenderDMX 2.3.2 | 0928495a92a33ff1c4c2a4036d90f0c84669d3e8<br>Blender 5.3.1+6dba84d904e6 | bad/yoke.mvr | fixture-definition | PASS | FAIL | NOT_RUN | NOT_RUN |

Files in `bad/` have lost one mandatory thing, except the DXF: there the stated unit is wrong. `rate/` holds the USD stage at 25 frames a second.

[receiver-runs.json](evidence/receiver-runs.json) holds what each application reported, the digest of each input and the files that came back.
The tests work out the table from it again.

## What the runs showed

| Application | Finding | What to do |
|---|---|---|
| Blender 4.0.2, DXF | It ignores `$INSUNITS`. A correct file in millimetres arrives 1,000 times too large. A file in metres that claims millimetres arrives right | Write DXF for this receiver in metres |
| Blender 5.3.1, USD | It drops `scenographist:id`, with the default setting that the record shows and with the two other values of `property_import_mode`, tried by hand. Objects can be told apart only by prim name, so every use that needs identity fails | Decide whether the prim name is allowed to be the identity |
| Blender 5.3.1, USD | It leaves the scene at 24 frames a second. A 25 fps take keeps its frame numbers and plays in 1 s instead of 0.96 s. The right time of the 24 fps file is therefore no proof of anything | Set the rate by hand after import, and check it |
| BlenderDMX 2.3.2, MVR in groups | Fixtures land 6.7 m and 7.3 m away, turned by 90°, without their focus points | Send the flat rig, which arrives right |
| BlenderDMX 2.3.2, MVR without its GDTF | It puts its own six-channel LED par in place of each three-channel spot, without stopping. The two then share DMX addresses | Never send an MVR with a missing definition |
| BlenderDMX 2.3.2, GDTF whose mode names a missing geometry | It imports without stopping and re-aims the fixture as if it could not pan | Check the definition before it is sent |
| Blender and Godot, GLB | The second "Chair" is renamed, `Chair.001` and `Chair2` | Match by id, never by name |
| FreeCAD 1.1.3, STEP | Shape, place and volume are kept. The occurrence id is replaced by a number | Do not use this route for a named assembly that needs ids |

The runs also showed that five of our own "good" fixtures were not valid, although our readers took them. The fixtures are repaired. The readers
now refuse or report each of these:

| Fixture | Refused by | Fault |
|---|---|---|
| GLB | Godot | triangles without indices, 8 corners |
| USD | OpenUSD in Blender | a property and a closing brace on one line |
| IFC, STEP | IfcOpenShell for the IFC | no `FILE_DESCRIPTION` and `FILE_NAME`. FreeCAD took the STEP file |
| GDTF | BlenderDMX | no `ShortName` and other required attributes |

## Must keep

| Format | Use | Must keep |
|---|---|---|
| glb | engine-scene | identity, units, placement, dimensions, materials, textures, files |
| glb | engine-collision | identity, units, placement, dimensions |
| glb | animated-scene | identity, units, placement, animation |
| usd | previs | identity, units, placement, dimensions, camera, files |
| usd | timed-previs | identity, units, placement, camera, animation, timing, files |
| usd | look-review | identity, placement, materials, textures |
| ifc | coordination | identity, units, placement, dimensions, classes, openings |
| ifc | massing | units, placement, dimensions |
| step | build-sheet | units, placement, dimensions |
| step | named-assembly | identity, names, hierarchy, units, placement, dimensions |
| dxf | layout-reference | units, placement, dimensions, layers |
| dxf | object-exchange | identity, units, placement, dimensions |
| mvr | lighting-rig | identity, units, placement, focus, patch, files |
| mvr | patch-sheet | identity, patch |
| gdtf | fixture-definition | definition |

## Run it again

| Application | Exact version | Where from |
|---|---|---|
| Blender 5.3.1 | `bpy==5.3.1`, build `6dba84d904e6`, Python 3.13 | PyPI, with the hashes in the product's `scripts/receiving/requirements.lock` |
| Blender 4.0.2 | `4.0.2+dfsg-1ubuntu8` and `python3-numpy` | Ubuntu 24.04. It reports its build as "Unknown", so no build is pinned |
| Godot 4.7.2 | `4.7.2.stable.official.ed1daf0bf` | the official zip, SHA-512 `9aa00f7a…ed54c65`, the same as in the product's record |
| FreeCAD 1.1.3 | `freecad-1.1.3-py311h1922e53_0`, OCCT 7.9.3 | conda-forge, SHA-256 `398c01ba…4af25a` |
| BlenderDMX 2.3.2 | commit `0928495a92a33ff1c4c2a4036d90f0c84669d3e8` | [open-stage/blender-dmx](https://github.com/open-stage/blender-dmx), packed with `git archive` |
| Parsers | IfcOpenShell 0.9.0.post1, usd-core 26.11 | PyPI |

Name them in a settings file:

```json
{ "blender-5.3.1": ["<venv>/bin/python", "-I"], "blender-4.0.2": ["blender", "--background", "--factory-startup", "--python-exit-code", "1", "--python"],
  "godot": ["<godot>"], "freecad": ["<env>/bin/freecadcmd"], "parsers": ["<venv2>/bin/python", "-I"], "dmxSource": "<clone>" }
```

```bash
npm test -- tests/production/receivers/apps.test.ts
```

```bash
SCENO_RECEIVERS=settings.json npm test -- tests/production/receivers/apps.test.ts
```

The first takes a second and needs no application. The second opens everything again, in about 25 s. Two runs gave the same results. Between
them only a time stamp, the order of two USD prims and two random ids of BlenderDMX changed. No test writes the record. A new one is written by
`node tests/production/receivers/apps/run.ts settings.json <new folder> <file>`.

## Still to do by people

| Format | Step |
|---|---|
| IFC | Choose an application and pin its build. IfcOpenShell reads the fixture as we do, wall 2.0 m³ with its opening and 2.4 m³ without, and it is a parser |
| every format | A person who works with the application opens a real product export, checks it for one named use, and records name, role, version and decision |
| MVR | Test with a console or a planning tool. BlenderDMX is a viewer |
| any | Bonsai, Revit, Archicad, AutoCAD, LibreCAD, Unreal, Vectorworks and grandMA3 were never run |

For each of those runs record: application, version and build, operating system, import settings, SHA-256 of the file, what arrived for every field in "Must keep",
and the file that the application writes back.

## Limits

- The accounts come from scripts that ran inside each application. They read its scene, not its screen. How the scene is drawn was not checked.
- For GDTF the geometry names and the digest come from the copy of the file that BlenderDMX keeps. Only the mode and its number of channels come from the fixtures in its scene.
- BlenderDMX does not report its commit. The build in the record is the commit of the clone that the runner packed and installed.
- No application names the layers of a USD stage. `set.usda` counts as arrived because the wall, which only that layer holds, is there.
- `BAR` stands for the group "Bar & clamps", and `P1` and `P2` for the focus points of the fixture. These names are written in the script.
- A fixture with more than one DMX break makes the run fail, because only one is compared.
- Movement in USD was read at every whole frame, not between frames.
- Import settings were the defaults. BlenderDMX was driven without a window, so the step that copies its own profiles was called by the script.
- glTF stores no gate. The 50 mm lens is worked out from the angle that arrived, a 36 mm gate and 16:9.
- Two losses that could be faults of our reader were ruled out by hand: baked keys count as the same movement, and a picture inside a GLB as the same picture. The bytes of that picture were not compared.
- The dates and sizes of the product's own runs, 9 to 23 December 2026, are in the product's `docs/receiving`. They cover real exports.

## Roll back

Revert the commit. The record, this page, `qualification.ts` and `tests/production/receivers/apps` go together.
