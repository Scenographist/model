# Queued settlement reconciliation

The Model journal is an offline reference, with an independent balance and
visibility oracle derived from 128 seeded histories. Event identity and economic
identity serve different purposes. A delivery retry may repeat the same event, while
two provider notifications may identify one payment or refund. An operation is
partitioned by account and bound to the project, scene revision, attempt,
reservation and tariff. A conflicting identity cannot transfer credit or attach
an artifact.

A booking reserves first. Provider storage and verified Product attachment are
separate. Out-of-order attachment remains pending and retryable. Once delivery
settles, its authorized asset stays accessible through a separately confirmed
refund under the fixture policy. Revocation and foreign project evidence keep
their independent access checks. Cancellation and a dead letter establish no
provider outcome. The reservation stays held with a support reference until a
positive terminal decision. A returned reservation never reopens on late work.
The seven-day observations compare the boundaries without using elapsed time as
settlement authority.

This fixture exercises source-level mutations for the economic duplicate check
and the attachment check. Product owns actual atomic writes, state and access.
Reconcile an unresolved case against provider, quote and result evidence before
operator approval. A rollback stops automated settlement and keeps the original
hold, statements and evidence for independent review.
