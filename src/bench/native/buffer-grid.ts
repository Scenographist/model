/** Boxes by the cells of 4 m that they touch, for a caller who keeps an index in TypeScript too. */
export function grid(boxes: Float64Array): (asked: Float64Array) => number[][] {
  const CELL = 4, cells = new Map<number, number[]>(), at = (x: number) => Math.floor(x / CELL) + 1, key = (x: number, y: number, z: number) => (x * 1024 + y) * 1024 + z;
  const each = (b: Float64Array, i: number, f: (k: number) => void) => { for (let x = at(b[i]!); x <= at(b[i + 3]!); x++) for (let y = at(b[i + 1]!); y <= at(b[i + 4]!); y++) for (let z = at(b[i + 2]!); z <= at(b[i + 5]!); z++) f(key(x, y, z)); };
  for (let i = 0; i < boxes.length; i += 6) each(boxes, i, (k) => { const c = cells.get(k); if (c) c.push(i); else cells.set(k, [i]); });
  return (asked) => Array.from({ length: asked.length / 6 }, (_, q) => {
    const hits = new Set<number>(), o = 6 * q;
    each(asked, o, (k) => { for (const i of cells.get(k) ?? []) if (boxes[i]! <= asked[o + 3]! && boxes[i + 3]! >= asked[o]! && boxes[i + 1]! <= asked[o + 4]! && boxes[i + 4]! >= asked[o + 1]! && boxes[i + 2]! <= asked[o + 5]! && boxes[i + 5]! >= asked[o + 2]!) hits.add(i / 6); });
    return [...hits].sort((a, b) => a - b);
  });
}
