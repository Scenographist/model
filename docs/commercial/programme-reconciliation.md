# Programme and launch evidence reconciliation

The dated child inventory in `contracts/program/launch-reconciliation.v1.json` records live issue state separately from implementation diffs, reachability from the reviewed Model reference and capability qualification. Every child has an issue URL and a remaining proof or review requirement. A missing direct match means no scoped diff was located using a pull request title issue suffix or an anchored issue reference in the captured pull request body. It leaves the acceptance criterion open. [Programme #1](https://github.com/Scenographist/model/issues/1) · [Native architecture #211](https://github.com/Scenographist/model/issues/211) · [Experience #438](https://github.com/Scenographist/model/issues/438)

The observed Model main is `9118f10a849f75f15d031fad2d3a1064d8cd8256`; Product main is `a40697ba2f4b3dbf68554070a7067f1f6173d56f`; the supported Product pin is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. Refresh the issue and pull request export when these revisions or issue scopes change. Compare merged commits against Model main, keep unresolved reviews visible, and attach source, exact receipt, independent reviewer and operating scope before reporting qualification.

| Milestone | Available evidence | Owner or independent review still needed |
| --- | --- | --- |
| #1 M0–M1 | Product lock, admission, retrieval and fixture runtime checks | Rights approval and independent grounded retrieval and real-runtime receipts |
| #1 M2 | Supervised patch, evidence and review checks | Reproduce the engineering benchmark on unseen cases and independently assess the decision |
| #1 M3–M4 | Scene revision, geometry, receiver and cue fixtures | Independent Product-paired replay, permission and receiver verification |
| #1 M5 | Pilot ledger and evaluation harness | Owner-authorized checkpoint and host, reviewed split and independent reproduction |
| #211 N0–N2 | Native ADR, module map, locked Python fixtures, Rust workspaces and checked-in native geometry benchmark | Independent workload and licence review, exact ABI/copy budgets and paired contract validation |
| #211 N3–N4 | Gated runtime adapters and staged handoff materials | Approved model and device profiles, bounded failures, commissioning and owner cutover approval |
| #438 M0–M1 | Dimensional and contract fixtures, Model renderer and gateway checks | Paired Product behavior and independent engineering and specialist qualification |
| #438 M2–M3 | Typed authoring, visual and rights test slices | Real editable Product artifact, attachment lineage, clearance and independent quality/rights evidence |
| #438 M4 | Existing #424 browser receipt and Session 34 gallery and launch evidence work | Unaided participant, paired honest model run, per-device reports and a human release decision |

The native programme reuses [ADR 0003](../decisions/0003-native-compute.md), the [module inventory](../native-migration/module-map.json), the [native geometry evidence](../native/evidence/geometry-speed-2026-12-27.json) and the existing Python and Rust lockfiles. TypeScript remains the product boundary, Python owns ML and evaluation, Rust owns measured kernels, and C++ libraries and hardware-specific inference use explicit process adapters. Missing hardware, model/corpus permission, reproducible independent data and staged owner approvals remain open.

The experience programme retains #36, #227, #248 and #294 as separate gates. The #424 synthetic manual browser rehearsal and #471 local software fixture can support a review. The assisted, paid, immersive and outcome-claim profiles need their own receipts. Product #1330 retains the launch decision. Publish no status or activation from this report.

Reproduce the inventory with GitHub's paginated `gh issue list --state all` and `gh pr list --state all`, followed by `git merge-base --is-ancestor` for each attributed merge. Run `node bin/run-tests.mjs tests/commercial/programme.test.ts` on the checked-in snapshot. Roll back by removing the dated reconciliation while keeping the original issue and stage authorities.
