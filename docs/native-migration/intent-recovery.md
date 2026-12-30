# Intent recovery fixture

This fixture for #393 models the boundaries around the product's signed service call. The product owns intent identity, the scene, receipts, takes, undo and billing. The model service claims a signed request ID and nonce. A product retry can use another request ID, so that claim cannot identify a user action by itself.

The fixture assigns each action a trusted account, project and operation ID. It binds that identity to the canonical input, scene revision and permission epoch. Each request attempt remains separate. Two deliberate actions with the same edit use different operation IDs. A conflicting attempt or expired permission gets a refusal before any replayed result is exposed.

A durable claim can advance only if dispatch was never marked. A marked dispatch without a stored result stays uncertain. A stored result can advance to an apply transaction that writes one scene edit, receipt and simulated debit. If the take is missing after that transaction, reconciliation restores it once. Undo checks the revision written by that operation. The fixture retains expired claims and has no production retention or payment interface.

```sh
node bin/run-tests.mjs tests/integration/recovery/intent-retry.test.ts
```

The recovery test kills a local child after each committed boundary. An independent database connection reads the scene and counts edits, receipts, takes and simulated debits. The worker-call counter is a separate append-only fixture file. Both file and in-memory timing arms run the same synthetic operations and count simulated invocations to a local file. Their difference describes this SQLite fixture and filesystem.

The supported product pin has no model client. The product #1636 repair covers an interrupted undo. The current Worker/D1 journey retains a race at repeated synthetic paid-row apply. Recovery across fresh model request IDs additionally needs a trusted, durable operation ID from the product. Review #345, #422 and #423 before connecting such a contract. Revert this fixture to remove the harness without changing the product.
