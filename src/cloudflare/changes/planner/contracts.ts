// The published contracts, as text. The TypeScript schemas are the source.
import { canonicalJson, checkSchema, type Schema } from '../../../core/json-schema.ts';
import { KIND_NAMES, KINDS } from './kinds.ts';
import { PROJECTION_SCHEMA } from './ownership.ts';
import { DESIRED_SCHEMA, PLAN_SCHEMA } from './plan.ts';
import { PLAN_OUTPUT_SCHEMA, TOOL_INPUT_SCHEMA, VALIDATE_OUTPUT_SCHEMA } from './tools.ts';

const DIALECT = 'https://json-schema.org/draft/2020-12/schema';
export const publish = (schema: Schema): string => {
  checkSchema(schema);
  return `${canonicalJson({ $schema: DIALECT, ...schema }, 1)}\n`;
};

export const contracts = (): Record<string, string> => ({
  'change-plan.schema.json': publish(PLAN_SCHEMA),
  'desired-state.schema.json': publish(DESIRED_SCHEMA),
  'manager-projection.schema.json': publish(PROJECTION_SCHEMA),
  'change-tools.input.schema.json': publish(TOOL_INPUT_SCHEMA),
  'change-plan.output.schema.json': publish(PLAN_OUTPUT_SCHEMA),
  'change-validate.output.schema.json': publish(VALIDATE_OUTPUT_SCHEMA),
  'kinds.json': `${canonicalJson(Object.fromEntries(KIND_NAMES.map((k) => {
    const { floor, executors, immutable, effects, review, needsRecovery, settleMs, operations } = KINDS[k];
    return [k, { floor, executors, immutable, effects, review, needsRecovery, settleMs, operations }];
  })), 1)}\n`,
});
