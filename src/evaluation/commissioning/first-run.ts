// The plan for one first run of a real model: what would run, on what, for how
// long and who has to allow it. An operator fills it in. It is checked here,
// and it never allows anything: the answer is always BLOCKED, with the reasons.
import { ARTIFACT_NAME, type ArtifactFile, closed, count, filesDigest, name, samePerson, sha } from '../../admission/native-grant.ts';
import { PRODUCT_ADMISSION_READ_AT, PRODUCT_ADMISSION_SCHEMA, type ProductAdmission, productDevice, productEndpoint } from '../../admission/product-admission.ts';
import { digestJson, GIT_SHA } from '../../core/digest.ts';
import { validate } from '../../core/json-schema.ts';
import { PRODUCT_REPOSITORY, PRODUCT_SHA } from '../../product/pin.ts';
import { MEMORY_RESERVE, REVIEWED_AUTHORITY } from '../../runtime/activation.ts';
import { CONTEXT_STEP } from '../../runtime/backends/llama-cpp/launch.ts';
import { LLAMA_CPP_RUNTIME } from '../../runtime/backends/llama-cpp/settings.ts';
import { MLX_RUNTIME } from '../../runtime/backends/mlx/native.ts';
import { VLLM_RUNTIME } from '../../runtime/backends/vllm/native.ts';
import { deviceBytes, type HostCapability } from '../../runtime/supervisor/capability.ts';

export const FIRST_RUN_SCHEMA = 'sceno.model.first-run/v1';

export interface FirstRun {
  readonly schema: typeof FIRST_RUN_SCHEMA;
  /** What it is for. The first run sees no customer and no private data, and its answers go to nobody but the scorer. */
  readonly workload: { readonly question: string; readonly purpose: 'evaluation'; readonly data: 'synthetic' | 'public'; readonly tools: readonly string[] } | null;
  readonly artifact: { readonly id: string; readonly revision: string; readonly format: 'gguf' | 'safetensors'; readonly quantization: string; readonly files: readonly ArtifactFile[]; readonly convertedFrom: string | null } | null;
  readonly rights: { readonly spdx: string; readonly textSha256: string; readonly reviewedBy: string; readonly permitsEvaluation: boolean } | null;
  readonly hardware: { readonly fingerprint: string; readonly productFingerprint: string; readonly device: string } | null;
  readonly runtime: { readonly name: string; readonly version: string; readonly buildDigest: string; readonly launchDigest: string } | null;
  readonly memory: { readonly requiredBytes: number; readonly limitBytes: number; readonly contextTokens: number } | null;
  readonly evaluation: { readonly suiteDigest: string; readonly cases: number; readonly mustPass: number; readonly scoredBy: string } | null;
  readonly budget: { readonly requests: number; readonly outputTokens: number; readonly wallMs: number; readonly notBefore: string; readonly expiresAt: string; readonly spendUsd: 0 } | null;
  /** Who can stop it at any moment, and when that was last tried on this machine. */
  readonly killSwitch: { readonly heldBy: string; readonly stopsWithinMs: number; readonly triedAt: string; readonly evidenceSha256: string } | null;
  readonly rollback: { readonly returnTo: 'disabled'; readonly removeFiles: boolean; readonly checkedBy: string } | null;
  readonly people: { readonly requestedBy: string; readonly approver: string } | null;
}
export type Part = Exclude<keyof FirstRun, 'schema'>;

const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$' }, bytes = count(2 ** 50), yes = { type: 'boolean' };
const PARTS: Readonly<Record<Part, unknown>> = {
  workload: closed({ question: { type: 'string', minLength: 10, maxLength: 400 }, purpose: { const: 'evaluation' }, data: { enum: ['synthetic', 'public'] }, tools: { type: 'array', maxItems: 64, uniqueItems: true, items: name } }),
  artifact: closed({
    id: name, revision: { type: 'string', pattern: GIT_SHA.source }, format: { enum: ['gguf', 'safetensors'] }, quantization: name, convertedFrom: { oneOf: [{ type: 'null' }, sha] },
    files: { type: 'array', minItems: 1, maxItems: 512, items: closed({ path: { type: 'string', pattern: ARTIFACT_NAME.source }, role: { enum: ['weights', 'config', 'tokenizer', 'template'] }, bytes, sha256: sha }) },
  }),
  rights: closed({ spdx: name, textSha256: sha, reviewedBy: name, permitsEvaluation: yes }),
  hardware: closed({ fingerprint: sha, productFingerprint: sha, device: { type: 'string', pattern: '^(?:cpu|metal|cuda:[0-9]{1,2})$' } }),
  runtime: closed({ name, version: name, buildDigest: sha, launchDigest: sha }),
  memory: closed({ requiredBytes: bytes, limitBytes: bytes, contextTokens: count(1_048_576) }),
  evaluation: closed({ suiteDigest: sha, cases: count(10_000), mustPass: count(10_000), scoredBy: name }),
  // One short run that costs nothing. Another kind of run needs another plan.
  budget: closed({ requests: count(1000), outputTokens: count(65_536), wallMs: count(600_000), notBefore: date, expiresAt: date, spendUsd: { const: 0 } }),
  killSwitch: closed({ heldBy: name, stopsWithinMs: count(60_000), triedAt: date, evidenceSha256: sha }),
  rollback: closed({ returnTo: { const: 'disabled' }, removeFiles: yes, checkedBy: name }),
  people: closed({ requestedBy: name, approver: name }),
};
const PLAN_JSON_SCHEMA = closed({ schema: { const: FIRST_RUN_SCHEMA }, ...Object.fromEntries(Object.entries(PARTS).map(([part, schema]) => [part, { oneOf: [{ type: 'null' }, schema] }])) });

/** Who has to decide each part, and on what. */
export const DECIDED_BY: Readonly<Record<Part, string>> = Object.freeze({
  workload: 'owner: the question that this run answers, on which data, and which tools the model may ask for',
  artifact: 'owner: the exact model, its revision and the digest of every file', rights: 'rights owner: the licence was read, and it permits an evaluation', hardware: 'machine owner: this machine and this device',
  runtime: 'owner: the build made from the pinned source, and the exact start', memory: 'person who measured it: what it needs and the most it may take', evaluation: 'owner: the cases, how many must pass, and who scores',
  budget: 'owner: how many requests, how long, and until when', killSwitch: 'operator: who holds it, and proof that it was tried on this machine', rollback: 'owner: what serves afterwards and who checks that nothing is left', people: 'owner: who asks and who approves',
});

/** Nothing is decided, so nothing is filled in. */
export const EMPTY_PLAN: FirstRun = Object.freeze({ schema: FIRST_RUN_SCHEMA, workload: null, artifact: null, rights: null, hardware: null, runtime: null, memory: null, evaluation: null, budget: null, killSwitch: null, rollback: null, people: null });

export interface Gate { readonly id: string; readonly needs: string; readonly decidedBy: string; readonly upstream: string }
/** What no plan can change. Each needs a reviewed change or a decision of the owner. */
export const GATES: readonly Gate[] = Object.freeze([
  { id: 'product-pin', needs: `The product pin must move to a commit that has ${PRODUCT_ADMISSION_SCHEMA}; it was read at ${PRODUCT_ADMISSION_READ_AT.slice(0, 8)}, and the pin ${PRODUCT_SHA.slice(0, 8)} has none`, decidedBy: 'product maintainer', upstream: 'model #214, product #1171' },
  { id: 'reviewed-authority', needs: 'REVIEWED_AUTHORITY must name the owner\'s keys, in a change that somebody else reviews', decidedBy: 'owner and an independent reviewer', upstream: 'model #219' },
  { id: 'purpose', needs: 'The product knows one purpose, qualification. Serving needs a new one', decidedBy: 'owner', upstream: 'product #1183' },
  { id: 'host', needs: 'Where the first model runs', decidedBy: 'owner', upstream: 'product #1184' },
  { id: 'signed-grant', needs: 'A signed grant for exactly this plan, approved by its digest in the owner\'s own channel', decidedBy: 'owner', upstream: 'model #42' },
]);

export interface PlanResult {
  readonly status: 'BLOCKED';
  readonly planDigest: string | null;
  /** Parts that nobody has decided. */
  readonly open: readonly { readonly part: Part; readonly decision: string }[];
  /** What is wrong with the parts that were filled in. */
  readonly problems: readonly string[];
  readonly gates: readonly Gate[];
  /** What the owner would approve in the product, if the product can say it. Not approved by being printed. */
  readonly productAdmission: { readonly document: ProductAdmission; readonly digest: string } | null;
}

const LLAMA_BUILD = 'b1-7b923e6';
const RUNTIMES: Readonly<Record<string, { version: string; format: string; device: RegExp }>> = {
  [LLAMA_CPP_RUNTIME]: { version: LLAMA_BUILD, format: 'gguf', device: /./ }, [MLX_RUNTIME.name]: { version: MLX_RUNTIME.version, format: 'safetensors', device: /^metal$/ }, [VLLM_RUNTIME.name]: { version: VLLM_RUNTIME.version, format: 'safetensors', device: /^cuda:/ },
};

/** `host` is this machine when the plan is for it. It is read, not believed. */
export function checkFirstRun(plan: unknown, host: HostCapability, now: number = Date.now()): PlanResult {
  const gates = GATES.filter((g) => g.id !== 'reviewed-authority' || REVIEWED_AUTHORITY === null);
  if (!validate(PLAN_JSON_SCHEMA, plan).valid) return { status: 'BLOCKED', planDigest: null, open: [], problems: [`it is not a closed ${FIRST_RUN_SCHEMA} document`], gates, productAdmission: null };
  const p = structuredClone(plan) as FirstRun, problems: string[] = [], wrong = (what: string): void => { problems.push(what); };
  const { artifact, rights, hardware, runtime, memory, evaluation, budget, killSwitch, rollback, people } = p;
  const open = (Object.keys(PARTS) as Part[]).filter((part) => p[part] === null).map((part) => ({ part, decision: DECIDED_BY[part] }));

  if (rights && !rights.permitsEvaluation) wrong('the licence does not permit an evaluation');
  const known = runtime && Object.hasOwn(RUNTIMES, runtime.name) ? RUNTIMES[runtime.name]! : null, weights = artifact?.files.filter((f) => f.role === 'weights') ?? [];
  if (runtime && !known) wrong('there is no adapter for this runtime');
  if (runtime && known && runtime.version !== known.version) wrong(`the pinned version of ${runtime.name} is ${known.version}`);
  if (artifact) {
    if (new Set(artifact.files.map((f) => f.path.toLowerCase())).size !== artifact.files.length) wrong('two files have the same name');
    if (!weights.length) wrong('no file holds weights');
    if (weights.some((f) => !f.path.endsWith(`.${artifact.format}`))) wrong(`a weights file is not .${artifact.format}`);
    if (known && known.format !== artifact.format) wrong(`${runtime!.name} does not read ${artifact.format}`);
  }
  if (hardware && known && !known.device.test(hardware.device)) wrong(`${runtime!.name} does not run on ${hardware.device}`);
  if (hardware && (hardware.fingerprint !== host.fingerprint || hardware.productFingerprint !== host.productFingerprint)) wrong('this is not the machine in the plan');
  if (memory) {
    if (runtime?.name === LLAMA_CPP_RUNTIME && memory.contextTokens % CONTEXT_STEP !== 0) wrong(`the llama.cpp context must be a multiple of ${CONTEXT_STEP}`);
    if (memory.requiredBytes > memory.limitBytes) wrong('it needs more memory than it may take');
    if (weights.reduce((n, f) => n + f.bytes, 0) > memory.requiredBytes) wrong('the weights alone are larger than the memory it is said to need');
    const free = hardware ? deviceBytes(host, hardware.device) : null;
    if (hardware && free === null) wrong(`the memory of ${hardware.device} cannot be read here`);
    else if (free !== null && memory.requiredBytes > free * (1 - MEMORY_RESERVE)) wrong('the device has too little free memory now');
  }
  if (evaluation && evaluation.mustPass > evaluation.cases) wrong('more cases must pass than there are');
  if (evaluation && budget && budget.requests < evaluation.cases) wrong('fewer requests than cases');
  if (budget && memory && budget.outputTokens >= memory.contextTokens) wrong('the answer would fill the whole context');
  if (budget) {
    const from = Date.parse(budget.notBefore), to = Date.parse(budget.expiresAt);
    if (!(to > from) || to - from > 7 * 86_400_000) wrong('a first run must end within 7 days');
    if (now >= to) wrong('the time of this plan is over');
    // A switch that was tried long ago, or on another setup, may not work now.
    const tried = killSwitch ? Date.parse(killSwitch.triedAt) : null;
    if (tried !== null && !(tried <= now && from - tried <= 7 * 86_400_000)) wrong('the kill switch was not tried in the 7 days before the run');
  }
  if (people) for (const [who, what] of [[people.approver, 'approve'], [rights?.reviewedBy, 'review the licence'], [evaluation?.scoredBy, 'score'], [rollback?.checkedBy, 'check the rollback'], [killSwitch?.heldBy, 'hold the kill switch']] as const) if (who && samePerson(who, people.requestedBy)) wrong(`whoever asks cannot ${what}`);

  let productAdmission: PlanResult['productAdmission'] = null;
  if (artifact && rights && hardware && runtime && memory && budget && people && !problems.length) {
    const device = productDevice(hardware.device), endpoint = productEndpoint('owned:first-run');
    if (weights.length !== 1) wrong('the product can name one weights file only');
    else if (runtime.name === LLAMA_CPP_RUNTIME && artifact.files.length !== 1) wrong('llama.cpp takes one GGUF weights file and nothing else');
    if (device === null) wrong(`the product has no word for ${hardware.device}`);
    if (runtime.name !== LLAMA_CPP_RUNTIME) wrong('the product can name a program, not a folder with Python and its packages');
    if (!open.length && !problems.length) {
      const document: ProductAdmission = {
        schema: PRODUCT_ADMISSION_SCHEMA, repository: PRODUCT_REPOSITORY, model: { id: artifact.id, sha256: filesDigest(weights) }, license: { spdx: rights.spdx, textSha256: rights.textSha256, reviewedBy: rights.reviewedBy },
        runtime: { name: runtime.name, version: runtime.version, sha256: runtime.buildDigest, libraries: {}, endpoint: endpoint! }, machine: { fingerprint: hardware.productFingerprint, device: device!, context: memory.contextTokens },
        purpose: 'qualification', requestedBy: people.requestedBy, approver: people.approver, approvedAt: budget.notBefore, expiresAt: budget.expiresAt,
      };
      productAdmission = { document, digest: digestJson(document) };
    }
  }
  return { status: 'BLOCKED', planDigest: digestJson(p), open, problems, gates, productAdmission };
}
