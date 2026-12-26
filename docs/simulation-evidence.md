# Simulation evidence (#31)

`src/production/simulation` checks numerical claims about motion, sound and light. Everything here is synthetic
or closed-form. It says nothing about a real room, loudspeaker or lamp, and nothing about safety.

## What a claim has to state

Assumptions, boundary, sign convention, solver and version, step, horizon, seed, expected value, reference and tolerance.
`plan` refuses a claim that leaves one out and fixes the set by digest. `report` refuses a plan whose digest changed, so a
tolerance cannot be widened after the result is known. A claim with no observation is `not-run`, and so is an empty report.

## Expected values

| Case | Derivation | Value |
|---|---|---|
| Arrival | 3.43 m / 343 m/s | 10 ms; 480 samples at 48 kHz, 441 at 44.1 kHz |
| Point source, free field | I = P / 4πr² | twice the distance gives 1/4, or −6.02 dB |
| The same with a rigid floor 1 m below | (1/4 + 1/8) / (1 + 1/5) | 0.3125, **not** 1/4 |
| Light on a floor | 900 cd, 3 m up, 4 m across: 900 · 0.6 / 25 | 21.6 lx |
| Evenly bright disc | R² / (R² + d²) | 1/2 at one radius; a point source is 1 % too bright at ten |
| Source moving at 0.1 c towards or away from a listener at rest | 1 / (1 ∓ 0.1) | 1.111 or 0.909 of the pitch |
| Spring, x″ = −ω²x | x₀ cos ωt + (v₀/ω) sin ωt | closed form at every step size |
| String held at both ends | sin(πx/L) cos(πct/L) | closed form |

Decibels need a stated kind: 10·log₁₀ for power and 20·log₁₀ for amplitude.

## Convergence

A solver runs at h, h/2 and h/4. If the error is C·hᵖ then log₂(e₁/e₂) and log₂(e₂/e₃) are both p.

| Verdict | Meaning |
|---|---|
| `converged` | both orders are within 0.2 of the expected one, and the finest error is within tolerance |
| `exact` | every run is right to rounding; no order is claimed |
| `wrong-limit` | the runs agree with each other and not with the reference |
| `unstable`, `wrong-order`, `above-tolerance`, `below-rounding` | refused, with the reason |

Fewer than three levels, uneven halving, a reference that is not a number, and a solver used as its own reference are all refused.
A refinement of one solver does not support a claim about another.

| Solver | Order | Stable while |
|---|---|---|
| explicit Euler | 1 | never, for an undamped spring |
| semi-implicit Euler | 1 | ω·h < 2 |
| velocity Verlet | 2 | ω·h < 2 |
| RK4 | 4 | ω·h < 2√2 |
| leapfrog wave | 2 | c·dt/dx ≤ 1 |

The tests run just below and just above each limit. The same string solved with free ends instead of fixed ends does not converge to the reference, which shows that the boundary is part of the claim.

## Product libraries at `0c376906`

The product's render-and-simulation and audio oracle libraries and its listener were loaded from Git and compared with the closed forms.

| Candidate | Result |
|---|---|
| Three integrators | expected order at three levels |
| Floor radiance | inverse square and cosine hold |
| Sample clock | 480 samples for 10 ms at 48 kHz |
| Listener gain | halves with doubled distance between 1 m and 50 m. **It is constant inside 1 m and beyond 50 m by design**, so inverse square must not be claimed there |

## Receipts

At the pin `0c376906` the v1 domain receipt has no domain for rendering or simulation, so `scenographist.render-sim-oracle/1` is refused and
these reports stay outside the envelopes.

Product pull request 969 was merged after the pin, as `7068ed70`. It adds `sceno.intelligence.domain-receipt/v2` with the domains `render` and
`simulation`. It was run here on product `76a14e65` with pull request 1053 added: 163 of 163 cases passed and were verified by replay, among
them 116 measurements of the render oracle and 47 of the simulation oracle. That receipt says of itself: environment `software`, backend
`cpu-reference`, no receiver. This repository holds no record of that run, so the numbers cannot be
checked from here. It is a check of arithmetic, not of a room, a lamp or a GPU.

This repository still takes v1 only. When the pin moves past `7068ed70`, the test that expects the refusal fails, and v2 has to be read on purpose.

```bash
npm test -- tests/production/simulation/simulation.test.ts
```

```bash
SCENO_PRODUCT_PATH=../scenographist SCENO_PRODUCT_MODULES=.scratch/product-modules npm test -- tests/production/simulation/product.test.ts
```

Observed: 13 and 4 tests, all pass.

## Limits

- No room acoustics, air absorption, directivity, diffraction or interference. The floor case adds energy only.
- The unit check compares dimensions. A value in millimetres that is labelled as metres still looks like a length.
- The tolerances were chosen by the author of the checks. An independent reviewer should confirm them.

## Roll back

Revert the commit. Only `src/production/simulation`, its tests and this page change.
