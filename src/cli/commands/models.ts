import { parseArgs } from 'node:util';
import { ok, refused } from '../../core/result.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { loadRegistry, ROLES } from '../../models/registry.ts';
import { probeTask, route } from '../../models/router.ts';
import { fixtureCandidate, fixtureHost, fixtureRegistry, fixtureResult, fixtureTask } from '../../testing/synthetic-models.ts';
import type { Command } from '../command.ts';

const command: Command = {
  summary: 'Resolve every role against the model registry: models --offline [--fixture]',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, fixture: { type: 'boolean' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    installNetworkGuard('deny-all');
    if (values.fixture) {
      const candidate = fixtureCandidate();
      const sealed = fixtureRegistry([candidate]);
      return ok({
        fixture: true, fixtureStatus: 'synthetic', warnings: ['SYNTHETIC: the model, its license and its results are made up'],
        data: { routed: route(sealed, fixtureTask(), fixtureHost(), [fixtureResult(candidate)]), abstained: route(sealed, fixtureTask(), fixtureHost(), []) },
      });
    }
    const sealed = loadRegistry();
    const { registry, digest } = sealed;
    // This machine was not measured, so the host says so.
    const roles = ROLES.map((role) => route(sealed, probeTask(role), { platform: 'cpu', runtime: 'none', memoryBytes: null }));
    return ok({
      warnings: ['METADATA ONLY: publisher statements are leads; no model was loaded, evaluated or approved'],
      data: { registryDigest: digest, sources: registry.sources, candidates: registry.candidates.length, roles },
    });
  },
};

export default command;
