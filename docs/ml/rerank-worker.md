# Review-only second-stage reranking (#403)

The local process consumes a current synthetic evaluation projection through the
existing native protocol. It independently checks the caller, profile, exact
projection, epoch, bounds and deadline. Ranked rows use request-local positions.
Return values contain only the complete permutation, arithmetic scores and the
request and scorer digests. The caller asks the authority before acquiring the
shortlist. Before dispatch and again before releasing a validated result, it
checks the projection and every source's identity, digest, revision and expiry.
If a single source is withdrawn or the job is cancelled, the entire response is
discarded. The worker keeps no shortlist or scores between requests.

The lexical overlap scorer is an offline arithmetic baseline. It has no weights
or trained interpretation. Existing search order, independent evidence
sufficiency and production routing remain separate. The #240 gates must pass
on independent evidence before anyone considers promotion.

The ordinary Node run checks response validation. For the real child, use the
locked Python environment and set `SCENO_ML_PYTHON` to the absolute path of
`ml/.venv/bin/python`. This uses Bubblewrap. The dedicated
`SCENO_RERANK_PYTHON` override also accepts `SCENO_RERANK_CONFINED=1` to select
that boundary. Run
`node bin/run-tests.mjs tests/retrieval/rerank-worker.test.ts` and
`cd ml && uv run --locked pytest tests/retrieval`. The fixture covers direct
Python and process agreement, wrong scope, scorer, overlong rows and cancellation
at release. It reports latency, worker peak memory, and rank changes on an authored
development set with complete, absent and unanswerable cases.
Revert this module and contract to remove the opt-in route.
