# Knowledge parity for planning

`tests/integration/knowledge-parity/reader.test.ts` uses the recorded product
fixture in `contracts/research/product-evidence.v1.json`. In planning mode, the
adapter accepts a dimension only with a current structured determination for the
same project, purpose, audience, venue, evidence revision, digest, axis and
value. A conflict in the authorized response, a missing determination, or a
change before release withholds the dimension citation. The remaining items and
redacted projection summary match a response in which that statement was absent.
The confirmation is still a reading of a drawing and the projected claim is
unverified. Advisory research citations retain their existing contract.

The supported product pin has no Knowledge reader. The separate product PR
Scenographist/scenographist#1635 uses the owner view to find additional conflicts
and emits a warning in text without a structured status. The model adapter
consumes no prose as authorization. Before wiring a conversation to planning,
product must return a current structured determination scoped to the requester
and agreed use. This change adds no production routing or automatic edit.

Replay the model contract with
`node bin/run-tests.mjs tests/integration/knowledge-parity/reader.test.ts`.
From the isolated product Git archive at the candidate revision, run
`npm run test:worker -- worker/test/knowledge-reader.test.ts worker/test/project-evidence.test.ts`.
These are separate fixture replays. Revert this patch to remove the planning
adapter and its tests.
