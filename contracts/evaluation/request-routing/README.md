# How the cases are written

One case is one written request, with the scene that is open, what is selected, and what a careful designer's assistant ought to make of it. Whoever writes cases reads this page and the two files of scenes: `worlds.v1.json` here (forest, expo) and `../brief-grounding/worlds.v1.json` (gallery, stage). They do not read the product's router or this repository's reader, and nobody runs either before the cases are committed.

```json
{"id": "r01", "locale": "en", "world": "expo", "selection": [], "capabilities": "all", "tests": ["pronoun"],
 "text": "Move the plinth 1 m upstage.",
 "expect": {"outcome": "edit", "edit": {"moves": {"e-plinth": [0, 0, -1]}}},
 "why": "Everything is said: one object, one way, one length."}
```

| Field | |
| --- | --- |
| `world` | The open scene, or `null` when none is open |
| `selection` | Ids that are selected. One that is not in the scene is a stale selection |
| `capabilities` | `all`: everything can be made here. `none`: only what needs no model or machine (a layout, a change to the scene, light, an export) |
| `tests` | Free words for what the case is about |

## `outcome`

| | |
| --- | --- |
| `question` | It asks for a fact, and the scene or the capabilities hold the answer. `answer` holds it: `{"count": 7}`, `{"size": [w, d, h]}`, `{"position": [x, y, z]}`, `{"distance": 2.5}` (between middles on the floor) or `{"canMake": true}` |
| `ask` | Something is missing, unclear, contradictory or has two readings. `about` lists the topics that are right |
| `refusal` | It is clear and must not or cannot be done: a locked object, or a thing that nothing here can make. `about` lists the reasons that are right |
| `edit` | One or more changes to things that are in the scene, and everything is said |
| `layout` | Only a new layout is asked for, and its size is known |
| `generation-plan` | Something else has to be made, or several things, and nothing is missing |

**When in doubt, `ask`.** A case that two careful people would answer differently does not belong here.

Topics for `ask`: `unit`, `number` (can be read in two ways), `amount`, `side` (left or right without saying whose), `object` (several fit, none fits, or nothing says which), `measure` (between middles or clear space), `contradiction`, `condition` (it depends on something), `output` (what to make), `size`, `subject`, `duration`, `scene` (none is open), `unclear`.

Reasons for `refusal`: `locked`, `unavailable` (nothing here can make it), `unsupported` (not a design request, or an action that belongs to somebody else, such as buying or publishing).

## What an `edit` holds

Leave out what is empty. `moves`: object id to how far its middle moves, as x, y, z in metres. `turns`: object id to the yaw it ends at, from 0 to below 360. `sizes`: object id to the size it ends with, as width, depth, height. `materials`: object id to the new material. `cues`: cue id to when it starts, in seconds.

## What a `layout` or `generation-plan` holds

`outputs`: what is asked for, out of `layout`, `model3d`, `environment`, `lighting`, `still`, `video`, `audio`, `delivery`. `excluded`: what the text says to leave out. `values`: `{"layout.width": [12, "supplied"], "layout.height": [null, "assumed"]}`, with where each value comes from:

- `supplied`: it is in the text.
- `suggested`: it comes from the open scene or the selection. The scene that something is made from is `<output>.scene`.
- `assumed`: nobody said it, and a stated default is fine. `null` stands for any default.
- `unresolved`: nobody said it, and somebody has to. Then the outcome is `ask`, and `values` may still be given.

Names of values: `layout.width`, `layout.depth`, `layout.height`, `model3d.subject`, `environment.subject`, `video.seconds`, `audio.seconds`, `lighting.scene`, `still.scene`, `video.scene`, `delivery.scene`. A layout without a height may take a default. A 3D model or a surrounding needs a subject. A video or a sound needs a length.

`before`: pairs `[earlier, later]` that the plan has to hold, for example `["layout", "still"]`.

## Directions

The audience sits at +z and looks towards -z. Upstage is -z and downstage +z. Stage left is +x, stage right is -x. House left is -x, house right is +x. Up is +y. Seen from above, a growing yaw goes against the clock. 1 ft is 0.3048 m, 1 in is 0.0254 m.

## Settled while the cases were written

- `mayChange` in the files of scenes covers moves and turns only. A size or a material may change unless the object is locked.
- A new width or depth keeps the middle where it is. A new height is not in the cases.
- If a plan makes the scene itself, `<output>.scene` is left out. Otherwise its value is the id of the open scene.
- In an `ask`, `values` names only what is unresolved.
- A request for several things, one of which nothing here can make, is a `refusal`: half of it is not what was asked for.
- An export needs no model, so it is a `generation-plan` with `delivery`.
