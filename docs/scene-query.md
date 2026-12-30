# Scene questions (#25)

Answers questions about one revision of one scene from the experience graph (#20), the
product's own readings of direction and length, and the geometry checks of #24. It reads
only.

```ts
const assistant = await openSceneQuery(contract, workspace, authority, proposer);
assistant.answer({
  principal, projectId, sceneId, revision: { of: "live", number: 7 },
  ask: { text: "Why is the doorway between B and C blocked for a 0.9 m wide body?", locale: "en" },
});
```

`ask` is a sentence or a typed query. Sentences go through a small fixed grammar in
`read.ts`: English, plus a few French forms. An unknown sentence is refused. Lengths can be
written in English, French, Turkish or Arabic. No model is involved.

## Order

1. Reader, project, scene and revision. "No such revision" and "not yours" are one answer.
2. The thing meant, by id (`#plinth-b`) or exact name. Two matches are a question. Similar
   names are not offered.
3. Whose left, which distance, which unit, how wide a body. Missing ones are questions.
4. The computation.

## Questions

| Query | Answer |
|---|---|
| `position`, `dimension`, `distance` | value in metres |
| `relation` | yes, no or level, for a named viewpoint or a world axis |
| `passage` | overall, per opening, and which object is the cause |
| `visibility` | yes, no, partial or unknown, with what is in the way |
| `constraints` | outcome of each authored requirement |
| `affected-cues` | cues reached through tracks, mounted lights and zone entry |
| `compare` | field by field between a take and this revision |
| `deliverables` | which exports, publications and rehearsals came from other content |
| `hierarchy` | parents, children, and what it is mounted on; a mount is not a parent |
| `surface` | stored colour, roughness and metalness, or that none is stored; for a fixture also the colour of its light |
| `lighting` | `aim`: focus, throw and circle of a fixture; `lit-by`: which fixtures point at a thing; `level` is refused |
| `camera` | field of view, and whether a box is in frame, partly in frame, out, or undecided at the edge |
| `asset` | the file named; it is not opened |
| `in-frame` | position with Z up in m or mm, or from another object along the world's or its own axes |
| `cue`, `cue-state` | when a cue fires and what it changes; a track's value at a second |
| `approval`, `conflicts` | standing decisions, and evidence that disagrees |
| `judgement` | always refused: safety, accessibility, egress, compliance |

Every claim has a value, unit, frame, ids, evidence and algorithm. Every answer has its
source revision and digests, contradictions, uncertainty and what makes it invalid.

A drawn plan is compared with the scene before its answers are used: which things are there, their outlines, and
their base and top where the plan states them. A plan that states no height is not contradicted by one.

## What the new facts rest on

- Positions are world positions. A parent does not move its children.
- A beam angle is read as the full angle of a cone from the fixture's centre. The scene stores no
  light output, so "how bright" is refused, and nothing in the way is looked for.
- The lens is a pinhole. The frame is the largest part of the sensor with the chosen aspect. The
  product's own `optics.ts` gives the same angles in the tests.
- `cue-state` runs the product's `sampleTracks` on the timed cues, once from the start. If a cue
  that waits for a visitor or an operator can have changed the value by then, the value is `unknown`.
- When a parent, mount, material or cue exists that the reader may not see, the answer is refused.
  "There is none" would be false.

## Through the assistant

`src/scene/assist` takes a sentence, the gateway (#11) and the retrieval engine (#10).

1. The grammar reads first. If it can, no model is called.
2. Otherwise a model may choose one typed query. It sees the sentence only, never the scene.
3. Every name, id and length in its query must stand in the sentence, with its unit and sign, and every number
   of the sentence must be used. So a margin that was said cannot be dropped. Seconds must be called seconds.
   Left, right, above, below and the like must be the person's own word. A place given by coordinates is
   refused; it needs a typed query. The language is the request's. A viewpoint, measure, axis or eye point that
   it chose is removed, so the scene query asks the person.
4. The scene query computes the answer. The reply says who read the sentence and shows the query.
5. Approved text from retrieval is attached as context. No claim uses it.

Safety questions that the grammar recognises are refused before a model is called.

## Doorways

A scene stores no rooms or doorways, so the host supplies a plan as `PlanEvidence`, bound to
one scene digest. Each opening is checked alone. An object is named as the cause only if the
same check says yes without it.

The plan is compared with the scene first. If an outline differs, or a floor object is in
only one of them, every verdict becomes `unknown` and the difference is listed. Known
differences must be declared with a reason.

Three-room exhibition, revision 7, 0.9 m body, with the real checks:

- op-bc: no, at most -0.216 m beside the body. The plinth is the cause.
- op-bc2: yes, 0.05 m on each side.

## Rights

The reader checks the revisions, records and permission decisions again before
releasing an answer or choices derived from them. If a route check finishes
after a permission change, its witness and any affected choices are discarded.

Each record and named thing is asked for with `mayRead`. Facts about a hidden thing are
hidden with it. If a doorway answer depends on something hidden, it is refused with
`evidence-withheld`. That does tell the reader that something they may not see matters; the
alternative was a wrong answer. Other answers always say that unreadable records are left
out without notice.

A plan the geometry checks reject is refused as `plan-refused` with their code only, because their
message can name hidden ids.

A changed record or right makes every earlier graph `stale-evidence`.

## Drafts

`draftFor(answer, principal, request)` passes an edit request to #22 when the answer is still
current and the reader can see the whole scene. The draft is returned, never run.

## Measured

| Set | Answers | Citations |
|---|---|---|
| 12 hand-worked questions on a synthetic scene | 12/12 | 12/12 |

The facts added later are tested against values worked out by hand in
`tests/scene/query/facts.test.ts`. An independent review then found faults in the first version; each has a test.

`tests/scene/query/three.test.ts` asks about 300 random scenes, with objects and cameras turned about all three axes,
and compares with three.js, which nothing in `src/` uses: places on another object's axes, distances, clear gaps, throw, beams and what is in frame.
All agree. A run with 1,500 scenes agreed too.

Scored apart, and all 13 record locators resolve. The questions, the expected answers and the
grammar have the same author, so this shows that the code does what was intended. It is not
accuracy on people's questions.

## Limits

- The grammar is narrow. Turkish and Arabic work for lengths, not for sentences.
- `relation` compares centres. `visibility` tests a few points of a box.
- Object tops are unknown in a flat plan, so sight past them is unknown.
- `affected-cues` follows stored references only.
- The three-room case and its answers are public. It is a smoke test, not a blind one.
- The doorway figures need #24 and the fixtures of #5. Without them the integration test is
  skipped as blocked.
- A margin said in words, without a digit, is not noticed when a model drops it. The answer names the body it
  used, and the reply shows the query.
- `src/scene/assist` was tested with a scripted model. How well a real one picks the query is not
  measured. It can still pick the wrong kind of query, so show the person the query. A safety
  question in words the grammar does not know can get a plain fact as its answer, never a judgement.
- The code assistant (#14) and this one are separate: nothing decides yet which of them a
  question belongs to.

## Check and roll back

```bash
SCENO_PRODUCT_PATH=../scenographist npm test -- tests/scene/query/query.test.ts tests/scene/query/integration.test.ts \
  tests/scene/query/facts.test.ts tests/scene/assist/assist.test.ts
SCENO_PRODUCT_PATH=../scenographist SCENO_PRODUCT_MODULES=../scenographist npm test -- tests/scene/query/three.test.ts
```

Revert the commit to roll back. The graph loses its `camera` entity again; nothing
outside `src/scene` depends on it.
