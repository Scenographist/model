# Manual project, start to finish, with AI and payment off

Issue Scenographist/model#424. The question: can a person with a new account and no credits make a project by hand and hand over correct files while every paid feature is off?

**Answer so far:** a browser test can. No person has tried it. No launch scope or plan follows from this.

## Where things are

| What | Where |
|---|---|
| The journey | product `tests/e2e/commercial-manual.spec.ts` (Scenographist/scenographist#1656) |
| The two projects and their expected values, written before the run | product `tests/fixtures/commercial/manual.ts` |
| The recorded run | `docs/evidence/commercial-pilot.json` |
| The check of that record | `tests/commercial/pilot.test.ts` |

The check refuses a record with a job, a credit hold, a payment, a skipped or missing run, a second package after a lost reply, or no keyboard or narrow run. It reports the customer part as `open` until somebody has finished without help. Helped participants are counted apart.

## The recorded run

Product commit `d4629a87509ab870fab656c500741491fdf4cfe5` (main `97944391d` plus the test), local Worker, 28 December 2026. 3 passed, 0 skipped, 170.7 s. Peak memory: 1,883 MiB for the browser and test runner, 1,005 MiB for the Worker.

| Run | Steps | First save | Export ready | Whole journey | of it waiting | Requests |
|---|---|---|---|---|---|---|
| Gallery, keyboard, 1280 px | 60 | 3.6 s | 41.2 s | 43.3 s | 6.5 s | 162 |
| Gallery, pointer, 390 px | 67 | 6.2 s | 53.6 s | 55.8 s | 28.8 s | 151 |
| Event, pointer, 1440 px | 63 | 7.3 s | 62.0 s | 64.9 s | 9.0 s | 163 |

Each run loses one save reply and one export reply. Nothing was lost or made twice. Jobs, breakdowns, scene commands, credit holds and payment events: 0.

"Waiting" is the test holding back so as not to pass the product's 100 requests a minute. Each saved edit costs three. Somebody who works very quickly can meet that limit: edits are kept and sent again, but another action, such as saving a take, is refused until the minute ends.

## Supported commit and candidate

- **Candidate** (above): both projects pass.
- **Supported pin** `0c3769060f444938eb1e9a7a3e7d8a85b444665f`: blocked, not passed. It has no equipment list and no cue files, so the event project cannot be made there. The last test in `pilot.test.ts` reads this from the pinned Git objects.

## What this does not show

- That a customer can do it, or how long a person needs.
- That Tab reaches every control in a sensible order: the keyboard run sets focus and presses Enter.
- A real second device, staging or production. The second device is a second signed-in browser context.

## If it fails

- **Expected and received differ in a file:** the exporter changed. Do not offer the export until it is understood.
- **A job, hold or payment is not 0:** something paid can start while it should be off. Stop and look at the calls the test lists.
- **"Too many requests":** the Studio sends more requests per edit than before.

## Open

A person's own attempt, the launch scope (Scenographist/scenographist#1351) and the choice of plans.

## Rollback

Delete the three files listed above that are in this repository and the entry in `contracts/testing/skips.v1.json`. Nothing imports them.
