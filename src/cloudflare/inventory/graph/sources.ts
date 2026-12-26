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
/**
 * For the reads of a bucket's public access the description names no group. This page does:
 * "Workers R2 Storage Read: Can list buckets and view bucket configuration".
 */
export const R2_TOKENS: Evidence = Object.freeze({
  kind: 'provider', source: 'github.com/cloudflare/cloudflare-docs src/content/docs/r2/api/tokens.mdx', readOn: '2026-12-25',
  sha256: '819062eb471b9f4715ba1bba31652382b835efce83b487e46c1e5fff0a503f5f',
});
