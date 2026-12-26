// Read-only questions about one frozen scene. No model decides these answers,
// and nothing here can change a scene. The product runs the same shared cases.
import { canonicalJson, type JsonObject, type Schema, validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import { parseStrictJson } from '../runtime/strict-json.ts';
import type { SceneTool } from './contract.ts';

interface Vec { readonly x: number; readonly y: number; readonly z: number }
interface SceneObject { readonly id: string; readonly name: string; readonly kind: string; readonly position: Vec; readonly size: JsonObject; readonly rotation: JsonObject; readonly locked: boolean }
export interface FrozenScene { readonly bounds: JsonObject; readonly objects: readonly SceneObject[] }

const id = { type: 'string', minLength: 1, maxLength: 100 };
const closed = (properties: Record<string, unknown>, required = Object.keys(properties)): Schema => ({ type: 'object', additionalProperties: false, required, properties });

export const TOOLS: Readonly<Record<SceneTool, { readonly about: string; readonly input: Schema }>> = {
  'scene.summary': { about: 'How many objects of each kind there are, and the bounds in metres.', input: closed({}) },
  'scene.find': { about: 'Objects whose name contains the text or whose kind matches. At most 20.', input: closed({ text: { type: 'string', minLength: 1, maxLength: 100 }, kind: { type: 'string', minLength: 1, maxLength: 64 } }, []) },
  'scene.object': { about: 'One object: position and size in metres, rotation in degrees.', input: closed({ id }) },
  'scene.distance': { about: 'Metres between the centres of two objects.', input: closed({ a: id, b: id }) },
};
export const MAX_MATCHES = 20;

const isVec = (v: unknown): v is Vec => v !== null && typeof v === 'object' && (['x', 'y', 'z'] as const).every((k) => Number.isFinite((v as Vec)[k]));
const isRecord = (v: unknown): v is JsonObject => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Reads what the tools need. Other fields may be there; they are never returned. */
export function readScene(text: string): FrozenScene {
  const bad = (why: string): Refusal => new Refusal('SCENE_UNREADABLE', why);
  let value: unknown;
  try { value = parseStrictJson(text); } catch { throw bad('the scene is not strict JSON'); }
  if (!isRecord(value) || !isRecord(value['bounds']) || !Array.isArray(value['objects'])) throw bad('a scene needs bounds and objects');
  const objects = value['objects'] as unknown[];
  for (const o of objects) {
    if (!isRecord(o) || ['id', 'name', 'kind'].some((k) => typeof o[k] !== 'string') || !isVec(o['position']) || !isVec(o['rotation']) || !isRecord(o['size'])) throw bad('an object has no usable identity or placement');
  }
  const scene = value as unknown as FrozenScene;
  if (new Set(scene.objects.map((o) => o.id)).size !== scene.objects.length) throw bad('two objects share an id');
  return scene;
}

const metres = (n: number): number => Math.round(n * 1e6) / 1e6;

/** The answer as canonical JSON, so that equal answers have equal digests. */
export function callTool(scene: FrozenScene, tool: SceneTool, input: unknown): string {
  if (!validate(TOOLS[tool].input, input).valid) throw new Refusal('INVALID_TOOL_ARGUMENTS', `${tool} was called with other arguments`);
  const args = input as Readonly<Record<string, string | undefined>>;
  const by = (wanted: string | undefined): SceneObject | undefined => scene.objects.find((o) => o.id === wanted);
  if (tool === 'scene.summary') {
    const kinds = new Map<string, number>();
    for (const o of scene.objects) kinds.set(o.kind, (kinds.get(o.kind) ?? 0) + 1);
    return canonicalJson({ bounds: scene.bounds, kinds: Object.fromEntries(kinds), objects: scene.objects.length });
  }
  if (tool === 'scene.find') {
    const text = args['text']?.toLowerCase(), kind = args['kind'];
    const found = scene.objects.filter((o) => (text === undefined || o.name.toLowerCase().includes(text)) && (kind === undefined || o.kind === kind));
    return canonicalJson({ matches: found.slice(0, MAX_MATCHES).map((o) => ({ id: o.id, name: o.name, kind: o.kind })), total: found.length });
  }
  if (tool === 'scene.object') {
    const o = by(args['id']);
    return canonicalJson(o ? { found: true, object: { id: o.id, name: o.name, kind: o.kind, position: o.position, size: o.size, rotation: o.rotation, locked: o.locked === true } } : { found: false });
  }
  const a = by(args['a']), b = by(args['b']);
  if (!a || !b) return canonicalJson({ found: false });
  return canonicalJson({ found: true, metres: metres(Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z)) });
}
