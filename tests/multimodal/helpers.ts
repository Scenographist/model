import { sha256 } from '../../src/research/canonical.ts';
import { RightsGraph } from '../../src/production/rights/graph.ts';
import type { Asset } from '../../src/production/rights/types.ts';
import type { Frame } from '../../src/multimodal/frame.ts';
import { observe, type Observation, type ObserveRequest, type Reader, type View } from '../../src/multimodal/observe.ts';
import { project, type Camera, type FloorLandmark } from '../../src/multimodal/perspective.ts';
import { ocr, render, type Mark } from '../../src/multimodal/synthetic.ts';
import { asset, grant, policy, use } from '../production/rights/helpers.ts';

export { sha256 };
const { action: _action, ...withoutAction } = use();
export interface Picture { marks: readonly Mark[]; view?: View; width?: number; height?: number; orientation?: number; frame?: Partial<Frame>; page?: number | null; crops?: ObserveRequest['reference']['crops'] }

export class Desk {
  readonly clock = { now: 100 };
  readonly graph = new RightsGraph({ policy, now: () => this.clock.now });
  loads = 0;
  /** Records a synthetic picture with its rights and returns the request that reads it. */
  add(id: string, p: Picture, over: Partial<Asset> = {}, granted = true): ObserveRequest {
    const size = { width: p.width ?? 1000, height: p.height ?? 800, orientation: p.orientation ?? 1 }, bytes = render({ ...size, marks: p.marks }), digest = sha256(bytes);
    this.graph.addAsset(asset(id, { digest, ...over }));
    if (granted) this.graph.addGrant(grant(id, { actions: ['parse'] }));
    return { principal: 'member', project: 'synthetic', use: withoutAction, load: () => { this.loads++; return bytes; },
      reference: { asset: id, digest, page: p.page ?? null, view: p.view ?? 'plan', frame: { ...size, origin: 'top-left', ...p.frame }, crops: p.crops ?? [] } };
  }
}
export const read = (p: Picture, reader: Reader = ocr): readonly Observation[] => { const desk = new Desk(); return observe(desk.graph, reader, desk.add('drawing', p)); };

export const line = (label: string, x1: number, y1: number, x2: number, y2: number, occluded = false): Mark => ({ kind: 'segment', label, points: [{ x: x1, y: y1 }, { x: x2, y: y2 }], occluded });
export const dot = (label: string, x: number, y: number, occluded = false): Mark => ({ kind: 'landmark', label, points: [{ x, y }], occluded });
/** 100 pixels to the metre. The riser is 3 m wide and 2 m deep. */
export const PLAN: readonly Mark[] = [line('width 8 m', 100, 700, 900, 700), line('width 4 m', 100, 650, 500, 650), line('depth 5 m', 50, 100, 50, 600), line('depth 2.5 m', 80, 100, 80, 350), line('riser', 200, 300, 500, 300), line('riser side', 200, 300, 200, 500)];

export const CAMERA: Camera = { id: 'balcony', fx: 900, fy: 900, cx: 500, cy: 400, position: { x: 0, y: 4, z: 8 }, yawDeg: 0, pitchDeg: 25 };
export const FLOOR = [['a', -3, 0], ['b', 3, 0], ['c', 3, 3], ['d', -3, 3], ['e', 0, 0.5], ['f', 1.5, 2.5]] as const;
export const LANDMARKS: readonly FloorLandmark[] = FLOOR.map(([name, x, z], i) => ({ name, x, z, role: i < 4 ? 'fit' : 'check' }));
export const seen = (c: Camera, points: readonly (readonly [string, number, number, number?])[]): Mark[] => points.map(([name, x, z, y]) => { const p = project(c, { x, y: y ?? 0, z }); if (!p) throw new Error('behind the camera'); return dot(name, p.x, p.y); });
/** A chair and a table 2.5 m apart on the floor. */
export const PHOTO: readonly Mark[] = seen(CAMERA, [...FLOOR, ['chair', -1, 1], ['table', 1, 2.5]]);
