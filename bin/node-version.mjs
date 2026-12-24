// Plain JavaScript on purpose: it must run on a Node that cannot load .ts files.
export const REQUIRED_NODE = '>=22.18.0 <23';

/** Null when the version is supported, otherwise the reason it is not. */
export function nodeVersionProblem(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(version));
  if (m && Number(m[1]) === 22 && Number(m[2]) >= 18) return null;
  return `Node ${version} is not supported; use ${REQUIRED_NODE}`;
}

/** The refusal document a launcher prints before any TypeScript is loaded. */
export function nodeRefusal(version, command) {
  return {
    schema: 'sceno.model.cli-result/v1',
    command,
    code: 'UNSUPPORTED_NODE',
    status: 'refused',
    reason: nodeVersionProblem(version),
    productSha: null,
    fixture: false,
    fixtureStatus: 'not-used',
    warnings: [],
    data: null,
  };
}
