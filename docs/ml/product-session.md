# Earlier messages in the product's session documents

`ml/src/scenographist_ml/context/product_session.py` decides which earlier messages a planner is given (#328). It is off: nothing calls it.

The product defines the documents: `scenographist.session-context/v1`, in Scenographist/scenographist#1630. This takes those documents and returns the same ones with fewer earlier messages. There is no other format, no summary and no second store of sessions.

#358 works on the same issue with an input format of its own, made before the product's was published. Only one of the two should go into use. This one uses the manifests that the product stores, so nothing has to be converted. #358 also keeps both sides of a dispute and the latest correction by itself; here they come from the product's memory part. The owner has chosen this one. The cases of #358 on disputes, corrections and withdrawals are repeated here in `test_disputes.py`.

## How it works

The product keeps a manifest with every answer: the ids and digests of all that the answer was given. `compact` compares them with what holds now.

1. It reads the documents and today's manifest, and refuses them if a line, digest, part, project, session or generation doesn't match.
2. It asks `allowed` which sources may still be used: those given now, and those that earlier answers saw.
3. An earlier answer stays only if everything it was given still holds, including the answers, memories and pins it saw.
4. The messages nearest to the question come first, until the budget for history is used.
5. It asks `allowed` again before the documents leave.

## What happens to what

| | |
| --- | --- |
| Memory, pins, ledger, question | Word for word. If they don't fit, it refuses. |
| A memory or pin from an answer that saw a withdrawn source | A line says that something was there, and not what. |
| An answer that saw a withdrawn source, a corrected fact or an older scene | Left out, with every answer that saw it. |
| An answer without a manifest, or a line nobody knows | Left out. |
| The model's summary | Never passed on. |

An edit of the scene ends old answers. It doesn't touch what a person decided.

## What the caller gives

- `earlier` holds the stored manifest of each answer and `None` for the words of a person. Each manifest must match the request project, session and integer generation.
- `inherited` lists exact ancestor scopes authorized by the caller for a fork. The caller verifies lineage from Product state. A previous generation of the active session requires a fresh answer.
- `origin`: the message behind each memory and pin. The product has it as `from` and `message`. **Deleted entries are needed too**, because an old answer may have seen one. The product doesn't keep those yet; until it does, such answers are left out.
- `corrected`: messages whose memory was replaced or taken back.
- `allowed`: the check of rights. It must look at the current state on every call.

## Result

200 made-up conversations of each length, seeds 3000 to 3199, run once after `rule.v3.json`, the code and the conversations were committed:

| | Turns | Full replay | This | No history |
| --- | ---: | ---: | ---: | ---: |
| Tokens, mean | 5 | 1,325 | 1,111 | 165 |
| | 20 | 5,038 | 1,663 | 249 |
| | 50 | 13,097 | 2,005 | 390 |
| Withdrawn, corrected or outdated facts shown | all | 2,478 | **0** | 0 |
| Protected lines lost | all | 0 | **0** | 3,700 |
| Open questions lost, of 300 | all | 0 | **0** | 300 |

The rule asks for 30% fewer tokens at 20 and 50 turns. It is 67% and 85%. Middle time: 0.4, 1.3 and 3.3 ms.

**The first held-out run failed.** With `rule.v2.json`, 6 forbidden facts were shown at 50 turns (`measured.v2.first.json`). A withdrawn text had travelled through a pin or a memory into a later answer that never saw the source. The trail now goes through both. `rule.v3.json` has new conversations, and the text of "protected lines" now says that such a memory or pin has to be replaced.

An even earlier version had its own input format, and was dropped when the product's was published. It is in the history of this branch.

## Scope regression replay

The Session 18 replay uses Model base `e0468a31979646708df6bd526796991e26bd75fd`. The two regression cases first reproduced an answer surviving a foreign session or cleared generation. The corrected reducer withholds both. The fork control preserves an inherited answer with the exact authorized ancestor generation.

The same 600 development conversations reproduced the table above. For 5, 20 and 50 turns the compaction p50/p95 were 0.6/0.8, 1.8/2.2 and 4.2/4.6 ms on the shared Linux x86-64 runner with Python 3.13.5. The benchmark process peaked at 18 MiB RSS. The predeclared 30% reduction gate applied to 20 and 50 turns. Estimated input fell by 67.0% and 84.7% respectively, with zero protected lines or open questions lost and zero forbidden witnesses shown. Model time to first token requires a connected inference runtime.

The supported Product pin is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. The projection fixture comes from the draft [Product #1630](https://github.com/Scenographist/scenographist/pull/1630) at `18e1506e62c7fd997f684520e13711f63dac26e6`. Live integration depends on that projection and verified fork lineage from Product.

## Limits

- **Few old answers survive.** In 40 other conversations of 50 turns, about 13 messages of the person and 1 answer were shown on average. One edit of the scene ends every answer before it.
- The conversations are made up, and the assistant in them repeats all it sees. This shows what is let through. It says nothing about how well a model answers, or how fast.
- Tokens are estimated at three bytes each, as in the product. An admitted tokenizer can be given as `count`.
- If a person repeats a withdrawn text in their own words, nothing here can know.
- The product's format has no unit, calibration or confirmation for a source. So nothing here calls a measurement verified.

## Run it

From `ml/`:

```bash
uv run --locked pytest tests/context
```

```bash
PYTHONPATH=src uv run --locked python -m tests.context.product_session.measure 3000 3199
```

To go back, revert the commits. Nothing depends on them.
