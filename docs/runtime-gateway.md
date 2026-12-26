# Inference gateway

`src/runtime/gateway.ts` is the only way this repository reaches a model runtime. Today it can run synthetic backends only. Issue #11.

## Try it

```bash
npm run --silent cli -- runtime --offline --fixture
```

```bash
npm run --silent cli -- runtime-conformance --offline --product ../scenographist
```

The first replays one good answer and one stalled request. The second runs the gateway under the product's own `runPlan()` and scorer, both read from the pinned commit.

## Lifecycle

| State | Can move to |
| --- | --- |
| `idle` | `loading`, `closed` |
| `loading` | `ready`, `unloading` |
| `ready` | `generating`, `unloading` |
| `generating` | `ready`, `unloading` |
| `unloading` | `closed`, `quarantined` |

`closed` and `quarantined` are final. `quarantined` means that the backend did not confirm its release, or still had work running a second after it was told to stop. Make a new gateway to load again.

## What is checked, and when

**Before the backend is called.** The profile is a closed document that fixes the runtime, endpoint, model, tokenizer, chat template, quantization, context, memory, limits and seed. A grant must name that exact profile, the current product pin and the current revocation epoch, and must be in date. The device's memory must have been measured, and the model must fit after a 20% reserve.

**After loading.** The backend must report the same six identity fields. Any difference unloads it.

**For each request.** The grant and memory are checked when it starts, and again after the prompt is counted. The prompt must fit in the context together with the full output budget. The number of events, the size of the output, token usage and wall time are all bounded. A caller can also set a smaller input budget. Work that blocks the thread past its deadline is refused when it returns.

**On the answer.** JSON is parsed with repeated keys refused, then checked against a private copy of a closed schema. A tool call must name an offered tool, and its arguments must match that tool's schema. The gateway never runs a tool.

An answer that is merely wrong leaves the model loaded. A protocol error, timeout, crash or lack of memory unloads it. A cancelled request gets one second to stop before the backend is unloaded and quarantined.

Backend error text is never repeated. A backend may name one of the failures in `backend.ts`; anything else becomes `BACKEND_FAILED`.

## Transports

`transport.ts` sends one bounded JSON request to an approved endpoint. `fakeTransport()` answers in this process. `socketTransport()` uses a Unix socket or literal loopback address and has been tested against mock servers only. Both apply the same checks: no redirects, JSON only, and capped request and response sizes. The gateway never sees the transport. It refuses any backend that is not registered as synthetic, so a backend must register only when its transport is a fake.

## Why no real model can run

- The product's admission/v1 has no subject kind for a checkpoint or a runtime, so nobody can approve one.
- The product runner accepts only a fixture model.
- `activation.ts` therefore refuses every other format, and every backend that is not one of this repository's fakes. No flag changes that.

Enabling a real model needs product #614 and #615 to define that authority, then a reviewed change to `activation.ts`. There is no fallback to a remote runtime.

Product PR #806 was still open on 24 December 2026, with head 89dd9f18. It adds a loopback adapter that also loads fixture models only. Its shape matches `productAdapter()`, so it can be adopted when it merges.

## Limits

- Fake backends are recognised by registration inside this process. That stops mistakes, not malicious code already running here.
- Nothing verifies the runtime's `buildDigest`. It is recorded in the profile digest, and a real backend would have to prove it.
- Work that blocks the thread cannot be interrupted, only refused afterwards. Stopping it needs a separate process.
- Token counts come from the backend. The gateway checks them for consistency but cannot recount them.
- Run records leave out prompts and outputs but hold their digests. A short or guessable text can be recovered from its digest.
- The grant is a local fixture contract. Signed admissions belong to #6 and quarantine rules to #5. Their interfaces will replace it.
- The product's fixture registry declares a 16-token context, and its runner does not enforce it. Our conformance profile uses 1,024 so that the 256-token budget fits.
