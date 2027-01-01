# Incremental cue verification

This offline evaluator can check several revisions of one show without recomputing every cue rule each time. It returns the same report as full `cue_proposals.check`, including exact tick residuals, ordered findings, overlaps, conflict IDs and all manual instructions. The full evaluator remains the default. The timeline player does not invoke this module.

Use `Incremental.evaluate` from a single offline caller. Supply a scope from the existing authority, with project, scene, revision, content digest, grant digest and policy digest. Supply a callback that can confirm that exact scope again before release. A missing or changed grant stops the check. Cancellation discards the in-progress report and cache update.

The dependency index records which rules read each cue, anchor, speaker and measurement point. The evaluator compares the actual old and new normalized snapshots. It uses the visitor zone's first matching anchor as the reference evaluator does. It compares times and lost measurements on both sides of the proposed change. Whole-rule list or timebase changes, reverse revisions and unknown references cause re-evaluation. Wide requests take the full path when the index identifies more than 20% of rules as affected. A cue-list change preserves the full report's ordering and uses the existing overlap routine on only the affected tracks. Exact canonical bytes are still hashed for the input revision.

The cache keeps a single scoped snapshot in memory. It never writes to the scene and has no path to a device or Product preview. Discard the instance or revert this module to return to full verification.

## Differential and performance record

The existing full evaluator is the reference. The suite compares complete report dictionaries, including report digests, over 120 seeded sequences with five changes each and reversed revisions. Published cases on both Product clocks exercise manual instructions, one-tick and factor-of-60 negatives, unknown clocks, and an entire held move/cue request. A deliberate missing invalidation causes an expected differential failure. The matrix alternates the order of full and incremental evaluation on the same revision. Process high-water RSS comes from separate Linux processes. The index construction measurement starts with a parsed scene. The cold report measurement includes parsing, index construction and the full first report.

The synthetic workload places timed cues on eight tracks. At 2,000 cues, p95 was 360.12 ms for full evaluation and 130.21 ms for one affected cue, a 2.77× speedup. At 1% edits the speedup was 3.15×. At 10% edits the speedup was 1.21×. At full replacement the evaluator used full validation and its p95 was 666.69 ms against 706.05 ms for the direct full path. The frozen 2× and 10% gates passed at 2,000 cues. Smaller tracks, RSS and all measured cells are in the [benchmark record](evidence/cue-incremental.json).

## Signed handoff rehearsal

The signed service from #350 is present on `s06/design-request` and awaits integration on model main. Both its historical merge and its current target entered the original signed-answer verification path and held a combined cue and move for manual review. The captured request named `storm`, whereas the attached Product snapshot contained `cue-1` and `cue-2`. Feeding that verified fixture to the separate model evaluator gives `CUE_NOT_IN_REVISION` and withholds the move. Both evaluators agree. A second synthetic rehearsal used Product's exact legacy clock conversion on the same disposable scene and signed a change to its actual `cue-1`. Both evaluators retained the exact tick and accompanying move as one manual handoff and produced zero previews. This qualifies the offline bridge on a matching revision. Bringing the signed service to model main remains a separate branch integration.

```sh
cd ml
uv sync --locked
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest tests/evaluation/test_cue_proposals.py tests/evaluation/test_cue_incremental.py
uv run --locked python -m tests.evaluation.bench_cue_incremental paired 2000 one
uv run --locked python -m tests.evaluation.bench_cue_incremental full 2000 all
uv run --locked python -m tests.evaluation.bench_cue_incremental incremental 2000 all
uv run --locked python -m tests.evaluation.signed_cue_handoff <verified-local-fixture.json> --expect manual
cd ..
python3 scripts/check-cue-proposals.py --offline
```

These are synthetic CPU measurements from a shared Cloud machine. The result qualifies exact rule reuse and the fallback, while real device timing, playback and production signed handoff remain outside this rehearsal.
