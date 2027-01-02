# Expert pairs, version 1

Written by `sceno-ml expert-pairs`, from made-up edits. `ml/tests/data/test_expert_pairs.py` compares them with what
the code makes.

| File | What |
| --- | --- |
| `intake.v1.json` | `scenographist-model.expert-intake/v1`: names, digests, purposes and lineage. No scene |
| `manifest.v1.json` | `scenographist-model.expert-manifest/v1`: shards, their split, and source, consent and permission of each list plus current group-member permission bindings |
| `receipt.v1.json` | `scenographist-model.expert-receipt/v1`: counts and reasons, no names |

The fields of one source file and of one list are those that `read_edit` and `_read_list` in
`ml/src/scenographist_ml/data/expert_pairs.py` accept, and no others. [What it means](../../../docs/ml/expert-pairs.md).
