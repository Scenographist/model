/**
 * What a viewport did before a frame was captured. Pixels cannot show that a
 * context was lost and rebuilt, or which texture version was bound, so the
 * viewport workload has to bring this log.
 */
import { closed, isRecord, isUint, problem, type Problem } from '../../evaluation/contracts/check.ts';
import type { RenderManifest } from './manifest.ts';

export type ViewportEvent =
  /** A renderer was built. Its generation rises by one each time. */
  | { type: 'context-created'; generation: number }
  | { type: 'context-lost'; generation: number }
  | { type: 'context-restored'; generation: number }
  | { type: 'scene-applied'; generation: number; revision: number; sceneDigest: string }
  | { type: 'asset-uploaded'; generation: number; assetId: string; digest: string }
  | { type: 'frame-captured'; generation: number; captureId: string };

const FIELDS: Record<ViewportEvent['type'], string[]> = {
  'context-created': [], 'context-lost': [], 'context-restored': [], 'scene-applied': ['revision', 'sceneDigest'], 'asset-uploaded': ['assetId', 'digest'], 'frame-captured': ['captureId'],
};
/** An event this check does not know could mean anything, a failed upload included, so it blocks. */
const readable = (x: unknown): boolean => isRecord(x) && typeof x.type === 'string' && Object.hasOwn(FIELDS, x.type) && !closed(x, ['type', 'generation', ...FIELDS[x.type as ViewportEvent['type']]], '').length && isUint(x.generation) && x.generation >= 1;

export function sessionProblems(events: readonly ViewportEvent[], m: RenderManifest): Problem[] {
  const e: Problem[] = [], at = m.id;
  if (!Array.isArray(events)) return [problem('session-unreadable', `${at}.session`)];
  events.forEach((x, i) => { if (!readable(x)) e.push(problem('unknown-event', `${at}.session[${i}]`)); });
  if (e.length) return e;
  let live = 0, current: number | null = null, captured = 0;
  let scene: { revision: number; sceneDigest: string } | null = null;
  const uploads = new Map<string, string>();
  events.forEach((x, i) => {
    const where = `${at}.session[${i}]`;
    if (x.type === 'context-created') {
      if (x.generation !== live + 1) e.push(problem('generation-order', where, `expected ${live + 1}`));
      live = x.generation; current = x.generation; scene = null; uploads.clear();
      return;
    }
    if (x.generation > live) { e.push(problem('generation-order', where, `renderer ${x.generation} was never built`)); return; }
    if (x.type === 'context-lost') {
      if (x.generation === live) { current = null; scene = null; uploads.clear(); }
      return;
    }
    // Restoring a context brings back an empty one. Only a new renderer generation makes it usable.
    if (x.type === 'context-restored') return;
    const usable = x.generation === current;
    if (x.type === 'frame-captured') {
      if (x.captureId !== m.id) return;
      captured++;
      if (captured > 1) return;
      if (!usable) { e.push(problem(current === null ? 'captured-after-context-loss' : 'captured-from-old-context', where)); return; }
      if (!scene) e.push(problem('scene-not-applied', where));
      else if (scene.revision !== m.scene.revision || scene.sceneDigest !== m.scene.digest) e.push(problem('stale-scene', where, `revision ${scene.revision} was on screen`));
      for (const a of m.assets) {
        const d = uploads.get(a.id);
        if (d === undefined) e.push(problem('asset-not-uploaded', where, a.id));
        else if (d !== a.digest) e.push(problem('stale-texture', where, a.id));
      }
      return;
    }
    if (!usable) { e.push(problem('event-in-dead-context', where, x.type)); return; }
    if (x.type === 'scene-applied') scene = { revision: x.revision, sceneDigest: x.sceneDigest };
    else uploads.set(x.assetId, x.digest);
  });
  if (captured !== 1) e.push(problem(captured ? 'captured-twice' : 'capture-missing', at));
  return e;
}
