# Composing and releasing the broker

Issue #106. Part A composes and tests the broker offline. The owner selected a
separate package for one sandbox process with a local file journal in #72.
Part B still needs a named deployment, commissioned host adapters and an
independent build of the exact package. [Recorded sandbox decision](https://github.com/Scenographist/model/issues/72#issuecomment-8105892191)

## Parts

| File | Does |
|---|---|
| `compose.ts` | `Deployment`, a `BrokerPort` for one project and environment: catalogue (#73), scope from policy, transport (#82), audit, cache |
| `wires.ts`, `http.ts` | Two provider clients with the same behaviour, and the one door they leave through |
| `release.ts` | The manifest of a package, its digest and its build graph |
| `installation.ts` | Install, upgrade and roll back |
| `activation.ts` | The gate to a real provider |
| `ledger.ts` | Lets the ledger of #84 keep the audit trail |
| `policed.ts` | Puts the policy engine (#83) and its ledger (#84) in front of a deployment |

## Where the boundary is

The host is a process with its own identity. It alone has:

- the policy engine, provider identifiers and references (`authorize`, `refs`, `supply`)
- the credentials (`credentials.lease`, asked right before each request)
- the network (`HttpPort.send`). This repository has none
- the sessions (`deployment.sessions`), the audit store and the installation policy

A caller has a tool name, an input and a session object that it cannot make.
An adapter gets `deployment.port`, which can call and nothing else.
There is no default token, no shared cache, no way to name an address, and no
operation that runs a request of the caller's own.

A product gives its own profile and policy as `authorize` and `Configuration`.
It gets nothing from the permissions that the product itself has. A scope that
is about another project, subject, environment, policy or credential generation
than the session is refused, whoever made it. The scope is copied first, so a later
change of it does nothing.

## Which client

| | Fixed REST | Official SDK, `cloudflare` 5.2.0 |
|---|---|---|
| Adapter | `fixedWire(http)` | `sdkWire((o) => new Cloudflare(o), http)` in the host |
| Requests, results, attempts, errors | The same | The same |
| Adds dependencies | None | 7, among them `node-fetch` |
| Use it when | Always possible. The package then needs no pin | The host wants the vendor's client, for example for uploads |

What the real SDK did is in
[sdk-observed.v1.json](../../../contracts/cloudflare/architecture/broker-release/sdk-observed.v1.json).
It ran in a folder outside this repository with an injected sender, so no
request left the process. Four things matter:

- It sends up to three times on 408, 409, 429, 5xx and lost connections, writes
  included. The adapter sets `maxRetries: 0`, and `singleOrigin` refuses a
  second request of any client.
- It reads tokens and the base address from the environment. **A key and e-mail
  found there win over a token that was passed in.** So the adapter gives every
  option, and refuses a request with any other credential or address.
- Its errors hold the provider's text. The adapter never lets it see an answer.
- With `DEBUG=true` it logs the token. The host must not set that.

Whatever the client writes is compared with what the operation was compiled to:
method, address and body. Anything else is refused as `WRONG_REQUEST`.

A client that was made without an activation sends to `https://provider.invalid`, a
name that cannot exist. One that was made with an activation carries it, and a
deployment refuses it for any other package, project or label. A `provider` source
takes no other client.

Redirects are not followed: the port is told `manual`, and the transport treats
a 3xx as a failure.

## Release manifest

[package.v1.json](../../../contracts/cloudflare/architecture/broker-release/package.v1.json)
is a proposal. A manifest holds the version, contract, profile schemas, the
state versions it reads and writes, exact pins with their integrity, the
commit, the digest of the catalogue, and the digest of every file.

`verifyRelease(manifest, files, published)` needs a digest that came another way,
such as the approving pull request. Without one it answers `NO_INTEGRITY_PROOF`.
`verifyGraph(release, files, importsOf)` follows every import from the `entry` of the
manifest. It refuses a file that is missing, code that nothing needs, and any module
but `node:crypto` and `node:util`. It also refuses an import that leads out of the
package, one whose name cannot be read, `eval`, `require`, `process.getBuiltinModule`,
the environment and `fetch`, native code, and a `package.json` with scripts. The
parser comes from the host and is tried on known text first. `importsOf` of
`boundary/scan.ts` (#72) fits; `ts.preProcessFile` does not, because it skips an
import with a computed name.

## Install, upgrade, roll back

```ts
installation.install(release, configuration);
installation.upgrade(next, { ...configuration, revision: 2 }, installation.running);
installation.rollback(installation.running);
```

- A step names the package and the configuration that the operator believes are
  running, or is `STALE`. An operator should pass what they last saw, not ask for it
  in the same moment as in the example.
- A step is refused while a write is under way or its outcome is unknown. The
  installation knows the writes of this process itself: from the permission to the end,
  and with an unknown outcome until the host calls `reconciled(auditId)`. After a
  restart only the `openWrites` of the host knows them.
- A package that cannot read every record version that was ever written here is
  refused, in both directions. There is no migration yet, so there is no way back
  over such a change.
- A changed configuration needs a revision that was never used. Another project or
  environment needs its own installation.
- A rollback restores the package **and** its configuration. There is one step back.
- Each step ends every session, continuation and cached answer from before it. A read
  that is under way is denied, sends nothing more, and its record says `denied`.
- A step that is refused or fails changes nothing.
- The quiet time that the provider asked for, and the requests under way, count on for
  a credential after a step.

## Time and records

- The policy engine and each audit record have five seconds. The deadline of a
  request starts after the policy engine has answered.
- A session is checked again after the policy engine, and around the lease of the
  credential and the claim of a write.
- A write ends every answer that was kept before it, and nothing is kept while one is
  under way or its outcome is unknown. A change that is made elsewhere is only seen
  when `cacheMs` is over.
- A cached answer needs a lease too, so taking a credential back takes effect at once.
- Every refusal and every cached answer is recorded, with the digest of its input.
  Only an envelope without a valid request id is rejected without a record, because
  nothing could be answered.

## The rehearsal

[upgrade.v1.json](../../../contracts/cloudflare/architecture/broker-release/upgrade.v1.json)
is the rehearsal. The test runs it.

## Activation

`new Deployment` takes a simulated source, or a provider with an `Activation`.
`activate` gives one only when all of this is true, and lists everything that is not:

1. The owner has chosen a host, in a public record. This repository can never be it.
2. The package was verified, its imports were followed, and it was built for that host.
   The official SDK can only be used if the package pins exactly the reviewed version.
3. The catalogue was compiled with review records and is the package's own, with the same list of operations.
   Each callable operation has evidence that was read at the provider, for its route and
   for its permissions. The catalogue calls such an operation `offline`: it has no word
   for more, and this gate decides.
4. The installation policy, kept apart from the package, names this package and this configuration.
5. Each item of [the checklist](../../../contracts/cloudflare/architecture/broker-release/activation-checklist.v1.json)
   is confirmed for this package by a named reviewer who is not its author. The digest
   of that list is in the code, so a shorter one is refused.

The gate checks that somebody confirmed, not that it is true. It is no substitute
for the host's own access control.

**A success:** `dns.records` through the simulator answers `ok`, with one attempt
and one audit record.

**A refusal:** `activate({ host: null, … })` throws `HOST_UNDECIDED` before
a sender can run. The decision record for the sandbox shape does not supply
the installed package, scoped credentials, provider observations or the
independently reviewed confirmations. Keep the synthetic rehearsal and
real package receipts separate.

## Tested with

| Issue | How | Result |
|---|---|---|
| #102 at `664c820` | Its suite, on the broker composed here, in all six profiles | 348 tested, 0 failed, 116 that do not apply, 6 blocked: two planners (#89), and four permissions that are proposals |
| #94 at `5bacdd4` | A tool call through its gateway, in two pages, then after an upgrade | Passes. The upgrade ends the session |
| #75, #83 and #84 at `50c20b9` | `policed`, with their real authority, engine and ledger over the simulator | See below. Also `ledgerAudit` alone, for reads and refusals |

## With policy and ledger

`policed({ … })` returns the ports for `new Deployment` and, with `over(deployment)`,
the way in for an adapter. One call is then one action of the ledger's
`AuditedPolicy`: decided, recorded and, for a write, reserved before the broker runs.

- Calls that go around it get no scope, credential or claim. They are refused, in the same ledger.
- The secret stays inside `use` of #75 while the call runs, and is opened again before
  each request. A stop or a revocation between two requests ends the call. An answer that
  repeats the secret is withheld.
- The caller cannot name a plan. The host finds the approved one with `approvalOf`,
  and with it the digest of the input that the approver saw (`approvedInput`). Any other
  input counts as not approved, and does not use the approval up.
- A write whose answer is lost is read back at once. While its outcome is unknown the
  package stays in place. `settle(session, auditId)` reads again and releases it.
- If the readback finds that the write took effect, or if a request is repeated, the
  answer is gone. The result is `unknown` with the warning `applied`, and for a repeat
  `duplicate` with the first record in `evidenceRefs`. `applied` means that it is done:
  nobody has to send it again.

The caller gets the audit id of the ledger. A partial answer is kept there as
`succeeded`: the ledger has no word for it. `ledgerAudit` adds the reason `OTHER`.

For writes from a plan of #89, `host/` adds the plan store, the read of a target's state
and the executor: see [the planner on the real policy and ledger](planner-host.md). The tests
use invented plans, approvers and keys.

Cost, seen once on the development container: 0.6 ms to start a deployment, 0.3 ms for a
cached call. This says nothing about a real provider.

## Not proven here

- All evidence is simulated. No request was sent to Cloudflare.
- A digest shows that files are the same, not who built them. A signature or a
  second build is part of the checklist.
- Two deployments in one process share its memory. Real isolation between
  projects needs a process for each.
- Installation state is in memory. The host has to store it.

## Roll back

Revert the commits of #106. Nothing outside its paths uses them.
