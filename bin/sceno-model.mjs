#!/usr/bin/env node
import { nodeRefusal, nodeVersionProblem } from './node-version.mjs';

const argv = process.argv.slice(2);
if (nodeVersionProblem(process.versions.node)) {
  const command = /^[a-z][a-z0-9-]{0,31}$/.test(argv[0] ?? '') ? argv[0] : null;
  console.log(JSON.stringify(nodeRefusal(process.versions.node, command), null, 2));
  process.exitCode = 2;
} else {
  // Node 22 strips types natively but still labels the feature experimental.
  process.removeAllListeners('warning');
  process.on('warning', (w) => {
    if (w.name !== 'ExperimentalWarning') console.error(`${w.name}: ${w.message}`);
  });
  const { main } = await import('../src/cli/main.ts');
  process.exitCode = await main(argv);
}
