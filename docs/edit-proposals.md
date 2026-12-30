# Draft scene edits (#22)

Reads a structured edit request, tries it on a copy of a frozen scene and says what
it would do. Nothing is sent, committed or rebased.

```ts
const proposer = await openProposer(contract, authority);
const result = proposer.propose(request, snapshot, { graph });   // draft | needs-answers | abstained | refused
const check = proposer.revalidate(draft, liveSnapshot);           // again, right before a person sees it
```

## The request

It names the scene, project, base revision and scene digest, keeps the person's words,
and lists `mayChange`: the objects and fields that may differ afterwards (`*` to add or
remove, `setting:<key>` for settings). Actions are `move`, `resize`, `rename`,
`reparent`, or another product operation with its units stated. A request can also
abstain.

Words with a length are read by the product: `resolveMeaning` for moves and
`workspacePlan` for sizes. A missing unit, a "left" without a point of view, an estimate,
an unknown object or an anchor that also moves comes back as a question. Nothing is
assumed.

## A draft

The authority sees both the requested object IDs and any fixtures that the
product carries with them. After the dry run, the proposer checks the actual
affected object IDs before releasing a draft. The same checks run again at
handoff.

- `batch`: exactly the product's shape. The envelope and all evidence stay beside it.
- `changes`: field by field with units. `collateral`: fixtures that must move with their
  lighting position.
- `protected`: locked objects, and a digest of everything else, equal before and after.
- `geometry`: boxes before and after, new box overlaps, leaving the scene bounds.
- `rules`: authored requirements before and after.
- `dependents`: cues, routes, points of interest and other records that point at a changed
  object, when an experience graph is given.
- `unresolved`, `notEvaluated`: what a person still has to decide.
- `compensation`: an inverse batch, played back and compared by content, or the reason
  there is none. It fits one digest only.
- `committed: false`. The predicted revision number is a prediction.

## Refused

| Case | Code |
|---|---|
| Older base revision | `stale-revision`, server status 409 |
| Same number, other content | `snapshot-mismatch` |
| Move, resize or remove a locked object | `object-locked` |
| Unlock on the way | `lock-change` |
| Parent cycle, duplicate id, material in use, CAD recipe | the product's own code |
| Any field outside `mayChange` | `unintended-change` |
| One bad operation among good ones | the whole batch |
| No right, or right withdrawn before handoff | `not-permitted` |
| Draft edited after it was made | `proposal-altered` |

## Undo is not always possible

- No product operation removes a setting, so an edit that creates one cannot be undone.
- An edit that also locks the object cannot be undone without lifting that lock.
- Undoing a removal puts the object at the end of the list. `reordersObjects` says so.
- The server may mark model-proposed objects "visual only" when it commits. No operation
  sets that back.

## Limits

- A valid draft does not show that the person meant it, or that it is safe, reachable or
  buildable.
- Box overlap is not collision, and the check does not know what is meant to touch.
- Rights come from an injected `ProposalAuthority`. There is no default grant.
- Tests use synthetic scenes and one CAD placeholder.

## Check and roll back

```bash
SCENO_PRODUCT_PATH=../scenographist npm test -- tests/scene/proposals/proposals.test.ts
```

Revert the commit to roll back. It also changes the key order of the scene that
`SceneContract.dryRun` returns: the product's `replacementOps` compares values as text,
so sorted keys made it resize every object.
