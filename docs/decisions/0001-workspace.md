# 0001: Workspace foundation

Status: accepted for the initial base. Issue #2. [0003](0003-native-compute.md) limits it to the control plane.

## Decision

- **Node 22.18 or later, below 23.** 22.18 is the first 22.x release that runs TypeScript without a flag, so there is no build step. The launchers in `bin/` are plain JavaScript, so an older Node gets a clear refusal instead of a syntax error.
- **Two development dependencies**, `typescript` and `@types/node`, at exact versions with a lockfile. npm install scripts are off. There were no runtime dependencies at first. [0002](0002-runtime-dependencies.md) replaced that: `typescript` and two more are now runtime dependencies.
- **Node's own test runner**, started by `bin/run-tests.mjs`, which preloads the network guard.
- **A port of the product's schema validator** (`scripts/intelligence/json-schema.mjs`) in `src/core/json-schema.ts`. Importing it from a checkout would make our behaviour depend on a mutable tree. The refusal codes match, so contracts can move between the repositories.
- **The product is read through Git objects** at one pinned commit. The Git process gets a clean environment with every transport disabled.
- **One CLI result document** with three exit codes, so scripts and other sessions can rely on it.

## Creating the first commit

`main` was unborn on 24 December 2026. The procedure is: confirm that the remote has no branches, review the base locally, confirm again, then push it as the only root commit with a plain, non-forced push. If someone else has created `main` meanwhile, the push is rejected. In that case, rebase the work onto their commit and open a pull request.

## Limits

- The guard does not cover worker threads, child processes or native code. Isolation of untrusted work belongs to issue #5.
- A denied HTTP/2 session still emits `connect` before its `NETWORK_DENIED` error. No packet leaves, but code must wait for a response before it calls the connection good.
- Commit SHAs of synthetic repositories depend on Git's object format, which is fixed to SHA-1 here.
- Windows is not tested. The tests need a working loopback interface.
- The Drive research documents named in the issues need a Google sign-in that this session did not have. This decision uses the issue text and the product repository only.

## Rollback

Nothing depends on this base outside the repository. Revert the commit, or if nothing has been built on it, delete the branch.
