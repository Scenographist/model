# Bursty capacity replay

```sh
node bin/run.mjs scripts/capacity-replay.ts --offline --out .scratch/contention.json
node bin/run-tests.mjs tests/runtime/capacity/contention.test.ts
```

The unchanged small and large plans are the controls. The new frozen grid uses three seeds, all three contexts and one, two, four and eight lanes. Editing arrivals bunch into bursts. Repeated prefixes are local to one synthetic scope and affect prefill only when that scope's model is warm. The virtual service rate changes within each wave. One synthetic scope is revoked near the end. Queued work is rechecked and cancelled or revoked running work retains its reservation through the simulated terminal event.

The three arms use identical arrivals. The incumbent runs the ordinary capacity gate. Warm affinity only breaks non-aged ties at the same priority level. The reservation arm brings near-deadline work forward ahead of unaged work and withholds capacity when machine limits prevent it from starting. Aging and permission checks still apply. The experiment is opt-in from this replay. Live service policy is out of scope.

The grid uses the simulator's virtual model residency. A companion test sends identical synthetic prefixes through `serveWithin` and `WarmPool` under each policy while a geometry job holds the only compute slot. A warm request in one project reuses its own worker, a second project starts a separate worker, and the original grant cannot serve the other project. Both workers and the geometry job use the same test ledger.

The receipt records p50, p95 and p99 with required sample counts, queue, load, prefill and execution phases, useful completions, starvation counts, the highest observed per-scope reservation, and refusal reasons. The completion interval is a clipped Student t interval across three seed-level completion shares. With fewer observed seeds it remains unavailable. Saturation is the last contiguous load meeting the original objectives on all seeds. The separate lost-child control proves that unconfirmed memory remains charged.

This is virtual time over synthetic service rates. It provides no hardware, heat, model, cost or purchasing measurement. Keep the experiments disabled for actual serving until separate measurement and review. To remove the experiment, revert its replay and optional gate configuration.
