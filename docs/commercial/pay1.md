# Recovering an unresolved checkout

The Model contract runs offline with a storage and provider double. Product owns the attempt
record and checkout route. The versioned fixture binds the stable provider account and
environment, the user, customer, operation, original request digest and original expiry.
Changing an account credential alone supplies no purchase evidence. The acceptance model
uses no credentials.

A fresh eligible attempt can retry its exact original request inside a conservative window
that retains more than thirty minutes until expiry. An accepted, still-open session may be
resumed only when authoritative evidence matches its scope, operation and original request.
Completed checkout evidence is visible even after the replay window. Unknown, contradictory
or stale evidence yields checking or support. A matched terminal unpaid result permits a
new operation through a compare-and-swap write. Empty lookups, timeouts, old attempts and
rotation cannot authorize replacement by themselves.

The local allowance fixture validates event ownership and counts the matched purchase once.
The actual subscription and allowance ledger work remains with the settlement workstream.
The support path requires a Product-controlled reference and audited operator decision.
On rollback preserve unresolved attempts, keep billing management available where authorized,
and disable retry or replacement until the owner can reconcile. Never repair customer state
by deleting unresolved storage records.
