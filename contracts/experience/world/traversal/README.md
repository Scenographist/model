# Frozen traversal reference

Version `scenographist.traversal/1` is an immutable, metric Y-up review scene tied to
project, frozen take digest, revision, review purpose and expiry. This slice uses authored
rectangular walkable cells, floor IDs, explicit shared-edge portals, height limits and
registered collision proxy asset digests. The display detail asset has a separate digest.
The geometry must be supplied from a reviewed proxy manifest. A visually complete cell
on its own never supplies collision authority.

The visitor is conservatively bounded by a square of width twice the declared radius,
extruded to the declared height. Sweeps check obstacle slabs over every segment. Each
portal uses a normal approach over the final radius on both sides, with an explicit
shared-edge opening. The reference refuses ramps, stairs and transitions to another
floor. Each unreachable stop requires an explicit alternate view. Labels and captions
are retained in the stop record, including when a proxy or detail tier is unavailable.

The offline cache reserves exact proxy or detail bytes before issuing one transfer.
Its active proxy remains pinned, with detail evicted first under pressure. A cell
cannot be crossed until both the current and destination proxy are verified. Validate
scope and expiry at request, completion and crossing. Ticket epochs invalidate late
arrivals after cancellation or movement. Cancelled reads retain their reservation until
the adapter confirms disposal. The fixture profile allocates 64 resident
plus reserved bytes, one in-flight request, a synthetic link of eight bytes per tick,
and 32 bytes per collision proxy. These tiny budgets are for the deterministic fixture.
They are independent of browser, GPU and production bandwidth qualification.

Keyboard, touch and gamepad tests exercise normalized events. The Product viewer owns
actual control events and data loading. Roll back by cancelling pending work and reopening
the frozen take or selecting its plan. The reference does not certify accessibility,
egress or venue safety.
