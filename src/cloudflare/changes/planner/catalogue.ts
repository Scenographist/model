// Reads the catalogue of #73 as the planner's list of allowed operations.
import { digestJson } from '../../../core/digest.ts';
import { type Catalog, isCatalog, operationId, type OperationSpec } from '../../architecture/catalog/index.ts';
import { Refusal } from '../../../core/refusal.ts';
import { KINDS, type Operation } from './kinds.ts';
import type { Catalogue } from './ports.ts';

const mine = (): Map<string, Operation> => new Map(Object.values(KINDS).flatMap((k) => Object.values(k.operations)).map((o) => [o.id, o]));

/**
 * An operation is active only when the catalogue lists it, nothing blocks it,
 * and it is the call that the kind was written for.
 */
export function catalogueOf(catalog: Catalog): Catalogue {
  if (!isCatalog(catalog)) throw new Refusal('INVALID_CATALOG', 'the catalogue was not compiled here');
  const known = mine();
  const blocked = new Set(catalog.unavailable.map((u) => u.operation));
  const specs = new Map<string, OperationSpec>(catalog.operations.map((o) => [operationId(o), o]));
  return {
    operation(id, environment) {
      const spec = specs.get(id);
      const own = known.get(id);
      if (!spec || !own) return null;
      const same = spec.provider.kind === 'rest' && spec.provider.method === own.method && spec.provider.path === own.path;
      const permission = spec.permissions.candidates.length === 1 ? spec.permissions.candidates[0]?.group ?? '' : '';
      return { active: same && !blocked.has(id), permission, riskFloor: spec.risk[environment], digest: digestJson(spec) };
    },
  };
}
