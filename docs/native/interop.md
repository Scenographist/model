# Native reading of exchange files (#231)

`sceno-interop` reads one format: **GLB**, the binary form of glTF 2.0. It is a pilot. `readGlb` of [#29](../receiver-profiles.md) stays the reference, and nothing calls the native reader yet.

**A file that this reader understands is not a file that an application imports.** That needs a run of the application, at its pinned version, and a person who accepts the result.

## Why GLB, and which library

| Format | Reader in this repository | Native library | Now |
|---|---|---|---|
| GLB | `read-glb.ts` | `gltf-json`, Rust | **this pilot** |
| USD | text `.usda` only | OpenUSD, large C++ | later; its licence and size need a review |
| IFC, STEP | subsets of Part 21 text | IfcOpenShell and Open CASCADE, large C++ | later, as a process of their own; the LGPL terms need an owner's decision |
| DXF | faces and layers | several | not slow here, so no reason to move |
| MVR, GDTF | ZIP and XML | none that I would call mature | not slow here |

GLB has large numeric buffers, a small and public specification, recorded runs of three pinned applications, and a product writer to test against. It needs no C++.

`gltf-json` 1.4.1 (MIT OR Apache-2.0, May 2024) gives the structure of the JSON and checks most references. I tried it with damaged files before relying on it:

| What `gltf-json` 1.4.1 or its parent `gltf` 1.4.1 does | What this crate does |
|---|---|
| cuts a reference to 32 bits: number 4294967296 becomes number 0 | one walk over the text refuses such numbers, except in `extras` |
| its check stops the program when a mesh names positions that are not there | looks at those references first |
| `gltf` counts below zero for a stated length under 12 | reads the container itself and does not use `gltf` |
| keeps places as `f32`: 10.1 m is off by 0.4 µm | reads places, turns, sizes and angles once more as `f64` |

I have not reported these to the project; that is a decision for a person.

### STEP and IFC: two mature libraries, tried

`scripts/cad-library-trial.py` lets both read our small files, whole and damaged, each in a process of its own. Nothing of this is part of a program, and no dependency was added. 27 December 2026, from PyPI:

| | Open CASCADE, `cadquery-ocp-novtk` 8.0.1.2.0 | IfcOpenShell 0.9.0.post1 |
|---|---|---|
| Licence, as the package states it | LGPL-2.1 with the Open CASCADE exception; the Python layer Apache-2.0 | LGPL-3.0 or later |
| Size installed | about 410 MB | about 190 MB, and NumPy |
| Load, read a small file, peak memory | 0.7 s, 5 to 12 ms, 307 MB | 0.1 to 0.5 s, 5 to 12 ms, 100 MB |
| Volumes of block, bored plate, assembly in millimetres and metres | as worked out by hand, and as `readStep` | – |
| Volume of the wall with its window | – | 2.0 m³, as by hand and `readIfc` |
| A block without one side | called valid, with 0.8 m³; `readStep` says `open shell` and gives none | – |
| A wall in millimetres in a file without `IfcProject` | – | reads the numbers as they are, 1,000 times too large. IFC names its units there, so our small file is not complete |
| Damaged files | of 124: 89 answers, 25 refused, **8 crashed the process, 2 did not end within 10 s** | of 62: 32 answers, 30 errors, no crash |

What follows:

- **A process of its own is needed,** with limits on time and memory. A damaged file can end Open CASCADE at once.
- **Its word is not enough.** Closedness, unit and volume have to be checked after it.
- **Now nothing is added.** Our readers cover what the product writes. A library pays off for files from other CAD programs, with curved surfaces and many schemas. For that, two decisions are open: whether LGPL code may be shipped, and which real files count as the test. Both belong to a person.
- OpenUSD 26.11 (about 210 MB, Tomorrow Open Source Technology License 1.0) was installed and not tried.
- **This is a parser result.** It says nothing about FreeCAD, Revit or any other application.

## What it gives

Always metres, right-handed, Y up, because glTF has nothing else.

| Read | |
|---|---|
| Nodes | name, product id from `extras`, parent, place in the world, whether the shown scene reaches it |
| Meshes | positions as `f64`, triangles as `u32`, material of each part |
| Surface, if asked | closed or not, holes, defects, and for a solid its volume with a bound for the error (#221) |
| Materials, pictures | names and names of files |
| Cameras, lights, movement | angles, near and far; kind, name, colour, strength, range, cone; translation keys |
| `source` | SHA-256 of the file |

glTF splits a vertex wherever a normal changes. So the surface check counts vertices at exactly one place as one.

| Left out and named in `unread` | Refused |
|---|---|
| skins, morph targets, rotation, scale and weight keys, what happens between STEP and cubic keys, further animations of a node, movement passed on to children, normals, texture coordinates, orthographic cameras, emissive and occlusion textures, how points, lines, strips and fans are joined, optional extensions, the turn of a node that is sheared or mirrored, by itself or by a parent | another version, a required extension other than `KHR_lights_punctual` (so Draco, meshopt and quantization), sparse data, data in another file, a node flattened to nothing, anything beyond ±10 km, data that is not aligned or has a step where none may be, the index that starts a new strip, a movement of a node with a matrix, a camera or light with numbers that cannot be |

Colours and factors of materials are lost as well. No list says so in the answer, because every file has them.

`problems` names what breaks a rule and is still clear: wrong or missing bounds, an extension that is used and not listed, a picture that is nowhere, a scene that names a node twice, `extras` that cannot be read, so that the id is lost.

**Valid files that it still refuses:** a channel without `target.node` (as `KHR_animation_pointer` writes), a texture without `source`, and an accessor without data. `gltf-json` 1.4.1 demands all three. The refusal names the place.

**Where it differs from `readGlb`:** below a mirrored parent, or one that is larger in one direction than in another, `readGlb` still gives the product of the turns, which is not where the axes of the node point. The native reader gives no turn there and says so.

A file in millimetres cannot be told from one in metres by its bytes. Two things show it: the limit of 10 km, and a comparison with the source, which the test does with the profile of #29.

## Use

`glb.read` in [interface.md](interface.md) is the operation. `src/production/receivers/native-glb.ts` has the types, and `readbackOf` turns the answer into the record that `compare` and `qualify` take.

## Threats

| Threat | Answer |
|---|---|
| lengths, counts and offsets that lie | checked against the bytes that are there before memory is asked for |
| a small file that becomes huge | at most 500,000 records, 4,000,000 values, 32 MiB of JSON, 256 MiB in all; one budget of points and triangles for the whole file, and 1,000,000 keys of movement; `readbackOf` counts each copy of a mesh against the 2,000,000 values of `readGlb` |
| a tree with loops, two parents, or 100,000 levels | refused, refused, read without recursion |
| names of files such as `../../etc/passwd` | nothing is ever opened; the name is given back and marked `staysBeside: false` |
| a ZIP that writes outside its folder | GLB is no archive. The ZIP formats MVR and GDTF stay with their TypeScript reader and its tests |
| endless work | the budget of steps of the frame. The dearest question is the volume of one large part that 1,000 meshes share: 200,000,000 steps, 12 s |

There is no sandbox of the operating system around the process. A caller that reads files of strangers should add one, with a limit on memory.

## Evidence

- **By hand:** 19 Rust tests with files that the test writes byte by byte. Every cut of a file is refused, 17 kinds of reference to nothing are refused with 3 wrong numbers each, and 10,000 random changes never stop the reader.
- **Against the reference:** the 8 good and damaged GLB files of #29 give the same objects within 1 nm, and the same verdict for every field of the profile. So does a scene from the product's own GLB writer at the pin.
- **Against applications:** the recorded runs of Blender and Godot in `docs/evidence/receiver-runs.json` opened the very same bytes. Their objects lie within 0.01 mm of the native places. These runs are from #29; I made no new one.
- **After an automated review**, which found 13 faults: three ways for a small file to take minutes, a wrong turn below a mirrored parent, data with a forbidden step, extensions that nobody was told about, lights without their strength. Each has a test, or stands above as a limit. The reviewer's own reader, written in Python from the specification, was run again: 1,500 random valid files with 90,868 places and 53,976 triangles, no difference. So were 300,000 random changes, without a stop. A second automated review found three of the faults again, and three broken versions that no test noticed; there are tests for them now.
- 36 damaged versions of this code, all noticed. The first run left 4 unnoticed, and the tests were made stronger.

I wrote the tests myself, so they are no independent qualification.

## Speed

Xeon 2.80 GHz, one thread, 5 runs each. Native includes starting the program, both transfers and their checksums. `scripts/native-glb-benchmark.ts` makes the files. `readGlb` reads no triangles and checks no surface.

| p50 / p95 | File | Native, data only | Native, with topology | Native, with volume | `readGlb` |
|---|---|---|---|---|---|
| 10,000 faces | 0.2 MB | 7.7 / 8.4 ms | 9.8 / 10.0 | 48 / 49 | 12.4 / 18.1 ms |
| 100,000 faces | 1.8 MB | 41 / 43 | 64 / 65 | 548 / 552 | 92 / 123 |
| 1,000,000 faces | 18.0 MB | 370 / 371 | 636 / 642 | 4,677 / 4,768 | 1,145 / 1,210 |
| 10,000 nodes | 0.7 MB | 56 / 57 | 56 / 57 | 53 / 59 | 307 / 339 |
| 100,000 nodes | 7.7 MB | 487 / 488 | 484 / 531 | 486 / 488 | refuses |

The gain is 2 to 6 times and not more. Without the process, 1,000,000 faces take 119 ms, so two thirds of the time are the transfer. For the files of the product, which have at most 500 objects, `readGlb` is fast enough. The reasons to use the native reader are large scanned or CAD meshes, and the check of their surface.

Peak memory of the whole program for 1,000,000 faces: 77 MB for data only, 123 MB with topology, 166 MB with volume. `readGlb` adds about 490 MB to its process.
