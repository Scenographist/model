// Optional per-machine settings in sceno.local.json, which Git ignores.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import type { CommandContext } from './command.ts';

export const LOCAL_CONFIG_FILE = 'sceno.local.json';
export const PRODUCT_PATH_VARIABLE = 'SCENO_PRODUCT_PATH';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['schema'],
  properties: {
    schema: { const: 'sceno.model.local-config/v1' },
    productPath: { type: 'string', minLength: 1, maxLength: 1024 },
  },
};

function readLocalConfig(root: string): { productPath?: string } {
  const path = join(root, LOCAL_CONFIG_FILE);
  let value: unknown;
  try {
    if (statSync(path).size > 64 * 1024) throw new Refusal('INVALID_LOCAL_CONFIG', `${LOCAL_CONFIG_FILE} is too large`);
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error instanceof Refusal) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Refusal('INVALID_LOCAL_CONFIG', `${LOCAL_CONFIG_FILE} is not readable JSON`);
  }
  const { valid, errors } = validate(SCHEMA, value);
  if (!valid) throw new Refusal('INVALID_LOCAL_CONFIG', errors.map((e) => `${e.path || '/'} ${e.message}`));
  return value as { productPath?: string };
}

/** The product repository to read: the flag, then the environment, then the local file. */
export function productPath(flag: string | undefined, { env, root }: CommandContext): string | null {
  const given = flag ?? (env[PRODUCT_PATH_VARIABLE] || undefined);
  if (given === '') throw new Refusal('BAD_ARGUMENTS', 'the product path is empty');
  if (given !== undefined) return resolve(given);
  const configured = readLocalConfig(root).productPath;
  return configured === undefined ? null : resolve(root, configured);
}
