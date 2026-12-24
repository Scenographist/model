# Contributing

## Two repositories

`Scenographist/scenographist` is the product. It owns state, CI, receipts and publishing. This repository reads it and never writes to it.

- Read product files only as Git objects at `PRODUCT_SHA` in `src/product/pin.ts`, through `src/product/git.ts`. Never read or import from a product working tree, because it can change while you read.
- Changing the pin is its own reviewed pull request.

## One writer per path

- Use one branch and one worktree per issue, and one writer per worktree. Put worktrees in `.worktrees/`, which Git ignores.
- Each issue names the paths it owns. To change another issue's path, ask in that issue first.
- `package.json`, `package-lock.json`, `tsconfig.json`, `bin/` and `src/core/` are shared. Change them in a small pull request of their own.
- If `main` has no commits, only the session that holds issue #2 may create it. Others wait for that commit, so the repository has one root.

## Rules for code

- Everything is offline. Tests run with outbound network denied. A test that needs a local mock server calls `installNetworkGuard('local-only', { relax: true })`. Product code never relaxes the guard.
- The guard covers the main thread of this process only, not workers or child processes. It is a safety net, not a sandbox.
- Take time from a `Clock` and randomness from a seed, so results can be replayed.
- Throw a `Refusal` for an expected "no". Every other exception is a bug.
- TypeScript runs directly in Node, so only erasable syntax works: no enums, namespaces or parameter properties. Imports end in `.ts`.
- Pin exact dependency versions. Runtime dependencies need a decision record.

## Never commit

Model weights, tokenizers, archives, research documents, credentials, private paths or sealed answers. `npm run check` looks for these, but it cannot recognise everything. Keep scratch files in `.scratch/`.

## Pull requests

State the exact commands and what they printed, the product pin, what is synthetic, what is blocked, the remaining limits and how to roll back. Write `Closes #N` only when every acceptance criterion is met.
