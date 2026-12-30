import { Refusal } from '../core/refusal.ts';

interface Limits {
  readonly contextTokens: number;
  readonly maxInputTokens: number | undefined;
  readonly maxOutputTokens: number;
}

/** The backend has counted the rendered input. An assembly estimate cannot authorize dispatch. */
export function checkPromptCount(count: number, promptIsEmpty: boolean, { contextTokens, maxInputTokens, maxOutputTokens }: Limits): void {
  if (!Number.isSafeInteger(count) || count < 0 || (count === 0 && !promptIsEmpty)) {
    throw new Refusal('PROTOCOL_ERROR', 'the backend returned an unusable token count');
  }
  if (maxInputTokens !== undefined && count > maxInputTokens) {
    throw new Refusal('INPUT_BUDGET_EXCEEDED', `${count} input tokens; the budget is ${maxInputTokens}`);
  }
  if (count > contextTokens - maxOutputTokens) {
    throw new Refusal('CONTEXT_EXCEEDED', `${count} input and ${maxOutputTokens} output tokens exceed the ${contextTokens} token context`);
  }
}

/** An end event is attributable only to the same input that passed preflight. */
export function checkObservedInput(count: number, observed: number): void {
  if (observed !== count) throw new Refusal('PROTOCOL_ERROR', 'reported input usage disagrees with preflight');
}
