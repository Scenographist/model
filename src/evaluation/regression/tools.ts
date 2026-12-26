/** What the references read: Git objects of the pinned product, and the connector catalogue. */
import { compileCatalog, loadFragments, loadReviewed } from '../../cloudflare/architecture/catalog/index.ts';
import { git, requireCommit } from '../../product/git.ts';
import { PRODUCT_SHA } from '../../product/pin.ts';
import type { ReadCatalogue } from './case.ts';
import type { Tools } from './index.ts';

/** Reads files of the pinned commit from a product clone. The working tree is never read. */
export function productTools(clone: string): Pick<Tools, 'read' | 'list'> {
  requireCommit(clone, PRODUCT_SHA);
  const show = (spec: string): string => {
    const r = git(clone, ['show', `${PRODUCT_SHA}:${spec}`]);
    if (r.status !== 0) throw new Error(`the pinned product has no ${spec}`);
    return r.stdout.toString('utf8');
  };
  return { read: show, list: (dir) => show(`${dir}/`).split('\n').slice(2).filter((f) => f && !f.endsWith('/')) };
}

export async function catalogueTool(): Promise<ReadCatalogue> {
  const { operations } = compileCatalog(await loadFragments(), { reviewed: loadReviewed() });
  return (id) => {
    const o = operations.find((x) => `${x.tool}/${x.variant}` === id);
    if (!o) throw new Error(`the catalogue has no ${id}`);
    const at = o.provider as { method?: string; path?: string };
    return { tool: o.tool, variant: o.variant, state: o.feature.state, approval: o.approval, method: at.method ?? '', path: at.path ?? '', permissions: o.permissions.candidates.map((c) => c.group) };
  };
}
