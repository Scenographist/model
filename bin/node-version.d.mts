export const REQUIRED_NODE: string;
export function nodeVersionProblem(version: string): string | null;
export function nodeRefusal(version: string, command: string | null): Record<string, unknown>;
