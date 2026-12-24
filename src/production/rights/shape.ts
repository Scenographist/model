/** Every key present, none added, each value accepted by its own test. */
export const closedShape = (tests: Readonly<Record<string, (value: unknown) => boolean>>) => (value: unknown): boolean => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === Object.keys(tests).length && keys.every((k) => Object.hasOwn(tests, k) && (tests[k] as (v: unknown) => boolean)((value as Record<string, unknown>)[k]));
};
