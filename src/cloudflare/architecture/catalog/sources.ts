// Where the seed operations were read. The package was downloaded and read as
// text. It is not a dependency, and nothing here imports it.
import { sha256 } from '../../../core/digest.ts';
import type { Evidence } from './spec.ts';

/** Official SDK, at the version the product's lockfile holds. The digest is that of the published tarball. */
export const SDK_VERSION = '5.2.0';
export const sdk = (file: string): Evidence =>
  ({ kind: 'provider', source: `npm cloudflare@${SDK_VERSION} src/resources/${file}`, readOn: '2026-12-24', sha256: '16f2ab36827c79aaaba761f6388dc46d81ae12ee9da231f492537824428525f5' });

/**
 * A permission group that an issue proposes. The SDK does not name groups, so
 * this is a lead: a real grant still has to be proved in the project profile.
 */
export const proposedIn = (issue: number, statement: string): Evidence =>
  ({ kind: 'synthetic', source: `Scenographist/model issue ${issue}`, readOn: '2026-12-24', sha256: sha256(statement) });

export const LOCAL: Evidence = { kind: 'synthetic', source: 'Scenographist/model issue 62', readOn: '2026-12-24', sha256: sha256('Local plans dedupe by canonical digest.') };
