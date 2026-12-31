# Plans availability and release acceptance

The 28 December 2026 observation recorded a signed-out catalogue HTTP 503 and links
into sign-in with checkout intent. The deployed frontend and Worker revisions and
cause were unverified. The offline checks exercise absent configuration, safe pause,
transient 503, rate limit, empty catalogue, stale frontend or Worker and valid recovery.
A response must identify the approved release pair and environment and carry the
complete, unexpired available offers. Availability does not imply payment processing health.

Unknown, paused and stale statuses suppress paid pricing and purchase or sign-in
checkout intent. Billing management for an authenticated current subscriber and an
authoritatively available free/manual path remain separate entries. Do not promise
that nothing was charged based on a catalogue or refresh failure. The local release
fixture gives three manual retries, respects the backoff from a synthetic 429, and
keeps one stable status and retry affordance. A refreshed or reloaded plan starts
without a chargeable intent. Show the full amount, currency and monthly interval
before a fresh explicit confirmation.

Require a signed-out and authorized synthetic signed-in smoke on the exact released
frontend/Worker pair before closing. Record their revisions, public capability reason,
HTTP status and checkout request count. Keep payment, customer and administrator
identifiers out of public evidence. Rollback uses the explicit unavailable state until
a complete approved offer returns. Catalogue-order and pagination evidence is maintained
separately under #421.
