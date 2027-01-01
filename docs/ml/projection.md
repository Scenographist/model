# One point on a route, a plan, a section, in the room and in a picture (#444)

A stop is 5 m along a path, a dot on a drawing, a place in the room and a pixel of a photo. Here each of them is a point in a named frame, and named steps carry it from one to the next. It goes on from the [coordinates](dimensions.md), reads only, and nothing calls it yet.

| File in `ml/src/scenographist_ml/dimensions/projection/` | |
| --- | --- |
| `chain.py` | points, steps, turned and mirrored drawings, sections, regions, and the way between two frames |
| `route.py` | a station along a route, and every station of a place |
| `survey.py` | how a drawing lies on the floor, from two controls and at least one checkpoint |
| `view.py` | from the room to a stored pixel, and from a pixel with a depth or a plane to the room |
| `frames.py` | steps from a set of coordinates and from the nodes of a glTF file |

## Rules

- **Each step belongs to its two frames.** A point of another frame is refused, so a parent's transform can't be applied twice. The product's positions are `scene-world`; what is inside a glTF node is `gltf:<node>`.
- **There is one way between two frames.** A second one is refused when the chain is built, because it would be a second answer.
- **A flat drawing says what it dropped.** The metres along its normal stay with the point, and give the place back. Without them the point lies on the plane that was cut. A drawing reaches only as far as it says.
- **One place can be several stations.** A crossing, a way back and a closed walk give all of them, each with the number of the pass. An uncertain point can reach two legs without reaching their shared corner. Each connected station interval keeps its own occurrence. Where one station is needed, two are a refusal.
- **A pixel is a line.** It becomes a place only with a measured depth or a known plane.
- **Each point knows the steps it came through**, with their digests and its largest error after each. When a drawing, survey or camera changes, `stale` names it, and the point has to be computed again.
- **A drawing can be released for named purposes only.** For any other the step is refused.

## Errors

An error here is the largest distance from the true place, as far as the sources state theirs. They add up and are not averaged.

- A survey is as good as its marks between the two controls and gets worse outside of them: 4 control lengths away, a mark that is 2 cm off can mean 14 cm.
- Each corner of a route that is off moves all later stations by up to twice that.
- Camera bounds combine the stated positional radius, yaw and pitch error, and pixel error. Forward projection bounds the perspective divide using the minimum possible depth. Depth and fixed-normal plane intersections propagate the full ray uncertainty and refuse footprints that leave the registered crop or cross depth or angular limits.
- Survey review requires the full reported uncertainty disc to fit a measured outline and stay clear of unobserved or inferred regions. A ray-plane result carries the plane calibration digest as a separate witness and includes its local positional uncertainty with normal held fixed. The depth interval must stay in front of the near plane and within the supported range.

Numbers are `float64`. In a synthetic room with 10,000 points, every point came back within 1e-14 m and 1e-12 px (`report.v1.json`). The tests hold it to 1e-9 m and 1e-6 px. That says how well the arithmetic comes back, and nothing about a real survey.

## Refusals

| Code | When |
| --- | --- |
| `WRONG_FRAME`, `FRAMES_APART`, `TWO_WAYS` | a point of another frame; nothing connects them, as with a photo whose place nobody knows; two answers |
| `SEVERAL_STATIONS`, `OFF_THE_ROUTE` | the route comes past more than once; beside it or beyond its end |
| `OFF_THE_DRAWING` | farther from the cut than the drawing reaches |
| `OUTSIDE_THE_SURVEY`, `REGION_UNOBSERVED` | not in a measured region; in one that was only guessed |
| `CHECKPOINT_MISSING`, `CHECKPOINT_ON_THE_LINE` | nothing that could contradict the controls; it can't tell a mirrored sheet |
| `DEPTH_NEEDED`, `DEPTH_REFUSED`, `PLANE_TOO_FLAT` | a pixel alone; a depth behind the lens; a line that runs along the floor |
| `BEHIND_THE_LENS`, `OUTSIDE_THE_PICTURE` | not in front of the near plane; not in the crop |
| `ROLLED_CAMERA`, `CAMERA_REFUSED`, `SCALE_REFUSED` | turned about its own axis; no camera; no scale, or a node that stretches |
| `TOO_UNCERTAIN`, `PURPOSE_REFUSED` | the answer could be anywhere; not released for this |

A survey with a checkpoint that disagrees gives no step. It is `rejected`, or `mirrored` if the sheet fits when it is turned over, and lists how far off each checkpoint is. Nothing is turned over by itself.

## Run it

```bash
cd ml
uv run --locked pytest tests/dimensions/projection
uv run --locked python -m scenographist_ml.dimensions.projection.report             # prints report.v1.json
uv run --locked python -m scenographist_ml.dimensions.projection.report --overlay   # prints overlay.svg
uv run --locked python -m scenographist_ml.dimensions.projection.report --measure
cd ../native && cargo test --locked -p sceno-scene --test projection
```

The cases in `contracts/experience/dimensions/projection/cases.v1.json` were worked out by hand. The native scene (`sceno-scene`) gives the same places for nested nodes and the same distance in front of a camera. It has no stations, drawings or pixels to compare.

One query takes a station to the room, to a pixel of a scanned plan and to a pixel of a photo, and from there back to the floor. On a shared machine with 4 cores, Python 3.13, one thread, 29 December 2026:

| Queries | p50 | p95 |
| ---: | ---: | ---: |
| 1 | 0.13 ms | 0.16 ms |
| 100 | 13 ms | 30 ms |
| 10,000 | 1.3 s | 1.7 s |

## Limits

- No lens distortion, no rolled camera, no paper that is bent or stretched, no node with three different scales.
- It finds no correspondences, depths or controls. Those come from others (#334, #389).
- The survey follows the product's `venue-calibration.ts` by its text. It was not run against it.
- Everything is synthetic. No drawing, camera or room was measured, and a place that is worked out here is a proposal.

To take it back, revert the commit. Nothing is stored in this form.
