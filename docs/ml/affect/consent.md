# Synthetic visitor feedback consent v1

[#542](https://github.com/Scenographist/model/issues/542) extends [#541](https://github.com/Scenographist/model/issues/541) for the [affect programme](https://github.com/Scenographist/model/issues/539). The Python `scenographist_ml.affect.consent` package is a project-confined, in-memory test store. It uses `ExperienceRating` and exact exposure digests from the schema PR and reuses the repository's canonical parser. [Choices schema](../../../contracts/experience/affect/consent/choices.v1.schema.json) · [Adapter contract](../../../contracts/experience/affect/consent/adapter.v1.json)

## Adapter and boundary

The Product adapter verifies the anonymous one-use invitation, the synthetic study packet and the current Product grant for the frozen exposure. It supplies `FeedbackPacket`, an `ExposureBinding`, the uniform structured instrument prompts and the collection and retention deadlines. `verify_packet` rechecks the exact packet, and `authorize_use` checks the current project-level consumer permission for each purpose. These are trusted server-side ports. The #32 source-revocation consumer can call `revoke_packet` when the associated snapshot is withdrawn. No live Product route is installed.

`opt_in` returns no credentials on decline. It creates separate random participant and response IDs and an expiring bearer credential on explicit opt-in. The ordinary evaluation choice is required for feedback. Research reuse and training opt-ins are separately affirmative. Neither choice implies the other, and no existing invitation can be used to increase permission. The token can submit only its allocated structured `ExperienceRating`. Exact duplicate requests are idempotent while authorization is active. Changed duplicates are refused. None of these methods grant navigation, access, credits, pricing, refunds or scene changes. The adapter exposes skip or continue without obtaining feedback.

Feedback has no identity lookup, names, account IDs, demographic fields, images, biometrics, sensor data, route traces or free text. The exposure carries a planned station and interval from the binding. The package does not accept a person's movements or activity history. A translated instrument requires separate review and packet binding. Custom terms, free text and participant-provided translation are disabled. The bearer is excluded from logs and its digest is held separately from the answer. Random references are pseudonyms. Someone with external linkage or a copied bearer might identify or act as a participant. The Product adapter must keep identity linkage outside this store and maintain its own authorization and token transport protections.

On submission the adapter provides one `visitor-report` evidence reference whose source is `synthetic-feedback`, names the allocated response ID, and carries the schema content digest of the submitted rating. The store verifies that reference with its authentic session and exact approved exposure before admitting the answer. It keeps the typed structured rating rather than raw request bytes. A response with no answered prompts creates no stored feedback.

## Sessions 06, 07, 09 and 10

| Session | Contract |
| --- | --- |
| 06 · Blind study | `opt_in`, `submit`, `withdraw`, `revoke_packet`. A study adapter must bind the current frozen study presentation and enforce its own approval before any real feedback. |
| 07 · Ratings | `evaluation_report` releases one closed-packet synthetic aggregate when at least ten unique enrolled sessions contributed. Numeric constructs need ten responses on the preregistered scale. Reports contain no ratings per visitor and have zero human count. |
| 09 · Dataset manifests | `eligible_sources` lists purpose-checked synthetic lineage IDs. `register_artifact` binds the registered artifact to its contributing responses. No raw export or researcher identity mapping is provided. |
| 10 · Optional training | Explicit training consent and the consumer's current training permission both gate lineage. Report validity and the invalidation outbox must be checked by the adapter. The test store trains nothing. |

Release is a single closed-packet snapshot. Withdrawal invalidates it permanently, including when the remaining cohort would still meet the threshold. This avoids publishing an immediately comparable smaller snapshot. Cross-study linkage and privacy of external releases still require human review. Research and training lineage is a trusted internal API and never supplies a public participant list.

Withdrawal deletes the typed response and grant. The caller can withdraw after the submission token's deadline through the retention window. Retention and packet revocation also delete grants and answers. All affected registered artifacts stop serving immediately. `pending_deletions` returns retryable, idempotent deletion notifications for derived artifacts. Downstream adapters must physically remove their own exports and caches, then call `acknowledge_deletion`. `artifact_live` is a current authorization check for serving; caches and exporters must use the live check at delivery. The store, tombstones, audit and deletion outbox are held in memory and are lost on restart. Any live adapter needs a reviewed durable transaction and outbox before collection. Minimal hashed credential tombstones prevent token re-use for the lifetime of the test store. Audits hold action and count only.

## Verification and rollback

```sh
cd ml
uv run --locked ruff check .
uv run --locked mypy
uv run --locked pytest tests/affect/consent tests/affect/schema
```

The tests bind the existing synthetic Product fixture. A concurrent duplicate cannot create two answers, and the independent synthetic mean uses equal negative and positive fractions. The test matrix exercises tenant separation, expired authorization, permission changes, malicious input, retention, withdrawal, small cohorts and retryable deletion. `CONSENT_SCOPE`, `CONSENT_ACCESS`, `CONSENT_DUPLICATE`, `CONSENT_FEEDBACK`, `CONSENT_USE`, `CONSENT_COHORT`, `CONSENT_INVALIDATED`, `CONSENT_PACKET`, `CONSENT_CLOCK`, `CONSENT_LIMIT`, `CONSENT_VERSION` and `CONSENT_CHOICES` differentiate failures without logging submitted content.

No real participant, visitor credential or human rating was used. Revert the PR to remove the test store and adapter contract. There is no migration or durable store to undo. Actual study, retention, accessibility and privacy review remain prerequisites for live use.
