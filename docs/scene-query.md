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
| `approval`, `conflicts` | standing decisions, and evidence that disagrees |
| `judgement` | always refused: safety, accessibility, egress, compliance |

Every claim has a value, unit, frame, ids, evidence and algorithm. Every answer has its
source revision and digests, contradictions, uncertainty and what makes it invalid.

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
  skipped as blocked. #10 and #14 are not used here.

## Check and roll back

```bash
SCENO_PRODUCT_PATH=../scenographist npm test -- tests/scene/query/query.test.ts tests/scene/query/integration.test.ts
```

Revert the commit to roll back. Nothing outside `src/scene/query`, its tests and this page
changes.
