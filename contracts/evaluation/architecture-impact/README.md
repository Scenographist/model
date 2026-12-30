# Architecture impact packet

The analyzer walks a typed graph for a requested requirement. It accepts a pair of immutable model and product commits, a trusted graph adapter, a reader scoped to those commits and an engineering permission provider. Use the existing Git object reader for product evidence. A change supplies public root and boundary IDs and a source-read budget.

A bound dependency carries an exact witness and endpoints. The graph adapter must bind the relationship through a parser or review the evidence for that relationship. A matching word remains lexical evidence. Dynamic or unverified links remain unresolved. The packet names required regressions and configured workflow gates from reachable evidence. A workflow witness establishes what the workflow is configured to run.

The reader checks permission on both endpoints and the witness before any blob read. Spans bind repository, commit, file, blob and line range. An unauthorized endpoint and an absent endpoint produce the same blocked result for a required boundary. Permission generation is checked again after traversal and on cache reuse. The cache uses both commits, principal and project, generation, index digest and the request. A revoked reader receives a denied packet with zero traversal data. The graph is input to this analyzer and grants no permissions.

## Reproduce

From the repository root, pass the repositories and exact commits to the static examples. Use the supported product pin first. A second run can explicitly name a candidate revision.

```sh
node bin/run.mjs contracts/evaluation/architecture-impact/prepare.ts \
  /path/to/model /path/to/product.git <model-sha> <product-sha> > .scratch/impact-evidence.json
cd ml
uv run --locked python ../contracts/evaluation/architecture-impact/replay.py ../.scratch/impact-evidence.json
uv run --locked pytest -s tests/engineering/impact
uv run --locked python ../contracts/evaluation/architecture-impact/measure.py 128
uv run --locked python ../contracts/evaluation/architecture-impact/measure.py 1024
```

The example preparer uses Git objects at the named commits. It emits only the source lines needed for the four curated examples. The replay's permission is a fixture. It emits a contract refactor, scene coordinate change, renderer resolution change and cue clock change. At the supported pin, the contract example blocks the product mirror, reader, Worker client and regression. A candidate with the same contract blob and matching reader can prove those boundaries. Other cross-repository relationships need a bound dependency from their owner before the packet can resolve them.

The tests use independent expected boundary lists for the four change families. They include an unrelated regression and same-name symbols, a moved file, a missing generated reader, cycles, wrong revision and path, and revocation. They report true, unsupported and missed edge IDs by kind for lexical, graph-only and typed traversals. The chain benchmark measures traversal and cached replay in a fresh process for each graph size. Peak RSS includes the interpreter and fixture.

Reverting the impact module and this contract removes the fixture route. It does not change policy, product source, generated code or deployments.
