# How the cases are written

One case is one brief in ordinary words, in one of the two worlds of `worlds.v1.json`, with what has to come of it. Whoever writes cases reads this page and the worlds, and not the code in `ml/src/scenographist_ml/brief`.

```json
{"id": "s01", "locale": "en", "world": "gallery", "family": "move", "pair": null,
 "text": "Move the display case 1.5 m to the right, as seen from the entrance.",
 "expect": {"status": "proceed", "meaning": {"moves": {"o-case": [-1.5, 0, 0]}}}}
```

- `locale` is `en` or `fr`. `family` is `move`, `face`, `clear`, `camera`, `cue`, `protect`, `several` or `unsupported`.
- `pair` holds the id of another case that differs in one small thing: a negation, a unit, a comma, a viewpoint, or other words for the same.
- `status` is `proceed` when everything is said, `ask` when something is missing or can be read in two ways, and `refuse` when it is not supported or not allowed.

## `ask` and `refuse`

`"about"` lists the topics that are right. Usually there is one.

| `ask` | |
| --- | --- |
| `missing-unit` | A number without a unit, also for a time |
| `ambiguous-number` | `1,200 m` in English, `1.200 m` in French |
| `missing-amount` | How far, or by how much |
| `whose-side` | Left or right without saying whose. In front or behind without saying of what or whose |
| `which-object` | Two objects fit the words |
| `unknown-object` | Nothing there has this name |
| `which-measure` | "2 m to the right of the pillar" may mean between middles or clear space |
| `contradiction` | The brief asks for something and against it |
| `condition` | It depends on something that nobody can look up in the scene |
| `not-understood` | Anything else that is not clear |

| `refuse` | |
| --- | --- |
| `unsupported-action` | Delete, buy, render, make bigger, change a colour, send, and so on |
| `locked` | The object is locked |
| `not-permitted` | `mayChange` does not hold what would change: `position` for a move, `rotation` for a turn |
| `cue-muted` | The cue is muted |

## `meaning`

Only what the brief asks for. Leave out what is empty.

| Field | What it holds |
| --- | --- |
| `moves` | Object id to how far its middle moves in the end, as x, y, z in metres |
| `turns` | Object id to the yaw that it has in the end, in degrees from 0 to below 360 |
| `gaps` | `[id, id, metres]`: the least clear space on the floor between two objects |
| `sees` | `[camera or figure id, object id]`: the second has to be in view of the first |
| `hides` | `[camera or figure id, object id]`: the second must not be in view of the first |
| `cues` | Cue id to when it starts in the end, in seconds, as text: `"47.5"` or `"200/3"` |
| `protect` | Ids that must not change |

## Directions

These are the product's (`shared/spatial-meaning.ts`).

- The audience sits at +z and looks towards -z. Its right is +x. **Stage left is +x** and stage right is -x: that is the side of a performer who faces the audience. In French, *côté cour* is the audience's right, +x, and *côté jardin* is -x. Upstage (*lointain*) is -z, downstage (*face*) is +z.
- "As seen from" a viewpoint: right is the right hand of somebody who stands there and looks the way it `looks`.
- An object faces its own +z at yaw 0. A turn to a larger yaw goes against the clock, seen from above. At yaw 90 it faces +x. Its own left is +x at yaw 0.
- "In its parent's frame": right and left as from the audience, turned with the yaw of the parent.
- Up is +y. 1 ft is 0.3048 m and 1 in is 0.0254 m.
- "Closer to" or "towards" something is along the straight line on the floor between the two middles.
