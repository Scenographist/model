# The rooms of five domains

Issue [331](https://github.com/Scenographist/model/issues/331). 1,088 made-up tasks for a ranker, in 272 rooms. They cover exhibition, theatre, film and virtual production, games, and architecture. Each domain has eight topics: layout, objects, lighting, camera, routes, acoustics, cues and accessibility.

```bash
cd ml && uv run --locked sceno-ml curriculum --check --root ..
```

The command makes everything again and compares it with `contracts/evaluation/domain-curriculum/`. Those files hold digests and counts, no scene and no answer. `--out FOLDER` writes the samples and labels, which the existing training reader opens.

## Four versions of each room

| Version | What differs | Right answer |
| --- | --- | --- |
| plain | nothing | the edit that meets the wishes |
| changed | one rule is another one | another edit, because the first one now breaks the rule |
| impossible | one rule asks for more than the room has | none |
| open | nobody has said how much one rule asks for | a question |

Scene, wishes, cues and edits are the same in all four. A test compares them field by field. Only the rule and the sentence about it differ, so a scorer that ignores the rule can't be right in all versions.

## Facts and wishes

- **Facts** are the hard rules. They are worked out twice: by the code that the planner uses, and by `curriculum/facts.py`. That one uses exact fractions and other formulas and shares no code with the first. The builder of a room also says which edits are right and which have to fail. All three agree on all 7,768 edits, otherwise the build stops.
- **Wishes** are graded by the written formula of the main data set. No person has given a preference. 544 samples have an answer, and in 414 of them the allowed edits differ in grade.

## Splits

Rooms that share a world, a scene or an asset are one family, also through a third room. Two of every four rooms are revisions of one scene, and two topics share an asset. A family is given its split before its versions are made.

- 19 of 120 families fall into the test split and are left out. The seed is public, so they could not stay secret. A sealed holdout has to be made and kept elsewhere.
- Rooms that nearly copy a challenge room or a held-out room of the main set are left out. There are none now.
- Withdrawing an asset, a scene or a world removes every relative.

## What is in it

| Domain | Train | Validation |
| --- | --- | --- |
| Exhibition | 144 | 56 |
| Theatre | 184 | 56 |
| Film | 168 | 40 |
| Game | 224 | 24 |
| Architecture | 168 | 24 |

The largest domain has 1.56 times the training samples of the smallest. The build refuses more than 2. The four versions are equally common. No rule is broken in fewer than 5% of the samples. **14 of the 40 pairs of domain and topic have no validation sample**, because the split goes by a digest; the manifest names them. Results for a single topic in one domain are therefore not possible everywhere.

## Simple scorers on the validation part

Right answers in each domain, by scorers that learn nothing:

| Scorer | Worst domain | Right there |
| --- | --- | --- |
| `wishes/2`, by hand | all alike | 100% |
| the product's reference score | architecture | 21 of 24 |
| random order | film | 26 of 40 |
| worst first | exhibition | 30 of 56 |

No scorer showed a forbidden edit, because the rules are checked before any score. Half of the samples have no right edit, and the rules alone answer those, so even random order looks good.

**`wishes/2` is always right.** The formula behind the grades is that simple. So this set can show that a learned ranker is broken or fails in one domain. It can't show that one is better than the scorer we have. Only preferences by people can.

## More rooms where a scorer fails

`next_rooms` takes the names of samples that a scorer got wrong during development and says how many new rooms of which domain and topic to make. It takes no answers and copies nothing. A name from outside this set is refused, because it may belong to an evaluation.

## What is missing

- Real projects, with their owners' permission. None is here.
- Preferences and reviews by designers. Nobody has said that these rooms are typical of a domain.
- The five domains share eight layouts and differ in names, sizes and proportions. That is less variety than real work has.
- No length comes from a building rule or an accessibility standard.
- Quiet is a zone and a distance, not a sound level.
- Permission to train. Every row says `not-granted`, and nothing was trained.

## Going back

Revert the commits of this issue. Nothing else reads these files.
