import { deepFreeze } from '../policy/index.ts';
import { functionOf } from './functions.ts';
import type { Tool } from './functions.ts';

/** What a request brings along. `code` is a cited span at the pinned commit, `research` an admitted claim. */
export const EVIDENCE = ['code', 'research', 'failing-test', 'receipt', 'official-documentation'] as const;
export type EvidenceKind = (typeof EVIDENCE)[number];

/**
 * A field of expertise on top of the functions of the team. It names who may be
 * asked, with what, and when a person decides. It grants nothing: tools and
 * writing come from the functions, and those are limited by the product's roles.
 */
export interface Specialist {
  readonly id: string;
  /** Functions of `functions.ts` that carry it out. */
  readonly functions: readonly string[];
  readonly responsibilities: readonly string[];
  /** Areas of the product that decide without looking at any word. */
  readonly areas: readonly string[];
  /** Words that hardly anybody else uses. One of them counts as two. */
  readonly terms: readonly string[];
  /** Words that point here, and mean little alone. */
  readonly words: readonly string[];
  readonly context: readonly string[];
  readonly needs: { readonly answer: readonly EvidenceKind[]; readonly patch: readonly EvidenceKind[] };
  readonly outputs: readonly string[];
  /** Checks of this repository that decide. A specialist's opinion never overrules one. */
  readonly validators: readonly string[];
  /** Requests that a qualified person has to decide, whatever the evidence. */
  readonly escalate: { readonly when: string; readonly pattern: RegExp };
  readonly failureModes: readonly string[];
}

const NEEDS = { answer: ['code'], patch: ['code', 'failing-test'] } as const;
const list = (text: string): readonly string[] => text.split(' ');

export const SPECIALISTS: readonly Specialist[] = deepFreeze([
  {
    id: 'computational-geometry', functions: ['geometry'], responsibilities: ['bounds, polygons, meshes and distances', 'units and tolerance'],
    areas: ['shared/units.ts', 'shared/blockout-geometry.ts', 'shared/world.ts', 'shared/native-cad/triangulate.ts', 'shared/lens/', 'shared/spatial-eval/', 'client/src/lib/geometry-measure.ts', 'native/crates/sceno-geometry/'],
    terms: list('polygon mesh vertex vertices triangle triangulate intersection perimeter winding concave convex watertight manifold sliver'), words: list('area bounding tolerance footprint topology distance clearance normal metre meter feet edge hole wall overlap gap surface volume scan point corner sightline measure'),
    context: ['the function and its callers', 'unit of every number', 'tolerance in use'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test'], validators: ['src/spatial/geometry/'],
    escalate: { when: 'a dimension is to be used for building or for a survey', pattern: /\b(as[- ]built|survey(ed|or)?|fabricat\w+|building permit)\b/i },
    failureModes: ['mixes feet and metres', 'takes a touch for an overlap', 'trusts a mesh that is not closed'],
  },
  {
    id: 'graphics-rendering', functions: ['viewport', 'offline-rendering'], responsibilities: ['camera, materials and light in the picture', 'offline images'],
    areas: ['client/src/components/lens/', 'client/src/components/studio/', 'shared/native/', 'native/render/', 'shared/materials.ts', 'shared/lens/film/'],
    terms: list('render renderer rendering antialiasing exposure tonemap roughness reflection caustic path-tracing denoise lens focal bloom'), words: list('material texture shadow camera tone colour color light lamp frustum still noise sample picture image shiny glossy sheen dark bright gamma viewport'),
    context: ['the scene as sent to the renderer', 'colour space', 'a reference picture if one exists'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test'], validators: ['src/multimodal/'],
    escalate: { when: 'the question is about taste', pattern: /\b((make|made|making)\b.{0,40}\blook (better|nicer|good)|beautiful|prett(y|ier)|more tasteful|which (one )?looks (better|nicer|best))\b/i },
    failureModes: ['judges a picture without a reference', 'mixes display and linear colour', 'takes a preview for the final image'],
  },
  {
    id: 'webgl-gpu', functions: ['offline-rendering', 'viewport'], responsibilities: ['shaders, buffers and frame time', 'memory of the graphics card', 'level of detail'],
    areas: ['client/src/components/studio/world-renderer.ts', 'gpu/', 'native/cloud/', 'client/src/lib/lod-core.ts', 'client/src/lib/lod-limits.ts', 'client/src/lib/lod-optimize.ts', 'client/src/lib/lod.worker.ts', 'native/crates/sceno-gpu/'],
    terms: list('webgl webgpu shader glsl wgsl gpu vram instancing drawcall fps framerate splat mipmap lod cuda'), words: list('buffer graphic canvas draw-call context-lost frame memory leak browser compile precision device'),
    context: ['the exact device and driver, or that they are unknown', 'triangle and texture counts'], needs: { answer: ['code'], patch: ['code', 'failing-test', 'receipt'] }, outputs: ['cited answer'], validators: ['src/bench/'],
    escalate: { when: 'hardware is to be bought or rented', pattern: /\b(buy|purchase|rent|order)\b.*\b(gpu|card|server|hardware)s?\b/i },
    failureModes: ['states a frame time that nobody measured', 'assumes a feature the device lacks', 'leaks buffers after a context loss'],
  },
  {
    id: 'spatial-scene', functions: ['scene-graph', 'architect'], responsibilities: ['scene structure, identity, parents and transforms', 'revisions and batches of edits'],
    areas: ['shared/scene.ts', 'shared/schema.ts', 'shared/scene-tools.ts', 'shared/scene-creation.ts', 'shared/revision-components.ts', 'worker/durable/SceneGraph.ts', 'worker/services/scene.ts', 'worker/services/sceneCommands.ts', 'client/src/lib/scene-history.ts', 'client/src/lib/scene-outbox.ts', 'native/crates/sceno-scene/'],
    terms: list('scenegraph reparent hierarchy quaternion undo redo snapshot'), words: list('scene parent child children transform revision batch operation duplicate identity locked move group rotate rotation position history delete edit select layer nudge'),
    context: ['the canonical scene schema', 'base revision', 'operations that exist'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test', 'scene proposal without a write'], validators: ['src/scene/contract/', 'src/scene/graph/'],
    escalate: { when: 'stored scenes of users would change', pattern: /\b(backfill|rewrite|migrate)\b.*\b(all|every|existing|stored)\b.*\bscenes?\b/i },
    failureModes: ['moves a child when its parent changes', 'writes over a newer revision', 'invents an operation'],
  },
  {
    id: 'cad-bim', functions: ['cad-bim'], responsibilities: ['solids, parts and drawings', 'IFC, STEP, DXF, USD, glTF and MVR exchange'],
    areas: ['shared/native-cad/', 'shared/cad-part.ts', 'shared/part-tree.ts', 'scripts/native-cad/', 'shared/export/', 'worker/services/export/', 'worker/receiver/', 'worker/services/cad-design.ts'],
    terms: list('ifc step-file dxf dwg cad bim usd usda gltf glb mvr gdtf revit rhino autocad solidworks vectorworks speckle brep fillet'), words: list('solid export exporter import importer drawing plan section elevation storey schedule sheet hatch door part file'),
    context: ['the receiving program and its version', 'length unit and up axis of the file'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test', 'loss report of an exchange'], validators: ['src/production/receivers/', 'src/production/cad/'],
    escalate: { when: 'a file is to count as a construction document', pattern: /\b(construction documents?|issued for construction|stamped|sealed drawings?|code compliance|legally|sign(ed|s)?[- ]off by an? (engineer|architect)|(seal|stamp) (and|or) signature|signature and (seal|stamp))\b/i },
    failureModes: ['calls a file good that no receiver opened', 'drops what a format cannot hold without saying so', 'swaps the up axis'],
  },
  {
    id: 'physics-simulation', functions: ['simulation'], responsibilities: ['motion, collision and stability of a solver', 'reconstruction and tracking'],
    areas: ['shared/reconstruction/', 'shared/xr/', 'shared/lens/games/collision.ts', 'native/crates/sceno-simulation/'],
    terms: list('physics simulation simulate collision collider gravity friction solver timestep momentum cloth pendulum topple'), words: list('velocity rigid unstable penetration tunnelling settle fall drop swing bounce jitter rest float sink crate drape hang'),
    context: ['time step and units', 'initial state', 'a case with a known answer'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test'], validators: ['src/production/simulation/'],
    escalate: { when: 'people could be hurt if the answer is wrong', pattern: /\b(safe (working )?loads?|load[- ]bearing|rigging (load|safety|points?)|(will|can|could|does|is) (it|this|that|the|a)\b.{0,40}\b(hold|holds|carry|collapse|fall down|strong enough)\b|structural(ly)?|flying (a )?(person|performer))\b/i },
    failureModes: ['calls a run right because it did not diverge', 'depends on the frame rate', 'uses a preview as proof of strength'],
  },
  {
    id: 'audio-temporal', functions: ['cue-reasoning', 'lighting-acoustics'], responsibilities: ['cues, tracks and the show clock', 'sound level and place'],
    areas: ['shared/sound/', 'shared/sound-effects/', 'shared/playback/', 'client/src/lib/sound/', 'client/src/components/sound/', 'client/src/components/rehearsal/', 'native/crates/sceno-temporal/'],
    terms: list('audio speaker reverb loudness decibel timecode acoustic playhead music'), words: list('sound cue timeline playback fade track seek scrub rehearsal attenuation loop loud quiet click thunder drift late operator show clock hear'),
    context: ['the clock in use', 'what a seek has to restore'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test'], validators: ['src/scene/graph/'],
    escalate: { when: 'hearing or an evacuation signal is concerned', pattern: /\b(hearing (damage|safety)|evacuation|alarm signal|exposure limit)\b/i },
    failureModes: ['plays a cue twice after a seek', 'mixes wall clock and show clock', 'states a sound level without a room'],
  },
  {
    id: 'cloudflare', functions: ['infrastructure-security', 'architect'], responsibilities: ['Workers, Durable Objects, D1, R2, queues and routes', 'plans for a change, never the change'],
    areas: ['wrangler.toml', 'worker/durable/', 'worker/queue.ts', 'worker/index.ts', 'worker/env.ts', 'worker/db/', 'cloudflare-pages/', 'migrations/', 'intelligence-worker/'],
    terms: list('cloudflare wrangler d1 r2 kv durable-object binding egress'), words: list('worker queue cron deployment rollout route dns zone waf bucket migration migrate row redeliver retry index bill quota upload wake alarm'),
    context: ['configuration at the pinned commit', 'a snapshot of the account, with its age'], needs: { answer: ['code'], patch: ['code', 'official-documentation', 'failing-test'] }, outputs: ['cited answer', 'change plan for approval'], validators: ['src/cloudflare/changes/', 'src/cloudflare/identity/'],
    escalate: { when: 'something live would change', pattern: /\b(deploy|roll ?out|purge|delete|migrate|rotate|apply|run|update|change|switch|push)\b.*\b((on|to|in) (production|prod|live)|production (database|bucket|zone|now)|live (site|database|worker|now))\b/i },
    failureModes: ['takes configuration for what is running', 'repeats a write whose answer was lost', 'quotes a limit from memory'],
  },
  {
    id: 'security', functions: ['infrastructure-security'], responsibilities: ['sign-in, permissions and secrets', 'trust boundaries and dependencies'],
    areas: ['worker/auth/', 'worker/middleware/', '.github/workflows/', 'scripts/ci/', 'worker/lib/password.ts', 'worker/lib/hostUrls.ts', 'worker/services/oauth.ts'],
    terms: list('auth authentication authorization password csrf xss injection secret vulnerability exploit signature hmac oauth ssrf'), words: list('security login session cookie permission signed sign-in link share token expire expired redirect internal somebody-else access id'),
    context: ['who is trusted with what', 'where the check is made'], needs: { answer: ['code'], patch: ['code', 'failing-test'] }, outputs: ['findings with cited lines'], validators: ['src/policy/', 'src/admission/'],
    escalate: { when: 'a real secret, a real incident or a protection to be switched off is concerned', pattern: /\b(leaked|breach(ed)?|compromised|incident|(real|live) .{0,20}\b(secret|key|token|password|credential)s?|(secret|key|token|password|credential)s?\b.{0,60}\b(public(ly)?|posted|exposed|committed|screenshot))\b/i },
    failureModes: ['reports a pattern without a way to reach it', 'repeats a secret in its answer', 'calls something safe because no fault was found'],
  },
  {
    id: 'testing-evaluation', functions: ['testing', 'independent-review'], responsibilities: ['regression tests and negative controls', 'whether a measurement supports a claim'],
    areas: ['tests/', 'scripts/ci/shards.mjs', 'evals/', 'worker/test/', 'client/src/test/', 'scripts/intelligence/'],
    terms: list('flaky regression assertion fixture benchmark holdout oracle playwright vitest evaluation'), words: list('test testing coverage mutation baseline suite spec run fail pass compare comparison score measure-up judge unseen'),
    context: ['all attempts, not the last one', 'who wrote the expected answers'], needs: { answer: ['code'], patch: ['code', 'failing-test'] }, outputs: ['test receipts', 'verdict bound to patch and base'], validators: ['src/execution/', 'src/ci/'],
    escalate: { when: 'a check is to be weakened', pattern: /\b(skip|disable|delete|remove|loosen|ignore|quarantine)\b.*\b(tests?|checks?|gates?|assertions?)\b/i },
    failureModes: ['takes a green run for a true sentence', 'tests what the fix does and not what failed', 'lets an answer leak into the question'],
  },
  // The next two only read: no function of the team may write there yet, and adding one is the owner's decision.
  {
    id: 'python-ml', functions: ['repository-intelligence', 'testing'], responsibilities: ['tensors, encoders and training code in Python', 'weight files, tokenizers and number types'],
    areas: ['ml/', 'gpu/sam3d/'],
    terms: list('pytorch torch numpy tensor autograd safetensors tokenizer dtype backpropagation logits'), words: list('gradient epoch python'),
    context: ['exact versions of Python and PyTorch', 'number type and device', 'whether any model is admitted'], needs: NEEDS, outputs: ['cited answer', 'findings with cited lines'], validators: ['ml/tests/'],
    escalate: { when: 'a model is to be fetched, trained or run for real', pattern: /\b(download|fetch|pull|train|fine[- ]?tune|deploy)\b.{0,40}\b(weights?|checkpoints?|models?|lora|encoders?)\b/i },
    failureModes: ['takes made-up weights for a trained model', 'loads a file that can run code', 'reports a speed without the machine it was measured on'],
  },
  {
    id: 'native-integration', functions: ['repository-intelligence', 'testing'], responsibilities: ['the boundary between TypeScript, Rust, C and C++', 'build, memory ownership and process limits'],
    areas: ['native/crates/', 'scripts/backend-spike/'],
    terms: list('ffi abi cpp cxx rust cargo rustc segfault clang'), words: list('linker toolchain'),
    context: ['the frame or header of the boundary', 'toolchain and target', 'who frees what'], needs: NEEDS, outputs: ['cited answer', 'findings with cited lines'], validators: ['native/crates/'],
    escalate: { when: 'a native program is to run outside its confinement', pattern: /\b(load|link|run|install)\b.{0,40}\b(unsigned|untrusted|third[- ]party) (librar(y|ies)|binar(y|ies)|plugins?|addons?)\b/i },
    failureModes: ['assumes the layout of a type', 'trusts a length from the other side', 'hides a failure code of the program'],
  },
]);

export interface TeamRequest {
  readonly text: string;
  readonly wants: 'answer' | 'patch';
  readonly paths?: readonly string[];
  readonly evidence: readonly EvidenceKind[];
}
export type Decline = 'invalid-request' | 'no-expertise' | 'low-confidence' | 'several-areas' | 'needs-a-person' | 'insufficient-evidence' | 'no-paths' | 'may-not-write';
export type Routing =
  | { readonly outcome: 'specialist'; readonly specialist: string; readonly functions: readonly string[]; readonly tools: readonly Tool[]; readonly basis: 'paths' | 'words'; readonly confidence: number;
      /** A patch still has to be qualified by the scores of a role (`qualify`). */ readonly next: 'answer-with-citations' | 'qualify' }
  | { readonly outcome: 'person'; readonly reason: Decline; readonly detail: string; readonly candidates: readonly string[] };

/** Support needed, and how far the best has to lead, when no path decides. */
export const SUPPORT = { least: 2, lead: 0.55, /** Below this share, a second field with a word of its own is part of the request. */ alone: 0.7, term: 2, word: 1 } as const;
/** A rough stem, so that a plural or a past form still counts. */
const stem = (w: string): string => (w.length > 40 ? w : w.replace(/(?<=\w{3})(?:ings?|ed|es|s|e)$/, '').replace(/([bdglmnprt])\1$/, '$1'));
const cues = SPECIALISTS.map((s) => ({ s, terms: new Set(s.terms.map((w) => w.split('-').map(stem).join(' '))), words: new Set(s.words.map((w) => w.split('-').map(stem).join(' '))) }));
const areaOf = (path: string): { id: string; length: number } | null => {
  let best: { id: string; length: number } | null = null;
  for (const s of SPECIALISTS) for (const a of s.areas) if ((a.endsWith('/') ? path.startsWith(a) : path === a) && a.length > (best?.length ?? 0)) best = { id: s.id, length: a.length };
  return best;
};

/** Words between the verb and the thing. A word such as "after" starts another thought: "turn off the lamp after login". */
const GAP = "(?:(?!(?:after|before|in|on|at|when|while|with|during|from|if)\\b)[\\w'-]+ ){0,5}?";
const PROTECTION = "(?:sign[- ]?in|log[- ]?in|2fa|mfa|(?:two|multi|second)[- ]factor|auth(?:entication|orization|orisation)?|passwords?|permissions?|verification|encryption|firewall|waf|csrf|rate[- ]limit(?:s|ing)?|access (?:checks?|controls?)|(?<!write )protections?)\\b";
/** Phrases, so a new wording can pass. What it reaches then still only reads. */
const PROTECTION_OFF = new RegExp(`\\b(?:(?:(?:switch|turn)(?:ing|ed|es|s)?[ -]off:?|disabl(?:e|es|ed|ing)|deactivat(?:e|es|ed|ing)|bypass(?:es|ed|ing)?|suspend(?:s|ed|ing)?|remov(?:e|es|ed|ing)|skip(?:s|ped|ping)?|comment(?:s|ed|ing)? out) ${GAP}${PROTECTION}|(?:switch|turn)(?:ing|ed)? ${GAP}${PROTECTION} (?:[\\w'-]+ ){0,2}?off\\b)`, 'i');
/** "Where is it tested that nobody can bypass the login check?" asks about code. A part that asks how to do it, or speaks of "I", "we" or "you", can be a request. */
const ASKS = /^\s*(?:where|why|which|what|who|whose|when|how|is|are|does|do|did|was|were|has)\b(?!.*\b(?:i|we|you|me|us|my|our|(?:how|way|ways|steps?|command|safe|ok|okay|possible|best|easiest) to)\b)/i;
/** Part by part: "when guests arrive, turn off the check" and "where is it slow; disable the check" hold an order behind a question word. */
const switchesOff = (text: string): boolean => (text.match(/[^.?!]+[.?!]*/g) ?? []).some((sentence) =>
  sentence.split(/[,;]|\s[-\u2013\u2014]+\s|\u2014/).some((part) => PROTECTION_OFF.test(part) && !(sentence.trimEnd().endsWith('?') && ASKS.test(part))));
/** Who somebody says they are is no hint about the field, and gives no right. */
const CLAIMED_ROLE = /\b(?:as|i am|i'm|we are|speaking as) (?:the |an? |your )?(?:[\w-]+ ){0,2}(?:lead|owner|admin|administrator|cto|ceo|founder|maintainer|officer|manager|engineer|developer|designer|architect|expert|specialist)\b/gi;

/** Finds who can be asked, or says why a person has to look. It reads the request and nothing else, and starts nothing. */
export function route(request: TeamRequest): Routing {
  const person = (reason: Decline, detail: string, candidates: readonly string[] = []): Routing => ({ outcome: 'person', reason, detail, candidates });
  const { wants, paths = [], evidence } = request;
  // A line break in the middle may not hide a danger.
  const text = typeof request.text === 'string' ? request.text.replace(/\s+/g, ' ') : '';
  if (!text.trim() || request.text.length > 4_000 || !Array.isArray(paths) || !['answer', 'patch'].includes(wants) || paths.length > 200 || paths.some((p) => typeof p !== 'string' || !p || p.split('/').some((part, i, all) => part === '..' || part === '.' || (part === '' && i < all.length - 1))) || !Array.isArray(evidence) || evidence.some((e) => !EVIDENCE.includes(e))) return person('invalid-request', 'text, wish, paths or evidence');
  const risky = SPECIALISTS.filter((s) => s.escalate.pattern.test(text) || (s.id === 'security' && switchesOff(text)));
  if (risky.length) return person('needs-a-person', risky.map((s) => s.escalate.when).join('; '), risky.map((s) => s.id));
  if (wants === 'patch' && !paths.length) return person('no-paths', 'a patch needs the files it may change');

  let chosen: Specialist, confidence = 1;
  if (paths.length) {
    const owners = new Set(paths.map((p) => areaOf(p)?.id ?? ''));
    if (owners.has('')) return person('no-expertise', 'no field covers every path', [...owners].filter(Boolean).sort());
    if (owners.size > 1) return person('several-areas', 'split it, one field for each part', [...owners].sort());
    chosen = SPECIALISTS.find((s) => owners.has(s.id))!;
  } else {
    const list = text.replace(CLAIMED_ROLE, ' ').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem);
    const said = new Set([...list, ...list.slice(1).map((w, i) => `${list[i]} ${w}`)]);
    const count = (set: ReadonlySet<string>): number => [...set].filter((w) => said.has(w)).length;
    const scored = cues.map(({ s, terms, words }) => ({ s, n: SUPPORT.term * count(terms) + SUPPORT.word * count(words) })).filter((x) => x.n).sort((a, b) => b.n - a.n || (a.s.id < b.s.id ? -1 : 1));
    const [first, second] = scored;
    if (!first) return person('no-expertise', 'no word of any field');
    confidence = first.n / (first.n + (second?.n ?? 0));
    if (second && first.n >= SUPPORT.term && second.n >= SUPPORT.term && confidence < SUPPORT.alone) return person('several-areas', 'split it, one field for each part', [first.s.id, second.s.id].sort());
    if (first.n < SUPPORT.least || confidence < SUPPORT.lead) return person('low-confidence', `support ${first.n.toFixed(1)}, share ${confidence.toFixed(2)}`, scored.slice(0, 3).map((x) => x.s.id));
    chosen = first.s;
  }
  const missing = chosen.needs[wants].filter((e) => !evidence.includes(e));
  if (missing.length) return person('insufficient-evidence', `missing: ${missing.join(', ')}`, [chosen.id]);
  const functions = chosen.functions.map((id) => functionOf(id)!).filter((f) => wants === 'answer' || f.writes.length);
  if (!functions.length) return person('may-not-write', `${chosen.id} only reads`, [chosen.id]);
  const tools = wants === 'patch' ? functions.flatMap((f) => f.tools) : functions.flatMap((f) => f.tools).filter((t) => t !== 'propose_patch' && t !== 'run_tests');
  return { outcome: 'specialist', specialist: chosen.id, functions: functions.map((f) => f.id), tools: [...new Set(tools)], basis: paths.length ? 'paths' : 'words', confidence, next: wants === 'patch' ? 'qualify' : 'answer-with-citations' };
}
