// Read the current control plane for the offline specialist portfolio. This never opens a runtime.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { nativeSubjects } from '../bench/hardware/native-subjects.ts';
import { digestJson, sha256 } from '../core/digest.ts';
import { installNetworkGuard } from '../net/guard.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import { REVIEWED_AUTHORITY } from '../runtime/activation.ts';
import { discoverHost } from '../runtime/supervisor/capability.ts';
import { buildDigest, loadRegistry } from './registry.ts';

installNetworkGuard('deny-all');
const root = new URL('../../', import.meta.url);
const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fileURLToPath(root), encoding: 'utf8' }).trim();
const { registry, digest: registryDigest } = loadRegistry();
const host = discoverHost();
const runtimes = nativeSubjects(host).map((subject) => {
  const observed = subject.open(4096, 1);
  if (!('state' in observed)) throw new Error('an offline portfolio observation cannot launch an admitted model');
  return { id: subject.id, ...observed };
});

const body = {
  schema: 'sceno.model.portfolio-observation/v1',
  sourceSha,
  productSha: PRODUCT_SHA,
  registryDigest,
  registryKind: registry.kind,
  authorityReviewed: REVIEWED_AUTHORITY !== null,
  candidates: registry.candidates.map((candidate) => ({
    id: candidate.id, kind: candidate.kind, admission: candidate.admission.status,
    builds: candidate.builds.map((build) => ({ id: build.id, digest: buildDigest(candidate, build) })),
  })),
  roles: registry.roles,
  host: { system: host.system, arch: host.arch, fingerprint: host.fingerprint },
  runtimes,
  runtimeManifests: Object.fromEntries(['llama-cpp', 'mlx', 'vllm'].map((runtime) => [
    runtime, sha256(readFileSync(new URL(`runtimes/${runtime}/runtime.v1.json`, root))),
  ])),
};
process.stdout.write(`${JSON.stringify({ ...body, digest: digestJson(body) }, null, 2)}\n`);
