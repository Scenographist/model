// tree-digest.mjs <folder>: the digest that the supervisor compares with the grant.
import { resolve } from 'node:path';
import { treeDigest } from '../src/runtime/supervisor/launch.ts';

console.log(await treeDigest(resolve(process.argv[2] ?? ''), AbortSignal.timeout(3_600_000)));
