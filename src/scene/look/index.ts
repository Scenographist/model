/** What a scene asks of a renderer, checked before anything is drawn (#26). */
export { checkLook, lensAngles, textureBytes, type LookInput, type LookLimits, type LookResult, type LookState } from "./check.ts";
export { imageHeader, readLook, type ColourSpace, type LookFacts, type MaterialFact, type TextureFact } from "./files.ts";
export { brightestGain, depthStepM, linearOf, shadowTexelM, toDisplay, toLinear, upwardGain, VIEWPORT } from "./viewport.ts";
