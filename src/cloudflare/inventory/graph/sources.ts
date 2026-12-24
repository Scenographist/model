// Where the provider facts of the inventory were read. Nothing here is fetched at run time.
import type { Evidence } from '../../architecture/catalog/index.ts';

/**
 * Cloudflare's published API description. For most operations it lists the
 * token groups that may call them (`x-api-token-group`). An operation for which
 * it lists none has no permission evidence, and the collector then blocks it.
 */
export const OPENAPI: Evidence = Object.freeze({
  kind: 'provider', source: 'github.com/cloudflare/api-schemas openapi.json 4.0.0', readOn: '2026-12-24',
  sha256: 'd19ec3eff668fee73a1168042426d10bb878131d977c14200f3b51ea51b4cdf0',
});
