import { parseArgs } from 'node:util';
import net from 'node:net';
import { nodeVersionProblem } from '../../../bin/node-version.mjs';
import { failed, ok, refused } from '../../core/result.ts';
import { Refusal } from '../../core/refusal.ts';
import { installNetworkGuard, NetworkDenied } from '../../net/guard.ts';
import { requireCommit } from '../../product/git.ts';
import { PRODUCT_SHA } from '../../product/pin.ts';
import { buildSyntheticRepo, type SyntheticRepo } from '../../testing/synthetic-repo.ts';
import type { Command } from '../command.ts';
import { PRODUCT_PATH_VARIABLE, productPath } from '../local-config.ts';

/** Tries to leave the machine and reports whether the guard stopped it. The address is reserved for documentation. */
const outboundIsDenied = (): Promise<boolean> => new Promise((resolve) => {
  const socket = net.connect({ host: '192.0.2.1', port: 9 });
  socket.once('error', (e) => resolve(e instanceof NetworkDenied));
  socket.once('connect', () => { socket.destroy(); resolve(false); });
});

const doctor: Command = {
  summary: 'Check this workspace: doctor --offline [--product <path> | --fixture]',
  async run(args, context) {
    const { values } = parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: false,
      options: { offline: { type: 'boolean' }, fixture: { type: 'boolean' }, product: { type: 'string' } },
    });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    if (values.fixture && values.product !== undefined) return refused('BAD_ARGUMENTS', '--fixture and --product cannot be combined');
    const node = nodeVersionProblem(process.versions.node);
    if (node) return refused('UNSUPPORTED_NODE', node);

    installNetworkGuard('deny-all');
    if (!(await outboundIsDenied())) throw new Error('the network guard did not stop an outbound connection');
    const checks = { node: 'ok', network: 'denied' };

    if (values.fixture) {
      let repo: SyntheticRepo;
      try {
        repo = buildSyntheticRepo();
      } catch (error) {
        if (error instanceof Refusal) return refused(error.code, error.problems.join('; '), { fixture: true, fixtureStatus: 'failed' });
        console.error(error);
        return failed('the synthetic repository could not be built; see stderr', { fixture: true, fixtureStatus: 'failed' });
      }
      try {
        requireCommit(repo.dir, repo.head);
        return ok({
          productSha: repo.head, fixture: true, fixtureStatus: 'synthetic',
          warnings: ['SYNTHETIC: productSha names a generated repository, not the Scenographist product'],
          data: { checks: { ...checks, product: 'synthetic' }, inputDigest: repo.inputDigest, pinnedProductSha: PRODUCT_SHA },
        });
      } finally {
        repo.dispose();
      }
    }

    const path = productPath(values.product, context);
    if (path === null) {
      return refused('PRODUCT_CHECKOUT_MISSING', `no product repository is configured; pass --product, set ${PRODUCT_PATH_VARIABLE}, or use --fixture`, {
        data: { checks: { ...checks, product: 'missing' }, pinnedProductSha: PRODUCT_SHA },
      });
    }
    requireCommit(path, PRODUCT_SHA);
    return ok({ productSha: PRODUCT_SHA, data: { checks: { ...checks, product: 'ok' }, pinnedProductSha: PRODUCT_SHA } });
  },
};

export default doctor;
