# A curriculum over six fields of work

Issue #331. Code: `ml/src/scenographist_ml/curriculum/`. Contract: `contracts/evaluation/domain-curriculum/`.

The first synthetic set (issue #226) asks 16 kinds of question, and in most of them one look at the edits is enough.
This one asks whether a ranker notices **what changed in the scene**. Everything in it is invented. It holds no work of
a designer and no answer of a reviewer, and nothing was trained with it.

## One room and eight twins

A room is one question with 13 or 14 edits to choose from. Its twins offer **the same edits in the same order** and
differ in one thing, after which another answer is right:

| Change | What differs | Right answer |
| --- | --- | --- |
| `constraint` | the needed distance is larger | an edit that is further away |
| `position` | the thing it belongs to stands somewhere else | another place |
| `relationship` | it belongs to another thing | another place |
| `viewpoint` | whoever looks stands somewhere else | the place that was in the way before |
| `timing` | the first cue starts later | the same place, a later cue |
| `material` | the thing is of clear glass | the place in the line of sight |
| `unknown` | nobody says how much distance is needed | a question |
| `impossible` | no room is large enough | no edit |

So a ranker that has learned which *edits* look good, and doesn't look at the scene, is wrong on one of each pair. A room
is kept only when all eight changes do change the answer, by a clear distance in the written preference.

**Each right edit needs a place and a time.** Halves of it are among the edits. The first set never mixes the two, which
is how a lost cue in the planner went unseen until [PR 348](https://github.com/Scenographist/model/pull/348) found it.

## Six fields

Stage and concert, architecture, film and virtual production, exhibition and museum, immersive installations, games. Each
has its own things and one rule of its own: a fire lane, an order along the way, a camera inside, a passage for a
wheelchair, a quiet zone, two starting points that must not see each other. Rooms have 7 to 73 things.

The six share one structure: a thing to place, a distance to keep, two things it may belong to, a line of sight, two
cues. **So they are six fields in their words, sizes and extra rules, and not six ways of working.** Only real work of
professionals can show whether something carries over from one field to another.

## Facts and preferences

A decision has two parts. `facts` says what is allowed. `preference` says which allowed edit is best, by the formula
`synthetic-formula/1`, and has the name of that formula on it.

What is allowed was measured in two ways that share no geometry: the hard rules of `data/scene.py`, and
`curriculum/witness.py`, which walks along lines and looks at corners. Over 5,922 edits they differ in 68, **all of them
clear glass**: the rules take a glass vitrine for a wall. They err on the safe side, and never allow what is not allowed.
But the planner refuses the right place in all 48 of these twins. That is a gap in the rules, not in a ranker, and no
training would close it.

## Splits

Two rooms that use the same things are one kit, and a kit goes to one split as a whole. Each field has 2 kits for
training, 1 for choosing and 1 held out: 216, 108 and 108 samples. A kit that is added later is for training, so no room
changes its split when the set grows. `manifest` stops at a family, kit, sample or near copy
that is in two splits. For held-out rooms it holds a digest of the answer only.

**The held-out split is no sealed holdout.** The generator is public, so anyone can work its answers out. A sealed one
has to be made and kept by somebody else. `collisions` compares digests with it.

## What the hand-written scorers get right

On the 324 samples for training and choosing, behind the hard checks. A pair is right when the room and its twin both
are. Glass is left out here, because nobody gets any of its 36 samples right.

| | Answers of 288 | Pairs of 252 | Worst field |
| --- | --- | --- | --- |
| `wishes/2` | 288 | 252 | none |
| `product-reference/1` | 166 | 23 | architecture, 22 of 48 |
| `shuffled/1` | 145 | 38 | stage and concert, 18 of 48 |
| `worst-first/2` | 97 | 0 | immersive, 13 of 48 |

- **`wishes/2` is always right because it measures the same wishes as the formula of the labels.** This set can show that
  a learned ranker is worse than it, and never that one is better. Its use is in finding rankers that don't look.
- The product's scorer reads neither wishes nor cues. Its answers look half right, its pairs show 9 %.
- No scorer proposed an edit that is not allowed.

## An order for learning

`order` gives the training samples in three stages: possible, impossible and unknown first; then numbers, times and places;
then relations and viewpoints. Glass is in none: there the hard rules forbid the
right edit, so a ranker would never see it and learn an order among the others. Each run of six samples has every field once. `next_rooms` says how many new
rooms each field should get, by the errors made while choosing. It refuses errors from any other split, and it knows
counts only, so no answer can be copied.

Nothing trains with it yet. `sceno-ml train` reads the frozen set of issue #226, and a permission names one data set.

## Make it again

```bash
uv run --locked sceno-ml curriculum --root .. --check
```

About 25 seconds on 4 cores.

## What is missing

Work of professionals, answers of reviewers, a sealed holdout, a permission to train, rights of assets, and sound and
light levels. The last three have no field in a scene, so no rule can check them. To go back, delete the folder and the
command. Nothing else reads them.

## Paired and listwise development view

The ranking projection regenerates the frozen curriculum first. It checks room and kit lineage, original kit assets, cross-kit near copies and the recorded decisions before releasing a development split. The two outputs keep input samples and supervision separate. Top-formula alternatives form the preferred listwise tier. Pair supervision orders that tier above the other usable options. Equal top scores stay unordered. Hard-check pairs are reported independently, from usable edits to infeasible edits.

Missing facts produce an ask, and impossible tasks produce reject-all. Both stay outside the preference pairs. Gate disagreements, including clear glass, carry an explicit status and produce neither kind of pair. The existing public challenge corpus and #390 relation-pair controls retain their separate evaluation roles. Visitor observations and designer judgments use their own purpose-specific intake.

| Development split | Cases | Ranked | Ask | Reject-all | Gate mismatch | Preference pairs | Feasibility pairs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Train | 216 | 144 | 24 | 24 | 24 | 515 | 5,246 |
| Validation | 108 | 72 | 12 | 12 | 12 | 268 | 2,675 |

The 108 public holdout cases are withheld from this command's outputs. A separate custodian can supply only digests of sealed samples, families, kits and asset origins through `--sealed-digests`. A match refuses the projection. The custodian still needs to check undeclared near copies on their side, and the repository has no independent sealed set or reviewed training grant for these rows.

```bash
cd ml
uv run --locked python -m scenographist_ml.curriculum.rankings --check
uv run --locked python -m scenographist_ml.curriculum.rankings --emit train
uv run --locked python -m scenographist_ml.curriculum.rankings --emit validation
```

The check regenerates receipt `9020114f133f6b36d671f553aab0d37cf31314f76e992a8b9c1e8fdcb3059ab3` on Model base `a45a6c4cb31b1f1bc0378f46db27598a70ca2650`. One Linux x86-64 run on locked Python 3.13 measured 39.5 seconds and 27,904 KiB peak parent RSS. The Product pin is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. Reverting the projection removes its command and receipt while preserving the original curriculum manifest and report.
