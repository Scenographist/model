/**
 * What the product's Studio viewport does with light and colour, read from its
 * source at the pin (`client/src/components/studio/viewport.tsx` and
 * `client/src/components/lens/renderers.ts`). A test compares these values with
 * that source, so a product change shows up here as a failure.
 */
export const VIEWPORT = Object.freeze({
  name: "three-webgl", version: "0.187.0",
  /** The viewport sets none of these three, so three.js defaults apply. */
  toneMapping: "none", exposure: 1, output: "srgb", environment: "none",
  /** Sky and ground light. An upward face gets all of the sky. */
  sky: { intensity: 2, ground: "#292d30" },
  /** Off while a sun is chosen. */
  key: { intensity: 2, from: [10, 20, 10] as const },
  /** On only when somebody chooses a sun. The only light that casts shadows. */
  sun: { intensity: 3, color: "#fff4e0", shadowMap: 2048 },
  /** Every stage light gets the same strength, whatever it is. */
  fixture: { candela: 40, decay: 1.5, penumbra: 0.3 },
  background: "#111615",
  camera: { near: 0.01, far: 200_000, verticalFovDeg: 45 },
});

const [kx, ky, kz] = VIEWPORT.key.from;
/** Diffuse light that leaves an upward face per unit of colour: (sky + key · cos) / π. */
export const upwardGain = (VIEWPORT.sky.intensity + VIEWPORT.key.intensity * (ky / Math.hypot(kx, ky, kz))) / Math.PI;
/** IEC 61966-2-1, both ways. */
export const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const toDisplay = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
export const linearOf = (hex: string): [number, number, number] => [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
/** The most that any diffuse face can leave, per unit of colour: one turned to the best mix of sky and key, or one under a sun straight above. */
export const brightestGain = (sun: boolean): number => {
  const g = Math.max(...linearOf(VIEWPORT.sky.ground)), half = VIEWPORT.sky.intensity / 2, l = Math.hypot(kx, ky, kz), k = VIEWPORT.key.intensity / l;
  return (sun ? VIEWPORT.sky.intensity + VIEWPORT.sun.intensity : half * (1 + g) + Math.hypot(k * kx, half * (1 - g) + k * ky, k * kz)) / Math.PI;
};

/** One shadow texel on a plane that faces the sun. The shadow camera reaches as far as the longer side of the scene, both ways. */
export const shadowTexelM = (bounds: { width: number; depth: number }): number => (2 * Math.max(bounds.width, bounds.depth)) / VIEWPORT.sun.shadowMap;
/** Smallest depth difference a 24-bit buffer keeps apart at distance z, with a far plane that is much further than the near one. */
export const depthStepM = (z: number, near = VIEWPORT.camera.near): number => (z * z) / (near * 2 ** 24);
