// Stand-ins for OCR and vision (#34). A synthetic image is a JSON list of the marks
// that a drawing would show, so nothing here says how well a real reader works.
import { canonicalJson } from '../research/canonical.ts';
import { requireThat } from '../research/ports.ts';
import type { Point } from './frame.ts';
import type { Reader, RawObservation } from './observe.ts';

export interface Mark { readonly kind: RawObservation['kind']; readonly label: string; readonly points: readonly Point[]; readonly occluded?: boolean }
export interface SyntheticImage { readonly synthetic: true; readonly width: number; readonly height: number; readonly orientation: number; readonly marks: readonly Mark[] }

export const render = (image: Omit<SyntheticImage, 'synthetic'>): Uint8Array => new TextEncoder().encode(canonicalJson({ ...image, synthetic: true }));

function open(bytes: Uint8Array): SyntheticImage {
  let image: SyntheticImage | null = null;
  try { image = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as SyntheticImage; } catch { /* refused below */ }
  requireThat(image?.synthetic === true && Array.isArray(image.marks), 'not-a-synthetic-image');
  return image;
}
function reader(id: string, sees: (m: Mark) => readonly Mark[], sigmaPx: number): Reader {
  return {
    id, version: '1', synthetic: true, hosted: false, calibration: null,
    read(bytes, crops) {
      const image = open(bytes), dx = crops.reduce((s, c) => s + c.x, 0), dy = crops.reduce((s, c) => s + c.y, 0), inner = crops.at(-1) ?? image;
      const within = (p: Point): boolean => p.x >= dx && p.y >= dy && p.x <= dx + inner.width && p.y <= dy + inner.height;
      const observations = image.marks.filter((m) => m.points.every(within)).flatMap(sees)
        .map((m): RawObservation => ({ kind: m.kind, label: m.label, points: m.points.map((p) => ({ x: p.x - dx, y: p.y - dy })), sigmaPx, confidence: 0.9, occluded: m.occluded ?? false }));
      return { width: image.width, height: image.height, orientation: image.orientation, observations };
    },
  };
}
/** The words alone, as they would be in a written brief. */
export const textOnly = reader('synthetic-text', (m) => [{ ...m, kind: 'text', points: [] }], 1);
/** Words and the lines they label. It does not recognize points in a photo. */
export const ocr = reader('synthetic-ocr', (m) => (m.kind === 'landmark' ? [] : [m]), 0.5);
/** Everything, less sharply. */
export const vision = reader('synthetic-vision', (m) => [m], 1);
