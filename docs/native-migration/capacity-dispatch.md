# Local service capacity fixture

The optional service dispatch hook runs after authentication, validation and the replay claim. It binds a configured account and project to demand supplied by the host. A signed request cannot choose the queue level or reservation size. Queue time uses the original signed time allowance. The ordinary service has no dispatch hook by default.

The host uses one capacity gate and one physical-memory ledger. It reserves resident process memory before load and temporary work before execution. The gate can share that ledger with a geometry worker. The request keeps its reservation when termination cannot be confirmed. Resident memory is released after confirmed exit. Before a restarted host admits work, its supervisor or operator must reconcile prior workers. The fixture does not persist the live ledger or grant recovery authority.

```sh
SCENO_CAPACITY_INTEGRATION=1 SCENO_COMPUTE=/absolute/path/to/sceno-compute \
  node bin/run-tests.mjs tests/integration/capacity/dispatch.test.ts
```

This mode requires the compiled Rust worker and working Bubblewrap. It signs a request to the actual local HTTP service and runs a real confined no-weight worker, alongside a Rust mesh check with independently counted output. The smaller configured fixture budget queues the competing request. A connection that closes while queued never reaches inference. The test verifies one native request spend, no second dispatch during replay, and the final memory settlements. The receipt separates tracked reservations, supervisor peak RSS, sampled geometry RSS and in-process control-path overhead. These are fixture observations on the test host.

Roll back by leaving the dispatch option unset. Keep the hardware and recovery gates disabled until the integration receives independent review and any activation is explicitly approved.
