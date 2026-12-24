# Operation handbook

The [handbook](../../../contracts/cloudflare/handbook/reference/handbook.md) lists
every Cloudflare operation that agents can call: what it asks the provider, what
it needs, what it answers and how it refuses. It is generated from the
[catalogue](../architecture/catalog.md), so it cannot say something else than the
code does. `index.v1.json` next to it holds the same for programs.

Everything runs on made-up data. There is no live operation, and no permission
name was confirmed with the provider yet.

## Try it, without a token

You need the repository and Node 22.18 or a later 22.x release.

```bash
npm ci
```

```bash
node --disable-warning=ExperimentalWarning src/cloudflare/handbook/reference/quickstart.ts
```

The walkthrough works in memory only:

1. It enrols a made-up project, `demo`, with a session for one agent.
2. It calls every available tool with the example of the handbook and compares the
   answer: `call it with its example (inventory.list/zone): ok`.
3. It makes the same call from another project. That is refused, without saying
   whether the target exists: `the same call from another project
   (inventory.list/zone): denied DENIED`.
4. It adds an account to the request, and calls a tool that does not exist. Both
   are refused.
5. It lets the session end and takes the project down.

The last line says how many calls were recorded and that none left the process.
It ends with exit code 1 if anything is different from the handbook.

The project here is a stand-in. Real enrolment, with a signed profile, is #75, and
its operation is #105.

## Generate it

```bash
node --disable-warning=ExperimentalWarning src/cloudflare/handbook/reference/generate.ts
```

| Option | Effect |
| --- | --- |
| `--check` | Writes nothing. Names each operation and field that is out of date, and ends with exit code 1 |
| `--all` | Covers every fragment in the checkout, not only the stand-ins |
| `--out <folder>` | Writes somewhere else, for example to look at the result of `--all` |

The committed files cover the stand-ins only. Otherwise each new fragment on
another branch would make them stale. `npm test` checks them, and also builds the
handbook of all fragments in memory. When the first real fragments are merged,
generate the files with `--all`, and let the test compare that.

## Words

| Word | Meaning |
| --- | --- |
| Tool | A name that an agent can call, for example `inventory.list` |
| Variant | One operation of a tool, chosen by a field of the request: `inventory.list/zone` |
| Alias | What people say for an operation. It cannot be called |
| Planned | An issue describes it, and no fragment defines it |
| Offline | Works against fakes. There is nothing beyond that in version 1 |
| Not available | It has a fragment, and is disabled, changed since its review, or uses something that is |
| Internal | Only other operations use it |
| Candidate permission | A name that is thought to be right. A real grant must be checked first |
| Risk | `L` local, `R` read, `S` sensitive read, `D` development write, `H` needs a person, `X` destructive |

## Extend it

1. Add the operation to your own fragment, as the
   [catalogue](../architecture/catalog.md) describes. It then shows up by itself.
2. If its tool is new, add it to a family in
   `contracts/cloudflare/handbook/reference/families.v1.json`, in a pull request to
   the owner of #104. Until then it is listed under "Not in a family yet".
3. Do not write to `handbook.md`. A better description belongs in the fragment.

## When something is wrong

| You see | Do this |
| --- | --- |
| `Out of date`, with an operation and a field | Generate again and read the difference. A changed permission, route or risk needs a review |
| An operation is `changed since its last review` | Its pull request has to add a review record. See the catalogue |
| `INVALID_EXAMPLE`, or `INVALID` from an example | The example does not fit its own schema. Fix the fragment |
| `UNSAFE_TEXT` | Something looks like a token, an identifier, a mail address or a home folder. Use a made-up value |
| `FAIL` in the walkthrough | The fake broker and the example disagree. That is a defect, so report it |

To undo this change, revert its commits. Nothing else uses these files.
