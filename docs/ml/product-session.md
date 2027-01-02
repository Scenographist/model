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

## Rendered-prompt verification

The reducer checks an earlier answer's dependency on a visible turn against that turn's current digest. Restored receipts must trace back to verified inputs. Receipts that depend on each other have no verified origin. The regression fixtures reproduce both failures on Model main `a45a6c4cb31b1f1bc0378f46db27598a70ca2650`.

Callers can supply `SpecialistFocus` with the active scope, current scene-reference line digest and authorized object IDs. It prioritizes eligible turns about those objects within the history budget. The project, session, generation and scene revision must match. The existing rights and provenance checks apply before selection, and protected lines remain mandatory.

An optional `RenderedBudget` counts the complete service prompt before releasing the selected documents. The callback must use the runtime's renderer and tokenizer, including its template and current tool results. The reducer reserves capacity for output and future tool results, trims optional turns if needed, and refuses when the protected input itself exceeds the limit. The service gateway still counts the final prompt against its signed runtime limits.

The offline benchmark uses 16 synthetic conversations at each length, one current scene tool result, an 8,192-token context, 512 reserved output tokens and 256 reserved future-tool tokens. Each exchange contains a user and assistant turn. The service renderer receives the same current scene, instruction and tool result for each strategy. Counts use the locked `tokenizers` 0.23.3 byte-level fixture with two explicit template tokens. The benchmark reports its tokenizer digest.

| Exchanges | Full replay tokens | Structured tokens | No-history tokens | Structured reduction | Structured fixture passes |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 6,872 | 5,626 | 1,973 | 18.1% | 16/16 |
| 20 | 20,776 | 7,106 | 1,973 | 65.8% | 16/16 |
| 50 | 48,543 | 7,210 | 1,976 | 85.1% | 16/16 |

All 48 structured prompts preserved the mandatory constraint, conflicting decisions, lock, open clarification and current request while excluding retired facts. JSON-serialized receipts reproduced the same structured result after reload. Full replay exposed 144 retired fact markers across the runs and exceeded the input budget in all 32 longer cases. No history lost 240 protected lines and 48 open clarifications.

On the shared Linux x86-64 runner with Python 3.13.5 and Node 22.18.0, structured p50/p95 compaction, rendering and counting took 6.7/12.2, 34.6/64.0 and 40.8/61.4 ms. Python and the renderer peaked at 36.5 and 110.2 MiB RSS, measured separately. The complete result includes timing and budget counts for every strategy. These fixtures measure prompt contents and resource use. Live answer quality, admitted-tokenizer parity, Product projection and model latency require an authorized integration.

From `ml/`:

```bash
PYTHONPATH=src uv run --locked python -m tests.context.product_session.measure_rendered
```

## Limits

- **Few old answers survive.** In 40 other conversations of 50 turns, about 13 messages of the person and 1 answer were shown on average. One edit of the scene ends every answer before it.
- The conversations are made up, and the assistant in them repeats all it sees. This shows what is let through. It says nothing about how well a model answers, or how fast.
- The default document estimate is three bytes per token. The optional rendered budget accepts the runtime-specific exact counter for the entire prompt.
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
