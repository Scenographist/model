# Decision packet: where the broker runs and what it stores its records in

For the owner, for issues #72, #84 and #106. **Nothing is chosen here.** Nothing was installed, bought or tried, and no provider was called. Statements about products come from their documentation, read on 26 December 2026. Check them again before deciding.

There are two decisions:

1. **Whose code it is**: a separate package, or a package in the product repository. [boundary.md](boundary.md#host-decision) compares them and recommends a separate package.
2. **Which machine and which store.** This page.

## What any store has to do

`JournalStore` in `src/cloudflare/identity/audit/journal.ts` is the interface. Both journals use it: the ledger's, and the plans' in `host/plan-store.ts`.

| Requirement | Why |
| --- | --- |
| `append` returns only after the line is durable | The write to Cloudflare starts after it. A line that is lost later hides a write that happened |
| `append` fails if the last record is not `previous` | Two brokers cannot both go on from the same place, so one approval cannot be used twice |
| `replace` is all or nothing | Retention must not lose unfinished writes |
| A restart finds each line, or a last line that was cut off | Started writes become `unknown` and stay locked |
| One project and environment per journal | No project sees another |
| A copy from an earlier time is noticed | Used approvals would count again. No store does this alone: keep the `head` of each export somewhere else and pass it as `expect` |

No store makes the write to Cloudflare and the record of it one step. That is why `unknown` exists, with every option.

## The options

| | A. One process, one file | B. One process, PostgreSQL | C. Durable Object with SQLite |
| --- | --- | --- | --- |
| What it is | `FileJournal` on the local disk of a small machine | The same process, with the journal in a database | The broker or its store runs on Cloudflare |
| Code to write | None for the store | A `JournalStore`, and a client package that needs a review | A `JournalStore`, and a host for Workers. `FileJournal` cannot run there |
| Tested here | Yes: a crash at each system call | No | No |
| Survives the loss of the machine | No, only from a copy | Yes, with a synchronous standby | Yes. Cloudflare says a write counts after [three of five followers have it](https://blog.cloudflare.com/sqlite-in-durable-objects/) |
| Two brokers at once | The second is refused, on one machine. Not safe on a network drive | The check of `previous` has to be in the same transaction as the insert | One object with one name. The check of `previous` stays |
| Works when Cloudflare is down or the account is locked | Yes | Yes | **No**. The records are then out of reach just when they are needed |
| A stop that does not depend on Cloudflare | Yes | Yes | No |
| Can the connector's own credentials damage the records | No | No | Yes, if a token can change Workers in the same account. It needs another account |
| Upkeep | A machine, a disk, copies | Also a database, its access and its updates | No machine. Its deployment is one more release to control |

KV and R2 are not options for the journal: they are for values and objects, and offer no append that is checked against the last line in one transaction with it. D1 has the same dependence on Cloudflare as C, and is reached over the network as in B.

## Each point for each option

| Point | A. File | B. PostgreSQL | C. Durable Object |
| --- | --- | --- | --- |
| **Trust boundary** | The machine. Whoever is root there can rewrite the journal | The machine and the database. The broker's role may insert and read, and only a retention role may delete | The Cloudflare account that holds the object, and everyone who can deploy to it |
| **Process isolation** | An operating system user of its own, with no shell. Agents reach it only through the MCP adapter's socket or pipe | The same | A Worker of its own, without a public route |
| **Credential injection** | The service manager gives a file that only this user can read. The host reads it for each lease. Never a variable, an argument or a log | The same, and a second credential for the database | A secret binding. Every version of the Worker can read it |
| **Transactions** | One line, then `fsync`. A new file and a rename for retention | One transaction. `synchronous_commit` must be `on`: [the server then waits until the record is on disk](https://www.postgresql.org/docs/current/wal-async-commit.html) | One [`transactionSync`](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/index.md). The host also has to wait until it is confirmed before it sends |
| **Locking** | A lock file with a token, checked around each write | A row with the last digest, locked for the insert | One object for each project and environment |
| **Crash recovery** | A person makes sure that the old process has ended, then opens with `takeOver`. A cut line becomes `TORN_TAIL` | The transaction is there or not. The ledger does the rest | The same. Going back [up to 30 days](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/index.md) also brings back used approvals: do it only with a known `head` |
| **Network** | Out to `api.cloudflare.com` on port 443, and nothing else. Nothing in | Also the database, on a private address | A Worker has no list of allowed addresses by default. The code alone keeps it |
| **Emergency stop** | The policy engine's stop, then stop the service, then revoke the token in Cloudflare. The last one works even if the machine does not answer | The same | The same, but both need Cloudflare |
| **Operator** | One named person, and one more who can revoke | Also somebody for the database | Also somebody for the account |
| **Upgrade** | `Installation.upgrade`. It refuses while a write is open or unknown | The same. A change of the table has to be readable by the version before it | The same, and a class migration, which can be hard to undo |
| **Rollback** | `Installation.rollback`, and the journal stays | The same | The same. The object's class must still exist |

## What can go wrong

| Threat | What stops it now | What the host has to add |
| --- | --- | --- |
| An agent asks for more than it may | Only reviewed operations. Sessions that it cannot make. An approval for each sensitive write | A user of its own, so an agent cannot read the broker's memory or files |
| Text from Cloudflare holds instructions or a false address | It is data with a fixed form. A next address from the provider is never followed | The rule for outgoing traffic |
| A package brings hostile code | The scan refuses unknown packages, network code and computed imports. Exact pins with integrity | An install without scripts, and a second person who builds the same digest |
| An approval is used twice after a restore | The chain of records, and `expect` | A place for the `head` that the broker cannot write to |
| A lost answer leads to a second write | The write stays `unknown`, and its target is locked | Nothing |
| The token leaks | Short leases, and no field for it in any record | The smallest permissions, an end date and a rehearsed revocation |
| Somebody edits the journal | A chain that shows careless edits, not a new valid chain | Copies somewhere else, under another person |

## Recommendation, for the owner to accept or refuse

Start with **A**, as a separate package: one process for one project in a sandbox account. It is the only store that has been tested here, it adds no package, and its stop does not depend on Cloudflare. Its price is that a lost disk means a stop until a person has compared the last copy with Cloudflare.

Go to **B** when a second machine has to be able to take over. Choose **C** only if the records live in another Cloudflare account than the one that the broker changes.

## What the owner has to answer

| Question | Answer |
| --- | --- |
| Separate package, or a package in the product repository? | |
| A, B or C? | |
| Which machine or service, in which account, and who pays? | |
| Who operates it, and who else can stop it and revoke its token? | |
| Where are copies and the last `head` kept, and who can write there? | |
| How long may it be stopped after a lost disk? | |
| How long are records kept? The least is 30 days | |

Write the first answer into the table in [boundary.md](boundary.md#host-decision) with a public record. After that come the store, a real state reader and sender, an independent build of the package, and [the checklist](../../../contracts/cloudflare/architecture/broker-release/activation-checklist.v1.json). Each needs its own pull request, and the first live call needs its own approval.

Until then `requireHost(null)` refuses, and nothing here can have an effect.
