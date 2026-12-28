/**
 * three.js as an outside reference for transforms. It is the library that the product draws with,
 * and nothing in src/ uses it, so it cannot repeat a mistake made there.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.env["SCENO_PRODUCT_MODULES"], file = root ? join(root, "node_modules/three/build/three.module.js") : "";
export const threeSkip: string | false = !process.env["SCENO_PRODUCT_PATH"] ? "SCENO_PRODUCT_PATH is not set" : !root ? "SCENO_PRODUCT_MODULES is not set" : existsSync(file) ? false : "three is not installed in SCENO_PRODUCT_MODULES";
/** The package has no types here; its values are only compared with numbers. */
export const three = async (): Promise<any> => import(pathToFileURL(file).href);

/** A small seeded generator, so that a failure can be repeated. */
export function random(seed: number) {
  const next = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = Math.imul(seed ^ (seed >>> 15), seed | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  return { next, int: (n: number) => Math.floor(next() * n), between: (a: number, b: number) => Number((a + (b - a) * next()).toFixed(3)), pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]! };
}
