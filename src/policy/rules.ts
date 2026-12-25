/**
 * The class × operation table. Every cell is written out: a missing cell is a
 * compile error, and an unknown class or operation is denied at run time.
 */
export const CLASSIFICATIONS = ['public', 'internal', 'confidential', 'licensed', 'safety-critical'] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export const OPERATIONS = ['source-read', 'file-parse', 'model-input', 'tool-exec', 'asset-process', 'worktree-write', 'external-action'] as const;
export type Operation = (typeof OPERATIONS)[number];

/** The four admission/v1 purposes, plus the two that never leave this repository. */
export const PURPOSES = ['retrieval', 'evaluation', 'repair-guidance', 'training', 'inspection', 'engineering'] as const;
export type Purpose = (typeof PURPOSES)[number];

/**
 * isolation  a proven strict sandbox is available on this host
 * human      a one-use approval by a human operator for this exact request
 * rights     recorded, unexpired rights that name this purpose
 * synthetic  the asset is recorded as synthetic
 */
export type Requirement = 'isolation' | 'human' | 'rights' | 'synthetic';
export type Cell = { readonly effect: 'allow'; readonly requires: readonly Requirement[] } | { readonly effect: 'deny'; readonly reason: string };

const allow = (...requires: Requirement[]): Cell => ({ effect: 'allow', requires });
const deny = (reason: string): Cell => ({ effect: 'deny', reason });

export const RULES: Readonly<Record<Classification, Readonly<Record<Operation, Cell>>>> = Object.freeze({
  public: {
    'source-read': allow(),
    'file-parse': allow('isolation'),
    'model-input': allow(),
    'tool-exec': allow('isolation'),
    'asset-process': allow('isolation'),
    'worktree-write': allow(),
    'external-action': allow('synthetic', 'human'),
  },
  internal: {
    'source-read': allow(),
    'file-parse': allow('isolation'),
    'model-input': allow(),
    'tool-exec': allow('isolation'),
    'asset-process': allow('isolation'),
    'worktree-write': allow(),
    'external-action': deny('class-never-leaves-host'),
  },
  confidential: {
    'source-read': allow(),
    'file-parse': allow('isolation'),
    'model-input': deny('class-not-for-model-input'),
    'tool-exec': deny('class-not-for-tools'),
    'asset-process': allow('isolation', 'human'),
    'worktree-write': deny('class-not-for-worktree'),
    'external-action': deny('class-never-leaves-host'),
  },
  licensed: {
    'source-read': allow('rights'),
    'file-parse': allow('rights', 'isolation'),
    'model-input': deny('class-not-for-model-input'),
    'tool-exec': allow('rights', 'isolation'),
    'asset-process': allow('rights', 'isolation'),
    'worktree-write': deny('class-not-for-worktree'),
    'external-action': deny('class-never-leaves-host'),
  },
  'safety-critical': {
    'source-read': allow(),
    'file-parse': allow('isolation'),
    'model-input': allow('human'),
    'tool-exec': deny('class-not-for-tools'),
    'asset-process': allow('isolation', 'human'),
    'worktree-write': allow('human'),
    'external-action': deny('class-never-leaves-host'),
  },
});

export type Combined = { effect: 'allow'; requires: Requirement[] } | { effect: 'deny'; reason: string };

/** Strictest applicable rule: any denial wins, and every requirement of every class must hold. No class at all is a denial. */
export function strictest(classes: Iterable<Classification>, operation: Operation): Combined {
  const requires = new Set<Requirement>();
  let seen = false;
  for (const c of CLASSIFICATIONS) {
    let present = false;
    for (const x of classes) if (x === c) present = true;
    if (!present) continue;
    seen = true;
    const cell = RULES[c][operation];
    if (cell.effect === 'deny') return { effect: 'deny', reason: cell.reason };
    for (const r of cell.requires) requires.add(r);
  }
  return seen ? { effect: 'allow', requires: [...requires].sort() } : { effect: 'deny', reason: 'unclassified' };
}

/** Where each operation may send data. Only external-action may name a target outside the host. */
export const DESTINATIONS = ['host-local', 'isolated-process', 'worktree', 'external'] as const;
export type Destination = (typeof DESTINATIONS)[number];
export const DESTINATION_OF: Readonly<Record<Operation, Destination>> = Object.freeze({
  'source-read': 'host-local',
  'file-parse': 'isolated-process',
  'model-input': 'host-local',
  'tool-exec': 'isolated-process',
  'asset-process': 'isolated-process',
  'worktree-write': 'worktree',
  'external-action': 'external',
});
