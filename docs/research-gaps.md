# Research gaps (#39)

`src/research/gaps/` turns repeated, verified failures into a short list of draft research requests, and checks the answers. It sends nothing, edits no document and starts no research.

## From failures to a request

Failures are grouped by mechanism, domain and missing evidence, for the current product commit only. A group becomes a request when it holds two separate failures, or one critical one. The request keeps the same ID when more failures arrive.

| Left out | Why |
| --- | --- |
| Sealed task, or wording that repeats a sealed answer | It would spoil the evaluation |
| Another project's context, or missing rights | It may not be described or used |
| Not confirmed by a second party | It isn't a verified failure |
| Outdated pull request head or another product commit | It may already be different |
| No issue waits for it (`no-issue`) | Nobody would use the answer |
| Broken, or dated in the future | It can't be placed. The others go on |
| Duplicate, already assigned or already settled | It has been asked |

One receipt counts once for each gap, and names every issue that reported it. A finding that is left out never hides a valid copy of it. The finished request is checked for sealed answers once more.

Only counts of these appear in the output. A failure seen again after it was settled is asked again, and ranks first within its severity.

The queue has a fixed limit. Gaps beyond it are listed as deferred, in order. Ranking is by severity, recurrence, number of failures, then ID, so the same input always gives the same list.

## Does it need research at all?

`needs.ts` sorts findings, each linked to an issue. The rules in the table above apply first, so an engineer hears nothing of a sealed or private failure either.

| Finding | Goes to |
| --- | --- |
| Verified defect, missing tool, or search missed an answer that was there | An engineer |
| Evidence in doubt, or search missed and nobody knows whether the answer was there | `unclear`: somebody checks first |
| Knowledge that was replaced, with its successor named | `superseded`: nothing is asked. Without a successor it is `unclear` |
| No admitted source, conflicting sources, missing standard or benchmark, a model's limit, a check without a counterexample, an open decision | The queue |

If reviewed material already answers a gap (`verified`), nothing is asked. If that material is withdrawn or ages out, or the failure is seen again after it was admitted, the gap opens again.

### Candidates seen on 25 December 2026

Nobody has confirmed these, so none is a request yet. They come from the limits written down in this repository.

| Gap | Issues | Missing |
| --- | --- | --- |
| Any admitted research to answer from | #4, #10, #14 | The Drive exports, reviewed rights |
| Frame time and memory of real scenes on named graphics cards | #40 | An independent measurement |
| Which receivers keep which data, by version | #34 | Results from the receiving programs |
| Error of a measurement taken from a photograph with a known scale | #34 | An independent set with measured objects |
| What a model gets wrong with the tools it has | #39, #40 | An admitted model and sealed tasks |

### Search failures of 28 December 2026

They come from the two question sets on documents ([retrieval](retrieval.md#measured-on-documents)). An agent wrote the labels and nobody has confirmed them, so none is a request. All go to an engineer or to a check, not to research.

| Failure | Seen | Goes to |
| --- | --- | --- |
| No answer exists, and the search returns pages as if one did | 17 of 50 | An engineer: declining needs more than the share of words found |
| The answer exists and isn't among the first five | 55 of 110 | An engineer, #10 |
| The answer was found and refused, or refused without being found | 18 of 110 | An engineer, #10 |
| A document names a file that isn't there | 1 of 1,254 names | The owner: the product is read-only here |

## The request

Each draft states the expertise, primary source, decision to settle, counterexample, who may not review, allowed use, stop rule, evaluation and promotion criteria. The wording comes from a catalogue that a person wrote, never from the failures. If the failures cite different editions of a standard, the first question is which one applies.

`exportDrafts` writes a private file, once, and refuses a path inside a Git checkout. The research coordinator takes it from there.

It also holds:

- **A measure.** Metric, direction, value and number of unseen cases, from the catalogue. A mechanism without one makes no request (`not-measurable`).
- **A fingerprint.** It stays the same for a gap at every commit. The ID also covers the commit.
- **Rights.** What every piece of its evidence allows. Training is always `denied`.

## The answer

1. It needs a primary source, an independent counterexample test and an independent review. Neither may come from the author or from anyone who raised the gap.
2. Memory (#15) then applies its own rules. An answer is unusable until the product admits it.
3. `judge` compares the change with the baseline on a fresh sealed family, using limits the owner set beforehand. One lost safety case ends the trial, whatever the average.
4. A pass is only an offer for the product's admission process.

If a suggestion is ended, or a memory it rests on is withdrawn, the last one that is still fully usable takes over. Withdrawn content doesn't come back. A suggestion tested with another product commit or model ends for good, even if that version returns.

## Product interface

`fromCurriculum` reads the requests of the product's `routeResearch`. The product report doesn't hold the mechanism, severity, receipt, rights or verifier of a task, so the caller supplies them. Tasks without them are left out.

## Checks

```bash
npm test -- tests/research/gaps/gaps.test.ts tests/research/gaps/needs.test.ts
```

With `SCENO_PRODUCT_PATH` set to a clone of the product, one test runs the pinned gap finder itself.

## Limits

- All failures, mechanisms and answers are synthetic. No real gap has been drafted.
- The leak check finds a repeated answer or five words in a row of one. It doesn't find a paraphrase, so a person still has to read each draft.
- Names of reviewers and verifiers are taken as given. Proving who they are is the caller's job.
