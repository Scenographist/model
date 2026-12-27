/**
 * Proposed replacement for the shadow test of the product's `light.direct@1`, with the same arguments and answer.
 * Whether a triangle crosses the segment from `from` along unit `dir`, strictly inside `reach`, seen from either side.
 * After Woop, Benthin and Wald (2013): two triangles that share an edge work out the same area for it with opposite
 * signs, so no ray slips between them.
 */
const END_M = 1e-6;
export function blocks({ p: [a, b, c] }, from, dir, reach) {
  const dx = Math.abs(dir[0]), dy = Math.abs(dir[1]), dz = Math.abs(dir[2]);
  const z = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2, x = z === 2 ? 0 : z + 1, y = x === 2 ? 0 : x + 1;
  const leanX = dir[x] / dir[z], leanY = dir[y] / dir[z];
  const az = a[z] - from[z], bz = b[z] - from[z], cz = c[z] - from[z];
  const ax = a[x] - from[x] - leanX * az, ay = a[y] - from[y] - leanY * az;
  const bx = b[x] - from[x] - leanX * bz, by = b[y] - from[y] - leanY * bz;
  const cx = c[x] - from[x] - leanX * cz, cy = c[y] - from[y] - leanY * cz;
  const u = cx * by - cy * bx, v = ax * cy - ay * cx, w = bx * ay - by * ax, area = u + v + w;
  if (((u < 0 || v < 0 || w < 0) && (u > 0 || v > 0 || w > 0)) || area === 0) return false;
  const t = (u * az + v * bz + w * cz) / area / dir[z];
  return t > END_M && t < reach - END_M;
}
