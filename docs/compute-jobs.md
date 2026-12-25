# GPU jobs

`src/production/compute/` is the contract for work that needs a GPU, with a fake provider behind it. Nothing runs on a GPU, contacts a provider or costs money. Issue #27.

```bash
npm run --silent cli -- compute --offline --fixture
```

## Asking for work

A job names a recipe from a fixed list and pins its image, its inputs by SHA-256, its device class, and its time and byte limits. Parameters are choices, bounded numbers or flags, so there is no field that could hold code, a command, a URL or free text. The monetary ceiling must be zero.

The same request with the same key always returns the same job, even after it finished or was cancelled. The same key with a different request is refused. A refused request creates no job, takes no queue place and uses no device time.

Inference, offline rendering, conversion, simulation and reconstruction each have a queue. An interactive browser preview is not a job.

## States

| State | Can move to |
| --- | --- |
| `queued` | `leased`, `cancelled`, `expired` |
| `leased` | `running`, `queued`, `cancelled`, `failed`, `expired` |
| `running` | `completed`, `queued`, `quarantined`, `cancelled`, `failed`, `expired` |
| `completed` | `admitted`, `quarantined` |

The other five are final. A job goes back to `queued` when its lease runs out or its device resets, once. The time budget covers both attempts.

- **Fencing.** Each lease has a higher epoch than the last and its own random token, and ending a lease raises the epoch again. Anything a worker sends for an ended lease is refused, so cancelled work cannot come back and a result cannot be delivered twice.
- **Storage.** Each attempt has its own temporary storage. If it cannot be emptied, the device and the result are both quarantined.
- **Draining.** When a job is taken from a device, the device gets no more work until the host resets it, because the old work may still be running.
- **Checks on a result.** The files must be exactly the ones the recipe lists, match the claimed digests and sizes, and start with the right bytes. The device must be the one that holds the lease.

## CPU fallback

A CPU takes a GPU job only if the job allows it, the recipe supports it, and no device of the wanted class is idle or busy with enough free memory. A busy GPU is worth waiting for. A draining or quarantined one may never come back. The lease, status and receipt then say `executesOn: cpu` and `cpuFallback: true`, next to the class that was asked for.

## What stays separate

`completed` means that the files passed these checks. `admitted` records that somebody other than the submitter accepted that exact receipt, and who. Neither attaches a result to a scene or settles a credit, and this code has no function that could.

## Limits

- This is a model of the rules, in memory and in one process. A real provider needs durable, atomic storage for the same transitions.
- Device reports are synthetic. A report that claims to be measured is refused, because nothing here could check it.
- Names of submitters, reviewers and devices are not authenticated.
- The file check covers digest, size and leading bytes. It does not parse the format or judge the content.
- Input files are bound by digest only. How a worker fetches them is not defined.
- The interfaces of #5 and #26 were not merged when this was written. Quarantine and render comparison should move to theirs.
