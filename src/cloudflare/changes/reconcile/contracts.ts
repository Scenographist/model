// The published contract, as text. The TypeScript schema is the source.
import { publish } from '../planner/contracts.ts';
import { RECEIPT_SCHEMA } from './desk.ts';

export const contracts = (): Record<string, string> => ({ 'reconciliation-receipt.schema.json': publish(RECEIPT_SCHEMA) });
