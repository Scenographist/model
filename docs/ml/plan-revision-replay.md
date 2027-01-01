# Stored plan revision rehearsal

Issue #405 uses the authored branching fixture at `contracts/testing/plan-revisions/branching.v1.json`. Its canonical digest is `58a3bcdae884fb773270a4eeba72e4c663e3c3045a9da00fabd5a5077cbbd4ac`. Model base `e0468a31979646708df6bd526796991e26bd75fd`. The supported Product pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f` lacks the stored-plan service and reports blocked. The separate replay at Product `17b573409847dc2ae2caa032d9b2bea22985da61` ran Product's actual Git-blob code and generation-plan migration, on SQLite through a small D1-shaped statement adapter.

The revision invalidated layout, props, light and still. The independent soundscape kept its seed, output digest, operation and attempt. One concurrent write committed. Both a completion after replan and a completion after following a changed scene were refused as outdated. The previously started claim was still running after closing and reopening the database, and a retry request did not start it. The authored edge-drop and accepting-late-result controls fail the harness assertions. The Model counterpart runs the merged bounded search against the same dependency shape. It preserves the independent receipt, revisits the affected steps and asks for the unresolved parent field. A revisited Model geometric receipt can equal its earlier bytes when it yields the same geometric edit. Product output digests and job fingerprints remain Product facts.

The newer Product replay took about 774 ms with peak process RSS 194,520 KiB, including immutable Git-module loading and local SQLite. The replay covers the local database transition and leaves real Worker scheduling, lease recovery and Product pin admission open. Disabling it means reverting this fixture and script.

Run the same command with `--probe-unfollowed-scene` to check the window before `followScene`. At this Product revision `readPlan` flagged the live scene change, yet `finishStep` took the earlier operation. After `followScene` it rejected that operation as outdated. The disposable probe uses no stale output. Live integration needs an authoritative check of the scene revision before accepting the ending, including the case where the stored plan has not yet followed the new scene.

```sh
node scripts/replay-plan-revisions.mjs --offline --product 17b573409847dc2ae2caa032d9b2bea22985da61 --clone <git-repository>
cd ml && uv run --locked pytest tests/planner/search/test_product_revisions.py
```
