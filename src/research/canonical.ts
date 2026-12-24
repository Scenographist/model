// Shared shorthand for the research, retrieval, memory, rights and multimodal modules.
export { canonicalJson } from "../core/json-schema.ts";
export { digestJson as digestOf, sha256 } from "../core/digest.ts";
/** Code-unit order: the same on every host, unlike localeCompare. */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
