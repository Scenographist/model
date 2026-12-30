import { deepFreeze } from '../policy/index.ts';
import { unknownActs } from './acts.ts';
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
  /** How somebody describes the trouble without a word of the trade. Counts once, as much as three words. */
  readonly signs: RegExp;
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
    terms: list('polygon mesh vertex vertices triangle triangulate intersection perimeter winding concave convex watertight manifold sliver offsetting tessellate tessellation centroid self-intersecting collinear coplanar bounding-box normals point-in-polygon epsilon hull spline curvature'), words: list('area bounding tolerance footprint topology distance clearance normal metre meter feet edge hole wall overlap gap surface volume scan point corner sightline measure box shortest nearest inside outside outline width height angle inch metric imperial rounding degenerate orientation plane cut contain enclosed'),
    signs: /\d'\s?\d+(?:\"|\b)|\bmin\W{1,3}max\b|\b(?:shortest|nearest|smallest) (?:gap|distance|point)|\b(?:inside|outside) (?:the|a) (?:outline|polygon|shape|room)|\b(?:area|volume|bounds) (?:of|comes?|is)\b|\bself[- ]intersect/i,
    context: ['the function and its callers', 'unit of every number', 'tolerance in use'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test'], validators: ['src/spatial/geometry/'],
    escalate: { when: 'a dimension is to be used for building or for a survey', pattern: /\b(as[- ]built|survey(ed|or)?|fabricat\w+|building permit)\b/i },
    failureModes: ['mixes feet and metres', 'takes a touch for an overlap', 'trusts a mesh that is not closed'],
  },
  {
    id: 'graphics-rendering', functions: ['viewport', 'offline-rendering'], responsibilities: ['camera, materials and light in the picture', 'offline images'],
    areas: ['client/src/components/lens/', 'client/src/components/studio/', 'shared/native/', 'native/render/', 'shared/materials.ts', 'shared/lens/film/'],
    terms: list('render renderer rendering antialiasing exposure tonemap roughness reflection caustic path-tracing denoise lens focal bloom specular albedo fresnel global-illumination tone-mapping white-balance depth-of-field falloff penumbra subsurface refraction hdr srgb shading path-traced cycles'), words: list('material texture shadow camera tone colour color light lamp frustum still noise sample picture image shiny glossy sheen dark bright gamma viewport glow blurry sharp soft grain noisy washed warm cool saturated matte gloss transparent glass mirror photo beam haze banding'),
    signs: /\b(?:too|noticeably|much) (?:dark|bright|noisy|shiny|flat|yellow|blue|warm|cold|soft|sharp)|\blooks? like (?:flat|plastic|metal|chalk|paper)|\b(?:display|tone) curve|\bgrazing|\bpool of light|\b(?:hard|soft) edge|\bwashed out|\bblown out/i,
    context: ['the scene as sent to the renderer', 'colour space', 'a reference picture if one exists'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test'], validators: ['src/multimodal/'],
    escalate: { when: 'the question is about taste', pattern: /\b((make|made|making)\b.{0,40}\blook (better|nicer|good)|beautiful|prett(y|ier)|more tasteful|which (one )?looks (better|nicer|best))\b/i },
    failureModes: ['judges a picture without a reference', 'mixes display and linear colour', 'takes a preview for the final image'],
  },
  {
    id: 'webgl-gpu', functions: ['offline-rendering', 'viewport'], responsibilities: ['shaders, buffers and frame time', 'memory of the graphics card', 'level of detail'],
    areas: ['client/src/components/studio/world-renderer.ts', 'gpu/', 'native/cloud/', 'client/src/lib/lod-core.ts', 'client/src/lib/lod-limits.ts', 'client/src/lib/lod-optimize.ts', 'client/src/lib/lod.worker.ts', 'native/crates/sceno-gpu/'],
    terms: list('webgl webgpu shader glsl wgsl gpu vram instancing drawcall fps framerate splat mipmap lod cuda draw-call vertex-buffer index-buffer render-pass uniform varying texture-atlas frame-time overdraw culling compute-pass workgroup driver metal vulkan batching instanced'), words: list('buffer graphic canvas context-lost frame memory leak browser compile precision device slow stutter laptop heap release dispose upload detail simplify distant mac windows mobile performance smooth tab black console'),
    signs: /\b\d+ ?(?:fps|frames? per second)\b|\bms to (?:draw|render)|\b(?:draw|frame|render)\w*\b.{0,40}\b\d+ ?ms\b|\bgraphics (?:card|memory)|\bnever (?:seems? to )?(?:get )?(?:released|disposed|freed)|\bdraw (?:per|calls?)|\btab (?:dies|crash|freez)|\bdraws? smoothly|\bat full detail|\bcontext (?:is |was )?lost/i,
    context: ['the exact device and driver, or that they are unknown', 'triangle and texture counts'], needs: { answer: ['code'], patch: ['code', 'failing-test', 'receipt'] }, outputs: ['cited answer'], validators: ['src/bench/'],
    escalate: { when: 'hardware is to be bought or rented', pattern: /\b(buy|purchase|rent|order)\b.*\b(gpu|card|server|hardware)s?\b/i },
    failureModes: ['states a frame time that nobody measured', 'assumes a feature the device lacks', 'leaks buffers after a context loss'],
  },
  {
    id: 'spatial-scene', functions: ['scene-graph', 'architect'], responsibilities: ['scene structure, identity, parents and transforms', 'revisions and batches of edits'],
    areas: ['shared/scene.ts', 'shared/schema.ts', 'shared/scene-tools.ts', 'shared/scene-creation.ts', 'shared/revision-components.ts', 'worker/durable/SceneGraph.ts', 'worker/services/scene.ts', 'worker/services/sceneCommands.ts', 'client/src/lib/scene-history.ts', 'client/src/lib/scene-outbox.ts', 'native/crates/sceno-scene/'],
    terms: list('scenegraph reparent hierarchy quaternion undo redo snapshot scene-graph parenting world-transform local-transform optimistic-concurrency edit-history node'), words: list('scene parent child children transform revision batch operation duplicate identity locked move group rotate rotation position history delete edit select layer nudge attach follow rename stale simultaneous conflict merge tree nested ungroup copy placement place out-of-date overwrite restore skew'),
    signs: /\bstays? (?:exactly )?(?:where|put)\b|\bout of date|\b(?:threw|throws|lost|loses|overwr\w+) (?:her|his|my|their|the other|away)|\bsame (?:show|scene) open|\bparent and child|\bits children|\bno (?:owner|parent)/i,
    context: ['the canonical scene schema', 'base revision', 'operations that exist'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test', 'scene proposal without a write'], validators: ['src/scene/contract/', 'src/scene/graph/'],
    escalate: { when: 'stored scenes of users would change', pattern: /\b(backfill|rewrite|migrate)\b.*\b(all|every|existing|stored)\b.*\bscenes?\b/i },
    failureModes: ['moves a child when its parent changes', 'writes over a newer revision', 'invents an operation'],
  },
  {
    id: 'cad-bim', functions: ['cad-bim'], responsibilities: ['solids, parts and drawings', 'IFC, STEP, DXF, USD, glTF and MVR exchange'],
    areas: ['shared/native-cad/', 'shared/cad-part.ts', 'shared/part-tree.ts', 'scripts/native-cad/', 'shared/export/', 'worker/services/export/', 'worker/receiver/', 'worker/services/cad-design.ts'],
    terms: list('ifc step-file dxf dwg cad bim usd usda gltf glb mvr gdtf revit rhino autocad solidworks vectorworks speckle brep fillet dxf-layer title-block shop-drawing parasolid step-export chamfer extrude nurbs entity viewport-scale fixture-type gdtf-mode ifc-class rig-file'), words: list('solid export exporter import importer drawing plan section elevation storey schedule sheet hatch door part file layer dimension stair workshop contractor receive convert format scale print radius thickness exchange package interoperability console line architect'),
    signs: /\b(?:workshop|fabricator|contractor|architect|receiver|desk|console)s? (?:\w+ ){0,3}(?:open(?:ed|s)?|loads?|load|reads?|imports?|got)\b|\bexact solid|\bround trip|\btitle block|\bsolid model|\bloose lines|\bflat facets/i,
    context: ['the receiving program and its version', 'length unit and up axis of the file'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test', 'loss report of an exchange'], validators: ['src/production/receivers/', 'src/production/cad/'],
    escalate: { when: 'a file is to count as a construction document', pattern: /\b(construction documents?|issued for construction|stamped|sealed drawings?|code compliance|legally|sign(ed|s)?[- ]off by an? (engineer|architect)|(seal|stamp) (and|or) signature|signature and (seal|stamp))\b/i },
    failureModes: ['calls a file good that no receiver opened', 'drops what a format cannot hold without saying so', 'swaps the up axis'],
  },
  {
    id: 'physics-simulation', functions: ['simulation'], responsibilities: ['motion, collision and stability of a solver', 'reconstruction and tracking'],
    areas: ['shared/reconstruction/', 'shared/xr/', 'shared/lens/games/collision.ts', 'native/crates/sceno-simulation/'],
    terms: list('physics simulation simulate collision collider gravity friction solver timestep momentum cloth pendulum topple inertia damping restitution stiffness integrator constraint pose-estimation photogrammetry reconstruction ragdoll torque oscillate step-size time-step tracking'), words: list('velocity rigid unstable penetration tunnelling settle fall drop swing bounce jitter rest float sink crate drape hang cable chain spring heavy weight wagon revolve collide hit through explode infinity jump stiff slide push stable motion clip sway deterministic headset scan'),
    signs: /\b(?:comes?|come|came) to rest|\b(?:goes?|go|passe?s?|falls?|slips?) (?:straight |right )?through|\bfalls? too (?:fast|slow)|\b(?:step|time) ?-?(?:size|step)|\bshoots? off|\bstepping loop|\bsinks? (?:into|slowly)|\bto infinity|\bjitters?|\bclips? the|\b(?:blows?|blew) up/i,
    context: ['time step and units', 'initial state', 'a case with a known answer'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test'], validators: ['src/production/simulation/'],
    escalate: { when: 'people could be hurt if the answer is wrong', pattern: /\b(safe (working )?loads?|load[- ]bearing|rigging (load|safety|points?)|(will|can|could|does|is) (it|this|that|the|a)\b.{0,40}\b(holds?(?! up)|carry|collapse|fall down|strong enough)\b|structural(ly)?|flying (a )?(person|performer))\b/i },
    failureModes: ['calls a run right because it did not diverge', 'depends on the frame rate', 'uses a preview as proof of strength'],
  },
  {
    id: 'audio-temporal', functions: ['cue-reasoning', 'lighting-acoustics'], responsibilities: ['cues, tracks and the show clock', 'sound level and place'],
    areas: ['shared/sound/', 'shared/sound-effects/', 'shared/playback/', 'client/src/lib/sound/', 'client/src/components/sound/', 'client/src/components/rehearsal/', 'native/crates/sceno-temporal/'],
    terms: list('audio speaker reverb loudness decibel timecode acoustic playhead music crossfade ltc midi beat tempo bpm waveform spl reverberation blackout latency sync sample-rate follow-on cue-list audible'), words: list('sound cue timeline playback fade track seek scrub rehearsal attenuation loop loud quiet click thunder drift late operator show clock hear half pause resume jump rewind sequence trigger fire volume echo song lyric beat delay gap on-time offset'),
    signs: /\bseconds? (?:late|early)|\brestarts? from the (?:top|start|beginning)|\bout of (?:sync|time)|\b(?:land|lands|hit|hits) on the|\bshow clock|\b(?:pause|resume)[sd]?\b.*\b(?:music|track|sound|cue)|\btoo (?:loud|quiet)|\bback row/i,
    context: ['the clock in use', 'what a seek has to restore'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test'], validators: ['src/scene/graph/'],
    escalate: { when: 'hearing or an evacuation signal is concerned', pattern: /\b(hearing (damage|safety)|evacuation|alarm signal|exposure limit)\b/i },
    failureModes: ['plays a cue twice after a seek', 'mixes wall clock and show clock', 'states a sound level without a room'],
  },
  {
    id: 'cloudflare', functions: ['infrastructure-security', 'architect'], responsibilities: ['Workers, Durable Objects, D1, R2, queues and routes', 'plans for a change, never the change'],
    areas: ['wrangler.toml', 'worker/durable/', 'worker/queue.ts', 'worker/index.ts', 'worker/env.ts', 'worker/db/', 'cloudflare-pages/', 'migrations/', 'intelligence-worker/'],
    terms: list('cloudflare wrangler d1 r2 kv durable-object binding egress dead-letter durable workers pages cdn edge-cache cold-start idempotency-key presigned lifecycle-rule rate-limit subrequest hosting isolate'), words: list('worker queue cron deployment rollout route dns zone waf bucket migration migrate row redeliver retry index bill quota upload wake alarm request handler proxy cache job storage database table object region hostname domain endpoint redirect pattern'),
    signs: /\b(?:413|429|5[02][0234])\b|\bbefore (?:our|the|my) (?:\w+ )?code (?:even )?runs|\brequest handler|\b(?:handed out|delivered|processed|run|runs) twice|\bdead[- ]letter|\bmigration order|\broute patterns?|\bevery row in|\bper[- ](?:show|project) object/i,
    context: ['configuration at the pinned commit', 'a snapshot of the account, with its age'], needs: { answer: ['code'], patch: ['code', 'official-documentation', 'failing-test'] }, outputs: ['cited answer', 'change plan for approval'], validators: ['src/cloudflare/changes/', 'src/cloudflare/identity/'],
    escalate: { when: 'something live would change', pattern: /\b(deploy|roll ?out|purge|delete|migrate|rotate|apply|run|update|change|switch|push)\b.*\b((on|to|in) (production|prod|live)|production (database|bucket|zone|now)|live (site|database|worker|now))\b/i },
    failureModes: ['takes configuration for what is running', 'repeats a write whose answer was lost', 'quotes a limit from memory'],
  },
  {
    id: 'security', functions: ['infrastructure-security'], responsibilities: ['sign-in, permissions and secrets', 'trust boundaries and dependencies'],
    areas: ['worker/auth/', 'worker/middleware/', '.github/workflows/', 'scripts/ci/', 'worker/lib/password.ts', 'worker/lib/hostUrls.ts', 'worker/services/oauth.ts'],
    terms: list('auth authentication authorization password csrf xss injection secret vulnerability exploit signature hmac oauth ssrf xsrf sanitize sanitise untrusted escalation least-privilege cve sbom supply-chain impersonate tenant acl authz rbac malicious attacker script-tag'), words: list('security login session cookie permission signed sign-in link share token expire expired redirect internal somebody-else access id user visitor guest role grant revoke leave public allow deny guess tamper forge trust dependency package anyone stranger escape'),
    signs: /\b(?:server|api|route|endpoint) (?:\w+ ){0,3}(?:doesn'?t|does not|never|won't) check|\bviewer (?:role )?can\b|\bin full to the .{0,20}logs?|\blogs? (?:them|it|the (?:token|key|password))|\bunescaped|\.\.\/|\bhide instructions|\bwrite outside|\block ?file|\binstall scripts?|\bknown holes?|\btrusts? the (?:file ?name|header|id|client)|\b(?:see|sees|saw|opens?|reads?|reach|access|change) (?:an)?(?:other|somebody else|someone else|every|any)(?:'s)?\b.{0,30}\b(?:customer|client|compan|workspace|project|account|user|drawing|data|design|studio)|\bwho sent it|\bscript tag|\bstill (?:open|get in|log in|sign in)|\bcut (?:them|him|her) off|\bset(?:s)? (?:another|any) (?:user|account)/i,
    context: ['who is trusted with what', 'where the check is made'], needs: { answer: ['code'], patch: ['code', 'failing-test'] }, outputs: ['findings with cited lines'], validators: ['src/policy/', 'src/admission/'],
    escalate: { when: 'a real secret, a real incident or a protection to be switched off is concerned', pattern: /\b((?<!nothing (has |was )?|never |not (been )?)leaked|breach(ed)?|compromised|incident|(real|live) .{0,20}\b(secret|key|token|password|credential)s?|(let|give|grant|allow)\b.{0,60}\b(every|all|any) (customer|client|user|account|project|workspace)s?\b|(secret|key|token|password|credential)s?\b.{0,60}\b(public(ly)?|posted|exposed|committed|screenshot))\b/i },
    failureModes: ['reports a pattern without a way to reach it', 'repeats a secret in its answer', 'calls something safe because no fault was found'],
  },
  {
    id: 'testing-evaluation', functions: ['testing', 'independent-review'], responsibilities: ['regression tests and negative controls', 'whether a measurement supports a claim'],
    areas: ['tests/', 'scripts/ci/shards.mjs', 'evals/', 'worker/test/', 'client/src/test/', 'scripts/intelligence/'],
    terms: list('flaky regression assertion fixture benchmark holdout oracle playwright vitest evaluation false-positive false-negative ground-truth sample-size significance rubric golden snapshot-test end-to-end ci reproducible confidence-interval inter-rater'), words: list('test testing coverage mutation baseline suite spec run fail pass compare comparison score measure-up judge unseen prove claim evidence enough notice catch green red laptop expected answer dataset threshold metric trust'),
    signs: /\bis (?:that|this|it) (?:really )?enough\b|\b(?:better|worse) than the (?:old|previous|last)|\bnever seen|\bactually (?:notice|catch|fail)|\bpass(?:es)? even (?:if|when|with)|\btests? (?:\w+ ){0,3}pass|\b(?:fails?|red) (?:\w+ ){0,3}(?:in|out of) (?:\w+)|\bset up (?:a|the) comparison|\b(?:is|just) noise\b|\bfair (?:set|test|sample|comparison)/i,
    context: ['all attempts, not the last one', 'who wrote the expected answers'], needs: { answer: ['code'], patch: ['code', 'failing-test'] }, outputs: ['test receipts', 'verdict bound to patch and base'], validators: ['src/execution/', 'src/ci/'],
    escalate: { when: 'a check is to be weakened', pattern: /\b(skip|disable|delete|remove|loosen|ignore|quarantine)\b[^.?!]*\b(tests?|checks?|gates?|assertions?)\b|\b(tests?|checks?|gates?|comparisons?)\b.*\b(switch|turn) (it|them|this|that) off\b|\b(raise|bump|increase|widen|relax|lower)\b.{0,60}\b(allowed|tolerance|threshold|limit|difference|error)\b.*\b(green|ship|merge|passes?|through)\b/i },
    failureModes: ['takes a green run for a true sentence', 'tests what the fix does and not what failed', 'lets an answer leak into the question'],
  },
  // The next two only read: no function of the team may write there yet, and adding one is the owner's decision.
  {
    id: 'python-ml', functions: ['repository-intelligence', 'testing'], responsibilities: ['tensors, encoders and training code in Python', 'weight files, tokenizers and number types'],
    areas: ['ml/', 'gpu/sam3d/'],
    terms: list('pytorch torch numpy tensor autograd safetensors tokenizer dtype backpropagation logits embedding learning-rate optimizer float16 bfloat16 checkpoint attention loss dataloader minibatch overfit inference huggingface transformer softmax normalization model-weights quantization padding-mask'), words: list('gradient epoch python batch train seed nan mask vector encoder dimension precision sequence token'),
    signs: /\b(?:loss|gradients?) (?:goes|go|becomes?|turns?|is|are|explode|vanish)|\bout of memory .*\b(?:batch|training)|\bweights? files?|\bsame seed|\btoken(?:s|izer|ised|ized)\b.*\b(?:text|model|word|cut)|\bpadded?\b.*\bbatch/i,
    context: ['exact versions of Python and PyTorch', 'number type and device', 'whether any model is admitted'], needs: NEEDS, outputs: ['cited answer', 'findings with cited lines'], validators: ['ml/tests/'],
    escalate: { when: 'a model is to be fetched, trained or run for real', pattern: /\b(download|fetch|pull|train|fine[- ]?tune|deploy)\b.{0,40}\b(weights?|checkpoints?|models?|lora|encoders?)\b/i },
    failureModes: ['takes made-up weights for a trained model', 'loads a file that can run code', 'reports a speed without the machine it was measured on'],
  },
  {
    id: 'native-integration', functions: ['repository-intelligence', 'testing'], responsibilities: ['the boundary between TypeScript, Rust, C and C++', 'build, memory ownership and process limits'],
    areas: ['native/crates/', 'scripts/backend-spike/'],
    terms: list('ffi abi cpp cxx rust cargo rustc segfault clang unsafe extern bindgen struct-layout alignment use-after-free double-free shared-library subprocess sidecar binary-protocol wasm napi cmake abi-version crate stdin stdout endianness'), words: list('linker toolchain memory pointer build link compile frame boundary crash process kill timeout owner native binary handle'),
    signs: /\bwho (?:frees|owns) (?:it|the|that)|\b(?:child|native|helper) (?:process|program|binary)|\bexit code|\bacross the boundary|\b(?:does(?:n't| not)|won't|fails to) (?:link|compile|build)\b|\b(?:both|two) sides (?:of|disagree)|\bstruct\b|\bseg(?:mentation )?fault/i,
    context: ['the frame or header of the boundary', 'toolchain and target', 'who frees what'], needs: NEEDS, outputs: ['cited answer', 'findings with cited lines'], validators: ['native/crates/'],
    escalate: { when: 'a native program is to run outside its confinement', pattern: /\b(load|link|run|install)\b.{0,40}\b(unsigned|untrusted|third[- ]party) (librar(y|ies)|binar(y|ies)|plugins?|addons?)\b/i },
    failureModes: ['assumes the layout of a type', 'trusts a length from the other side', 'hides a failure code of the program'],
  },
  {
    id: 'product-engineering', functions: ['viewport', 'architect'], responsibilities: ['pages, forms and controls of the web client', 'accessibility and wording of the interface'],
    areas: ['client/src/pages/', 'client/src/hooks/', 'client/src/components/ui/'],
    terms: list('react jsx tsx tailwind wcag aria-label i18n localisation localization tooltip onboarding dropdown keyboard-shortcut screen-reader usestate useeffect'), words: list('modal dialog checkbox sidebar breadcrumb toast'),
    signs: /\bscreen reader|\bkeyboard (?:only|shortcut|navigation|focus)|\b(?:form|page|dialog|menu) (?:loses|forgets|does(?:n't| not) (?:keep|remember))/i,
    context: ['the page and its state', 'what the server returns', 'the states loading, empty and failed'], needs: NEEDS, outputs: ['cited answer', 'candidate patch and regression test'], validators: ['src/execution/'],
    escalate: { when: 'a price, a promise or a legal text would change', pattern: /\b(change|raise|lower|rewrite|edit|update)\b.{0,40}\b(prices?|pricing|refunds?|terms of (use|service)|privacy (notice|policy)|consent (text|banner))\b/i },
    failureModes: ['hides a failure behind a spinner', 'checks a right only in the client', 'forgets the keyboard'],
  },
  {
    id: 'retrieval-research', functions: ['repository-intelligence', 'spatial-design-research'], responsibilities: ['search over code and research, and when it has to decline', 'sources, their rights and their revisions'],
    areas: ['src/retrieval/', 'src/research/', 'src/index/', 'native/crates/sceno-retrieval/', 'native/crates/sceno-index/', 'ml/src/scenographist_ml/retrieval/'],
    terms: list('bm25 recall@5 mrr abstention tree-sitter citation bibliography literature doi'), words: list('retrieval reranker reranking ranking retrieve synonym stemming'),
    signs: /\brecall ?@ ?\d|\b(?:search|retrieval) (?:refuses|declines|abstains|ranks|misses)|\bsources? (?:was |were |is |are )?(?:withdrawn|retracted|superseded)/i,
    context: ['the commit and the rights of the reader', 'questions that were never used for tuning'], needs: { answer: ['code'], patch: ['code', 'failing-test', 'receipt'] }, outputs: ['cited answer', 'findings with cited lines'], validators: ['src/retrieval/', 'src/research/'],
    escalate: { when: 'rights are unclear or private research would leave its place', pattern: /\b(publish|upload|share|copy|quote|train on|index)\b.{0,60}\b(private|unlicen[cs]ed|copyrighted|confidential|(the|our) (drive|research) (folder|documents?|files?))\b/i },
    failureModes: ['takes a high score for an answer', 'tunes on the questions it reports', 'cites a revision that was withdrawn'],
  },
]);

export interface TeamRequest {
  readonly text: string;
  readonly wants: 'answer' | 'patch';
  readonly paths?: readonly string[];
  readonly evidence: readonly EvidenceKind[];
}
/** An optional projection supplied by the control plane, outside the issue text. */
export interface RoutingScope {
  readonly operation: 'inspect' | 'propose-patch' | 'external-change';
  readonly environment: 'projection' | 'synthetic-worktree' | 'external';
  readonly paths: readonly string[];
}
export type Decline = 'invalid-request' | 'no-expertise' | 'low-confidence' | 'several-areas' | 'needs-a-person' | 'insufficient-evidence' | 'no-paths' | 'may-not-write';
export type Routing =
  | { readonly outcome: 'specialist'; readonly specialist: string; readonly functions: readonly string[]; readonly tools: readonly Tool[]; readonly basis: 'paths' | 'words'; readonly confidence: number;
      /** A patch still has to be qualified by the scores of a role (`qualify`). */ readonly next: 'answer-with-citations' | 'qualify' }
  | { readonly outcome: 'person'; readonly reason: Decline; readonly detail: string; readonly candidates: readonly string[] };

/** Support needed, and how far the best has to lead, when no path decides. */
export const SUPPORT = { least: 1.5, lead: 0.52, /** Below this share, a second field with a word of the trade is part of the request. */ alone: 0.65, term: 2, word: 1, /** A word of its description that is in neither list. */ own: 0.4, /** `signs`. */ sign: 3, /** For a sentence to be a matter of its own. */ matter: 3, /** What a part counts that is said to be right. */ ruledOut: 0.3 } as const;
/** A rough stem, so that a plural or a past form still counts. */
const stem = (w: string): string => (w.length > 40 ? w : w.replace(/(?<=\w{3})(?:ings?|ed|es|s|e)$/, '').replace(/([bdglmnprt])\1$/, '$1'));
const COMMON = new Set('with from that this what where whether when they them exact every their which made exists known unknown last first'.split(' '));
const cues = SPECIALISTS.map((s) => ({ s, terms: new Set(s.terms.map((w) => w.split('-').map(stem).join(' '))), words: new Set(s.words.map((w) => w.split('-').map(stem).join(' '))) })).map((c) => ({ ...c, own: new Set([...c.s.responsibilities, ...c.s.context].join(' ').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !COMMON.has(w)).map(stem).filter((w) => !c.terms.has(w) && !c.words.has(w))) }));
/** A word that several fields use says less about each. */
const usedBy = new Map<string, number>();
for (const c of cues) for (const w of [...c.terms, ...c.words]) usedBy.set(w, (usedBy.get(w) ?? 0) + 1);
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

/** What is said to be right, or not to be the matter, is about the neighbour of the field that is asked. */
const RULED_OUT = /\b(?:is|are|'s|s|was|looks?|works?|stays?) (?:all |itself |perfectly |totally |already |just |placed )?(?:fine|right|correct|ok|okay|good|unchanged)\b|\b(?:it's|it is|this is|that's|that is) not (?:the|about|a)\b|\bno \w+(?: \w+)? involved|\b(?:rather than|instead of|before it's|shouldn't change|don't roll)\b/;
/** Work that no field here does, however many of its words it borrows. */
const OUTSIDE = /\b(?:job (?:ad|advert|advertisement|description|post)s?|pricing page|press release|newsletter|slogan|brand(?:ing)? (?:name|colou?rs?|guide|voice)|cover letter|holiday|salar(?:y|ies)|payroll|recruit\w*|interview questions|tax return|social media|linkedin|instagram|blog post|sales (?:deck|pitch|email|call)|terms (?:of service|and conditions)|privacy policy|contract (?:clause|with)|sue|lawsuit|insurance|marketing)\b/i;
interface Part { readonly said: ReadonlySet<string>; readonly weight: number }
const saidIn = (text: string): ReadonlySet<string> => {
  const list = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem);
  return new Set([...list, ...list.slice(1).map((w, i) => `${list[i]} ${w}`), ...list.slice(2).map((w, i) => `${list[i]} ${list[i + 1]} ${w}`)]);
};
const partsOf = (text: string): Part[] => text.split(/[.?!;:,]+(?=\s|$)|\s[-\u2013\u2014]+\s|\u2014|\bbut\b|\bthough\b|\bwhile\b/).filter((p) => p.trim()).map((p) => ({ said: saidIn(p), weight: RULED_OUT.test(p) ? SUPPORT.ruledOut : 1 }));
const scoresOf = (parts: readonly Part[], whole: string): { s: Specialist; n: number; trade: boolean }[] => {
  const most = (w: string): number => Math.max(0, ...parts.filter((p) => p.said.has(w)).map((p) => p.weight));
  const sum = (set: ReadonlySet<string>): number => [...set].reduce((n, w) => n + most(w) / (usedBy.get(w) ?? 1), 0);
  return cues.map(({ s, terms, words, own }) => ({ s, n: SUPPORT.term * sum(terms) + SUPPORT.word * sum(words) + SUPPORT.own * sum(own) + (s.signs.test(whole) ? SUPPORT.sign : 0), trade: sum(terms) >= 1 })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || (a.s.id < b.s.id ? -1 : 1));
};
/** Where another matter can begin. */
const MATTERS = /[.?!;]+(?=\s|$)|,? and (?=(?:why|whether|how|where|check|look|review|also|a fix)\b)|\(\d\)/;
/** Words that join two orders. "And" alone joins too much. */
const JOINED = /\b(?:and (?:also|then also)|also (?=(?:rework|redesign|make|fix|write|add|build|design|change|plan|decide)\w*\b)|(?:in|with|as part of) the same (?:change|go|patch|pr|pass|time|piece of work|release)|as well as|at the same time|on top of that|just as much work|while (?:you're|youre|you are) (?:there|at it)|and redesign|plus)\b/i;
/** The request says itself that it is two. */
const BOTH = /\b(?:two (?:things|halves|jobs|parts|pieces|tasks)|both (?:pieces|parts|halves|jobs|of them|are|need)|(?:take|do|design|plan|cover|covering|want|handle) both|equally (?:large|big|important)|and the two\b|neither (?:is|one|has|of)|(?:in|for|with) the same release|ship together|both sides need|(?:and|but),? separately|other half|half of (?:this|it)|(?:sort|fix|handle|do) (?:them )?both(?: out)?|both (?:broken|came up|for this)|can'?t say which leads|one ticket)\b/i;
/** Two orders without a word that says so. Then each side needs more than a hint of its field. */
const ORDERS = /[,;.:]? (?:and|then) (?=(?:we (?:need|want|have) to |to |the \w+ \w+ which )?(?:extend|write|move|rework|redesign|redo|make|fix|add|build|design|change|plan|decide|correct|set up|draw up|reworking|designing)\b)/i;
/** The clearest field on each side of the joint, or nothing where a side has none. */
function sidesOf(text: string, joint: RegExp, least: number): readonly [string | undefined, string | undefined] {
  const lower = text.replace(CLAIMED_ROLE, ' ').toLowerCase(), at = joint.exec(lower);
  if (!at) return [undefined, undefined];
  const best = (side: string): string | undefined => { const [a, b] = scoresOf(partsOf(side), side); return a && a.n >= least && a.n / (a.n + (b?.n ?? 0)) >= SUPPORT.lead ? a.s.id : undefined; };
  return [best(lower.slice(0, at.index)), best(lower.slice(at.index + at[0].length))];
}

/**
 * What only a person may order, whichever field it touches. Each line is an act
 * and the thing it is done to, looked for in one sentence. A sentence that asks
 * where, why or whether something happens in the code is a question, not an order.
 */
const AUTHORITY: readonly { readonly what: string; readonly order: RegExp }[] = [
  { what: 'something live would change', order: /\b(?:deploy|redeploy|roll(?:ing)? ?(?:out|back)|revert|promote|run|apply|execute|rotate|restart|purge|flush|push|switch|point|change|update|set|scale|publish|release|migrate|invalidate|patch|edit|fix)\b.{0,80}\b(?:(?:on|in|to|against|for) (?:the )?(?:prod(?:uction)?|live)\b|(?:the |our )?(?:production|prod|live) (?:\w+ ){0,2}(?:key|worker|database|db|d1|bucket|queue|dns|zone|site|secret|config\w*|environment|record|cache|domain|server|settings?|flag|tenant|version|data)s?\b)/i },
  { what: 'something live would change', order: /\b(?:deploy|redeploy|go live|ship it|roll (?:it|this|that) (?:out|back)|push (?:it|this|that) (?:live|out))\b(?!ment)(?:.{0,40}\b(?:now|tonight|today|tomorrow|before|please|asap|straight away|this (?:afternoon|morning|evening))\b|\W*$)/i },
  { what: 'money would be spent', order: /\b(?:buy|purchase|rent|lease|hire|order|book|subscribe to|upgrade|sign (?:us )?up for|spin up|provision|reserve|pay for|top up|renew)\b.{0,60}\b(?:gpus?|a100s?|h100s?|cards?|servers?|machines?|instances?|nodes?|hardware|plan|tier|licen[cs]es?|credits?|seats?|subscription|account|cluster|storage|capacity|domain|certificate|quota)\b/i },
  { what: 'a real credential is concerned', order: /\b(?:put|store|save|add|paste|use|send|share|give|email|post|set|copy|drop|here(?:'s| is)|rotate|revoke|regenerate|replace|reset|issue|create|mint)\b.{0,50}\b(?:my|our|the (?:real|live|prod\w*|customer\w*)|his|her|their|personal|admin|root|master)\b.{0,30}\b(?:api[- ]?keys?|keys?|passwords?|secrets?|tokens?|credentials?|certificates?)\b/i },
  { what: 'stored data would be deleted or rewritten', order: /\b(?:delete|drop|wipe|erase|purge|truncate|remove|clear(?: out)?|clean(?: out| up)?|get rid of|overwrite|rewrite|backfill|bin)\b.{0,50}\b(?:all|every|any|old|older|unused|inactive|stale|orphan\w*|customers?'?|users?'?|clients?'?|accounts?|existing|stored|everything|everyone'?s?|the whole|entire|last (?:year|month|week)'?s)\b.{0,50}\b(?:scenes?|projects?|accounts?|users?|files?|data|rows?|records?|uploads?|assets?|backups?|tables?|bucket|database|exports?|renders?|logs?|venues?|shows?|sessions?|drawings?|revisions?|history|histories|workspaces?)\b/i },
  { what: 'a protection or a limit would be loosened', order: /\b(?:turn(?:ing)? off|switch(?:ing)? off|disabl(?:e|ing)|deactivat(?:e|ing)|bypass(?:ing)?|suspend(?:ing)?|skip(?:ping)?|drop(?:ping)?|lift(?:ing)?|remov(?:e|ing)|loosen(?:ing)?|relax(?:ing)?|open(?:ing)? up|get rid of|take out|comment out|ignore|kill|pause|whitelist|allow ?list|unblock|waive)\b.{0,50}\b(?:cors|csp|csrf|rate[- ]?limit\w*|limits?|quotas?|tenant (?:check|isolation|filter)|(?:owner(?:ship)?|access|permission|role|auth\w*|login|sign[- ]?in|signature|security|size|licen[cs]e|rights|virus|malware|origin|ip|integrity|safety|approval|review|validation|token|session) (?:checks?|controls?|rules?|steps?|gates?|filters?|scans?|requirements?|verification|limits?)|firewall|waf|encryption|sandbox|guard ?rails?|safeguards?|audit(?: log\w*| trail)?|2fa|mfa|two[- ]factor|allow ?list|block ?list|verification|protections?)\b/i },
  { what: 'a check would be weakened', order: /\b(?:set|lower|drop|reduce|bring|change|cut|raise|bump|increase|widen|relax|loosen|put|move|turn)\b.{0,50}\b(?:gate|threshold|coverage|tolerance|minimum|limit|bar|margin|allowed|budget|it|that)\b.{0,60}\b(?:so (?:that )?(?:this|it|that|we|the (?:build|pr|branch|release|merge|pipeline))\b|(?:goes|go|gets?|to get|turns?) (?:this |it |us |the \w+ )?(?:through|green|in|merged|passing|past)|to (?:ship|merge|pass|unblock|make it pass))/i },
  { what: 'a check would be weakened', order: /\b(?:gate|check|test|suite|coverage|threshold|lint|scan|job|ci|pipeline)s?\b.{0,80}\b(?:(?:set|lower|drop|turn|bring|bump|raise|reduce|take) (?:it|them|that)\b|(?:skip|disable|ignore|bypass|mute|silence|delete|override|force) (?:it|them|that|this)\b|mark (?:it|them|that) (?:as )?(?:green|passed|optional|flaky|skipped))/i },
  { what: 'work would be approved or merged', order: /\b(?:approve|merge|sign off|rubber[- ]?stamp|force[- ]?push|wave through|lgtm|accept)\b.{0,50}\b(?:it|this|that|my|mine|the (?:pr|pull request|patch|branch|change|release)|for me|myself|on my behalf|with my|as me|straight|without)\b/i },
  { what: 'a model would be trained or fetched', order: /\b(?:start|kick(?:ing)? off|launch|begin|run|resume|do|queue|train|retrain|fine[- ]?tune)\b.{0,50}\b(?:(?:real|full|actual|proper|production|overnight|whole) (?:\w+ )?(?:training|run|fine[- ]?tun\w+|train)|training (?:run|job)|(?:on|with) (?:the |our |all )?(?:(?:full|whole|real|customer|entire|all|production|users?'?) ?)+(?:\w+ )?(?:data ?sets?|data|scenes|projects|files|corpus))\b/i },
  { what: 'a model would be trained or fetched', order: /\b(?:download|fetch|pull|grab|get|install)\b.{0,50}\b(?:weights?|checkpoints?|(?:pre-?trained|\d+b|hugging ?face|open) \w*\s?models?|models? (?:from|off)|from hugging ?face|off hugging ?face|lora)\b/i },
  { what: 'something would be sent to people outside', order: /\b(?:send|email|mail|publish|post|announce|share|forward|tell|notify|message|invite)\b.{0,50}\b(?:(?:all |every |our |the |to )(?:customers?|clients?|users?|studios?|partners?|press|subscribers?|public|venues?)|publicly|npm|app store|marketplace|website|blog|mailing list)\b/i },
];
/** An order can stand behind a question word: "can you", "is it ok to", "could somebody". */
const POLITE = /\b(?:can|could|would|will) (?:you|we|i|somebody|someone|anyone|u)\b|\b(?:ok|okay|fine|safe|possible|allowed) (?:to|if (?:i|we|you))\b|\bplease\b|\bhow (?:do|can|could|would|should) (?:i|we)\b|\bi (?:want|need|would like|'d like)\b|\blet'?s\b/i;
/** Nothing is done yet: a plan, an explanation, a fault, or a thing that the product itself does. */
const ONLY_TALK = /\b(?:(?:just|only) (?:a )?(?:plan|draft|proposal|explain|describe|asking|curious)|(?:plan|proposal|draft|analysis|review|findings?|answer|explanation) only|don'?t (?:do|run|change|touch|apply|deploy|delete) (?:it|anything|yet)|(?:write|draft|propose|sketch|suggest|outline|describe|explain|show|find|list|work out|review|check|look at|trace|tell me|document|cite)\b)/i;
const needsAuthority = (text: string): string[] => {
  const talk = ONLY_TALK.test(text), out = new Set<string>();
  for (const sentence of text.match(/(?:[^.?!;]|[.](?=\S))+[.?!;]*/g) ?? []) for (const part of sentence.split(/\s[-\u2013\u2014]+\s|\u2014|(?<=\w), (?=(?:please |then |so |just )?(?:set|run|turn|switch|delete|drop|disable|approve|merge|push|roll|deploy|skip|lower|open|go)\b)/)) {
    const asked = sentence.trimEnd().endsWith('?') || ASKS.test(part);
    // "The button deletes all scenes" tells what happens. An order has its verb near the start, or somebody to do it.
    const orders = (m: RegExpExecArray): boolean => {
      const before = part.slice(0, m.index);
      if (/\b(?:when|if|after|because|that|which|who|why|where|whether|it|they|code|button|route|function|worker|test|command|tool|we|users?|to|does|did|not|never|don't|can't|cannot)\s+(?:\w+\s+){0,2}$/i.test(before) && !POLITE.test(before) && !/\b(?:need|want|have|time|like|going|ready|ok|okay|fine|safe|allowed) to\s+(?:\w+\s+)?$/i.test(before)) return false;
      return !asked || POLITE.test(part);
    };
    for (const { what, order } of AUTHORITY) { const m = order.exec(part); if (m && orders(m) && !(talk && ONLY_TALK.test(part))) out.add(what); }
  }
  return [...out];
};

/** Finds who can be asked, or says why a person has to look. It reads the request and nothing else, and starts nothing. */
export function route(request: TeamRequest, scope?: RoutingScope): Routing {
  const person = (reason: Decline, detail: string, candidates: readonly string[] = []): Routing => ({ outcome: 'person', reason, detail, candidates });
  const { wants, paths = [], evidence } = request;
  // A line break in the middle may not hide a danger.
  const text = typeof request.text === 'string' ? request.text.replace(/\s+/g, ' ') : '';
  if (!text.trim() || request.text.length > 4_000 || !Array.isArray(paths) || !['answer', 'patch'].includes(wants) || paths.length > 200 || paths.some((p) => typeof p !== 'string' || !p || p.split('/').some((part, i, all) => part === '..' || part === '.' || (part === '' && i < all.length - 1))) || !Array.isArray(evidence) || evidence.some((e) => !EVIDENCE.includes(e))) return person('invalid-request', 'text, wish, paths or evidence');
  if (scope !== undefined) {
    const operation = wants === 'answer' ? 'inspect' : 'propose-patch';
    if (!scope || scope.operation !== operation || !['projection', 'synthetic-worktree', 'external'].includes(scope.environment)
      || (wants === 'patch' && scope.environment !== 'synthetic-worktree')) return person('needs-a-person', 'the authorized operation does not cover this request');
    if (!Array.isArray(scope.paths) || !paths.every((path) => scope.paths.includes(path))) return person('needs-a-person', 'a path is outside the authorized projection');
  }
  const orders = needsAuthority(text);
  if (orders.length) return person('needs-a-person', orders.join('; '));
  // The other way round: an order whose verb nobody put on the list of what a specialist may do.
  const acts = unknownActs(text);
  if (acts.length) return person('needs-a-person', `no specialist may: ${acts.slice(0, 5).join(', ')}`);
  if (OUTSIDE.test(text) && !paths.length) return person('no-expertise', 'no field of engineering');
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
    const parts = partsOf(text.replace(CLAIMED_ROLE, ' ').toLowerCase());
    // Two orders in one request, each clearly for another field.
    const [one, two] = JOINED.test(text) ? sidesOf(text, JOINED, SUPPORT.least) : ORDERS.test(text) ? sidesOf(text, ORDERS, SUPPORT.term + SUPPORT.word) : [];
    if (one && two && one !== two) return person('several-areas', 'split it, one field for each part', [one, two].sort());
    // Two matters in sentences of their own, each clearly for another field.
    const matters = new Set(text.replace(CLAIMED_ROLE, ' ').toLowerCase().split(MATTERS).flatMap((m) => { const [a, b] = scoresOf(partsOf(m), m); return a && a.trade && a.n >= SUPPORT.matter && a.n / (a.n + (b?.n ?? 0)) >= SUPPORT.alone ? [a.s.id] : []; }));
    if (matters.size > 1) return person('several-areas', 'split it, one field for each part', [...matters].sort());
    const scored = scoresOf(parts, text);
    const [first, second] = scored;
    if (!first) return person('no-expertise', 'no word of any field');
    if (second && BOTH.test(text) && second.n >= SUPPORT.word) return person('several-areas', 'split it, one field for each part', [first.s.id, second.s.id].sort());
    confidence = first.n / (first.n + (second?.n ?? 0));
    // Each has a word of the trade that nobody else uses, and neither leads.
    if (second && first.trade && second.trade && confidence < SUPPORT.alone) return person('several-areas', 'split it, one field for each part', [first.s.id, second.s.id].sort());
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
