# Operation handbook

The [handbook](../../../contracts/cloudflare/handbook/reference/handbook.md) lists
Cloudflare operations: what each asks the provider, what it needs, what it answers
and how it refuses. Operations come from the
[catalogue](../architecture/catalog.md). `index.v1.json` next to it holds them for
programs, with their full schemas. There, `availability` says whether an operation
can be called. `feature` is only what its owner wrote, also before a review.

**The committed files cover the stand-in operations of the catalogue only.** To see
those of the other issues too, merge their fragments and generate it again. The purposes of the tools,
the words people use and the list of what is not supported are written by hand, in
`families.v1.json`.

Everything runs on made-up data. There is no live operation, and no permission
name was confirmed with the provider yet.

## Try it, without a token

You need the repository and Node 22.18 or a later 22.x release.

```bash
npm ci
```

```bash
node --disable-warning=ExperimentalWarning --import ./src/testing/deny-network.ts src/cloudflare/handbook/reference/quickstart.ts
```

The walkthrough works in memory only, and the `--import` blocks the network of the
process. The broker in it answers a read with the example of the handbook. So it
checks the way of a request and its answer, not an implementation:

1. It issues a session for one agent of a made-up project, `demo`.
2. It sends the example of every available read and checks the answer against its
   schema: `call it with its example (inventory.list/zone): ok`. A write is refused,
   since there is no provider.
3. It makes the same call from another project. That is refused, without saying
   whether the target exists: `the same call from another project
   (inventory.list/zone): denied DENIED`.
4. It adds an account to the request, and calls a tool that does not exist. Both
   are refused.
5. It lets the sessions end, and calls once more. That is refused.

The last line says how many calls were recorded. It ends with exit code 1 if anything is different from the handbook.

The project here is a stand-in, so enrolling one and removing it again are not
shown. Enrolment with a signed profile is #75, and its operation is #105.

## Generate it

```bash
node --disable-warning=ExperimentalWarning src/cloudflare/handbook/reference/generate.ts
```

| Option | Effect |
| --- | --- |
| `--check` | Writes nothing. Names each file, operation and field that is out of date, and ends with exit code 1. `familiesDigest` stands for a change in `families.v1.json` |
| `--seeds` | Covers the stand-ins only. Without it, every fragment in the checkout |
| `--out <folder>` | Writes somewhere else, for example to look at the result first |

Once a real fragment is merged, `--check` fails until the files are generated again.
`npm test` does not fail for that, so that the pull requests of others are not held
up: it compares the committed files with the stand-ins as long as they cover only
those, and builds the handbook of all fragments in memory. So run `--check` after
each merge of a fragment.

## Words

| Word | Meaning |
| --- | --- |
| Tool | A name that an agent can call, for example `inventory.list` |
| Variant | One operation of a tool, chosen by a field of the request: `inventory.list/zone` |
| Alias | What people say for an operation. It cannot be called |
| Planned | An issue describes it, and no fragment defines it |
| Offline | Works against fakes. There is nothing beyond that in version 1 |
| Not available | It has a fragment, and is disabled, changed since its review, or uses something that is |
| Removed | A review record names it, and no fragment defines it any more |
| Internal | Only other operations use it |
| Candidate permission | A name that is thought to be right. A real grant must be checked first |
| Risk | `L` local, `R` read, `S` sensitive read, `D` development write, `H` needs a person, `X` destructive |

## Extend it

1. Add the operation to your own fragment, as the
   [catalogue](../architecture/catalog.md) describes. Then generate the
   handbook again.
2. If its tool is new, add it to a family in
   `contracts/cloudflare/handbook/reference/families.v1.json`, in a pull request to
   the owner of #104. Until then it is listed under "Not in a family yet".
3. Do not write to `handbook.md`. A better description belongs in the fragment.

## When something is wrong

| You see | Do this |
| --- | --- |
| `Out of date`, with an operation and a field | Generate again and read the difference. A changed permission, route or risk needs a review |
| An operation is `changed since its last review` | Its pull request has to add a review record. See the catalogue |
| `INVALID_CATALOG` with `EXAMPLES`, or `INVALID_EXAMPLE` | The example does not fit its own schema. Fix the fragment |
| `INVALID_CATALOG` with `LOOKS_REAL`, or `UNSAFE_TEXT` | Something looks like a token, an identifier, a mail address or a home folder. Use a made-up value. Only some patterns are known, so a review still has to look |
| `UNSAFE_TEXT` with the name of an operation | One of its short names has a backtick or a `\|` in it |
| `FAIL` in the walkthrough | The fake broker and the example disagree. That is a defect, so report it |

## Not here yet

- **Storage, security and monitoring have no example.** Their operations are in
  other pull requests. #104 asks for two in each family.
- **Every refusal reads the same**, `DENIED`. The caller must not learn why, so the
  reason is only in the audit trail.

To undo this change, revert its commits. Nothing else uses these files.
