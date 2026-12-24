// Pixel frames (#34). Every observation is brought back to one frame before it is
// compared with anything: the upright source image, origin top left, x right, y down.
import { requireThat } from '../research/ports.ts';

export interface Point { readonly x: number; readonly y: number }
export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface Frame {
  /** Size of the stored image, before its orientation is applied. */
  readonly width: number;
  readonly height: number;
  readonly origin: 'top-left' | 'bottom-left';
  /** EXIF orientation, 1 to 8. Orientations 2, 4, 5 and 7 are mirrored. */
  readonly orientation: number;
}
/** Each crop is a box in the one before it. The first is a box in the stored image. */
export type CropChain = readonly Box[];

const size = (n: number): boolean => Number.isSafeInteger(n) && n >= 1 && n <= 65_536;
const TOLERANCE = 1e-6;

export function checkFrame(frame: Frame, crops: CropChain): void {
  requireThat(size(frame.width) && size(frame.height) && (frame.origin === 'top-left' || frame.origin === 'bottom-left'), 'frame-malformed');
  requireThat(Number.isInteger(frame.orientation) && frame.orientation >= 1 && frame.orientation <= 8, 'orientation-unknown');
  requireThat(crops.length <= 16, 'crop-malformed');
  let outer = { width: frame.width, height: frame.height };
  for (const c of crops) {
    requireThat([c.x, c.y, c.width, c.height].every(Number.isFinite) && c.x >= 0 && c.y >= 0 && c.width > 0 && c.height > 0, 'crop-malformed');
    requireThat(c.x + c.width <= outer.width + TOLERANCE && c.y + c.height <= outer.height + TOLERANCE, 'crop-outside-source');
    outer = c;
  }
}

export const uprightSize = (f: Frame): { width: number; height: number } => (f.orientation >= 5 ? { width: f.height, height: f.width } : { width: f.width, height: f.height });

/** From the innermost crop to the upright source image. */
export function toSource(p: Point, frame: Frame, crops: CropChain): Point {
  checkFrame(frame, crops);
  const inner = crops.at(-1) ?? frame;
  requireThat(Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0 && p.x <= inner.width && p.y <= inner.height, 'point-outside-crop');
  let { x, y } = p;
  // Crops only shift. With the origin at the bottom, boxes and points are both measured from below.
  for (const c of crops) { x += c.x; y += c.y; }
  if (frame.origin === 'bottom-left') y = frame.height - y;
  const W = frame.width, H = frame.height;
  switch (frame.orientation) {
    case 2: return { x: W - x, y };
    case 3: return { x: W - x, y: H - y };
    case 4: return { x, y: H - y };
    case 5: return { x: y, y: x };
    case 6: return { x: H - y, y: x };
    case 7: return { x: H - y, y: W - x };
    case 8: return { x: y, y: W - x };
    default: return { x, y };
  }
}
