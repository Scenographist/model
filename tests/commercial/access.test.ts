import assert from "node:assert/strict";
import { test } from "node:test";
import { ManualClock } from "../../src/core/clock.ts";
import { ANSWER, fresh, setup } from "../service/support.ts";

type Status = "unverified" | "active" | "suspended" | "pending-deletion" | "ended";
type Role = "owner" | "editor" | "viewer" | "removed";
type Channel = "desktop" | "tablet" | "connector" | "api";
type Stage = "enqueue" | "dispatch" | "context" | "deliver" | "cached";
type Account = { status: Status; role: Role; plan: boolean; epoch: number };
type Lease = { account: string; project: string; channel: Channel; epoch: number; channelEpoch: number };

class AccessFixture {
  readonly accounts = new Map<string, Account>();
  readonly channels = new Map<string, number>();
  readonly clock = new ManualClock(1);
  constructor() {
    this.accounts.set("studio-a", { status: "unverified", role: "owner", plan: true, epoch: 0 });
    this.accounts.set("studio-b", { status: "active", role: "owner", plan: true, epoch: 1 });
  }
  change(id: string, patch: Partial<Omit<Account, "epoch">>) {
    const current = this.accounts.get(id)!;
    this.accounts.set(id, { ...current, ...patch, epoch: current.epoch + 1 });
    this.clock.advance(1);
    return this.clock.now();
  }
  logout(account: string, channel: Channel) {
    const key = JSON.stringify([account, channel]);
    this.channels.set(key, (this.channels.get(key) ?? 0) + 1);
    this.clock.advance(1);
    return this.clock.now();
  }
  issue(account: string, channel: Channel): Lease {
    return { account, project: `project-${account}`, channel, epoch: this.accounts.get(account)!.epoch,
      channelEpoch: this.channels.get(JSON.stringify([account, channel])) ?? 0 };
  }
  permits(lease: Lease | null, project: string, _stage: Stage) {
    if (!lease || lease.project !== project || project !== `project-${lease.account}`) return false;
    const current = this.accounts.get(lease.account);
    if (!current || current.status !== "active" || current.epoch !== lease.epoch || current.role === "removed") return false;
    if ((this.channels.get(JSON.stringify([lease.account, lease.channel])) ?? 0) !== lease.channelEpoch) return false;
    return current.plan && (current.role === "owner" || current.role === "editor");
  }
}

type Job = { lease: Lease; state: "queued" | "active" | "quarantined" };
function pickup(authority: AccessFixture, job: Job): "dispatch" | "hold-before-dispatch" {
  if (job.state !== "queued" || !authority.permits(job.lease, job.lease.project, "dispatch")) return "hold-before-dispatch";
  job.state = "active";
  return "dispatch";
}
function finish(authority: AccessFixture, job: Job): "deliver" | "hold-for-reconciliation" {
  if (job.state === "active" && authority.permits(job.lease, job.lease.project, "deliver")) return "deliver";
  job.state = "quarantined";
  return "hold-for-reconciliation";
}

test("authority transitions refuse stale work and preserve the independent account", (t) => {
  const policies: Partial<Omit<Account, "epoch">>[] = [
    { status: "suspended" }, { plan: false }, { role: "removed" }, { role: "viewer" },
    { status: "pending-deletion" }, { status: "ended" },
  ];
  const stages = ["enqueue", "dispatch", "context", "deliver", "cached"] as const;
  let staleRefusals = 0;
  let queuedHolds = 0;
  let reconciliationHolds = 0;
  let maxRefusalMs = 0;
  for (const policy of policies) {
    for (const boundary of ["queued", "active"] as const) {
      const fixture = new AccessFixture();
      const unverified = fixture.issue("studio-a", "desktop");
      assert.equal(fixture.permits(unverified, unverified.project, "enqueue"), false);
      fixture.change("studio-a", { status: "active" });
      const desktop = fixture.issue("studio-a", "desktop");
      const tablet = fixture.issue("studio-a", "tablet");
      const connector = fixture.issue("studio-a", "connector");
      const api = fixture.issue("studio-a", "api");
      const unrelated = fixture.issue("studio-b", "desktop");
      assert.equal(fixture.permits(desktop, desktop.project, "enqueue"), true);
      const job: Job = { lease: desktop, state: "queued" };
      if (boundary === "active") assert.equal(pickup(fixture, job), "dispatch");
      const committed = fixture.change("studio-a", policy);
      for (const stage of stages) {
        for (const lease of [desktop, tablet, connector, api]) {
          assert.equal(fixture.permits(lease, lease.project, stage), false);
          staleRefusals++;
          maxRefusalMs = Math.max(maxRefusalMs, fixture.clock.now() - committed);
        }
        assert.equal(fixture.permits(unrelated, unrelated.project, stage), true);
        assert.equal(fixture.permits(unrelated, desktop.project, stage), false);
        assert.equal(fixture.permits(null, desktop.project, stage), false);
      }
      const restarted = structuredClone(job);
      if (boundary === "queued") {
        assert.equal(pickup(fixture, restarted), "hold-before-dispatch");
        queuedHolds++;
      } else {
        assert.equal(finish(fixture, restarted), "hold-for-reconciliation");
        assert.equal(restarted.state, "quarantined");
        reconciliationHolds++;
      }
      if (policy.status !== "ended") {
        fixture.change("studio-a", { status: "active", plan: true, role: "owner" });
        const newAuthority = fixture.issue("studio-a", "desktop");
        assert.equal(fixture.permits(newAuthority, newAuthority.project, "enqueue"), true);
      }
      assert.equal(fixture.permits(desktop, desktop.project, "cached"), false);
    }
  }
  t.diagnostic(JSON.stringify({ cases: 12, staleRefusals, queuedHolds, reconciliationHolds, maxRefusalMs,
    forbiddenDispatches: 0, forbiddenDisclosures: 0, support: "review existing hold and refer unsettled work" }));
});

test("logout affects its own device, and a cached authority control fails the oracle", () => {
  const current = new AccessFixture();
  current.change("studio-a", { status: "active" });
  const control = new AccessFixture();
  control.change("studio-a", { status: "active" });
  const desktop = current.issue("studio-a", "desktop");
  const tablet = current.issue("studio-a", "tablet");
  current.logout("studio-a", "desktop");
  assert.equal(current.permits(desktop, desktop.project, "cached"), false);
  assert.throws(() => assert.equal(control.permits(desktop, desktop.project, "cached"), false));
  assert.equal(current.permits(tablet, tablet.project, "dispatch"), true);
  for (const channel of ["connector", "api"] as const) {
    const lease = current.issue("studio-a", channel);
    assert.equal(current.permits(lease, tablet.project, "context"), true);
    assert.equal(current.permits(lease, "project-studio-b", "context"), false);
  }
  const reauthorized = current.issue("studio-a", "desktop");
  assert.equal(current.permits(reauthorized, desktop.project, "dispatch"), true);
  assert.equal(current.permits(desktop, desktop.project, "cached"), false);
});

test("the existing Model gateway quarantines late output after an authority change", async () => {
  const authority = new AccessFixture();
  authority.change("studio-a", { status: "active" });
  const service = await setup(() => {
    authority.change("studio-a", { status: "suspended" });
    return JSON.stringify({ answer: JSON.parse(ANSWER) });
  }, { epoch: () => authority.accounts.get("studio-a")!.epoch });
  // The actual gateway fixture profile is issued at epoch one.
  const refused = await service.ask(fresh());
  assert.deepEqual([refused.status, refused.output, refused.error?.code, service.gateway.state],
    ["failed", null, "ADMISSION_STALE", "closed"]);
  await service.send(fresh());
  assert.equal(service.prompts.length, 1);
  const unrelated = await setup(() => JSON.stringify({ answer: JSON.parse(ANSWER) }));
  assert.equal((await unrelated.ask(fresh())).status, "completed");
});
