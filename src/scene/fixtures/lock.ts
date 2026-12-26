import { frozen } from '../../evaluation/contracts/check.ts';

/**
 * Digests of every frozen input and manifest, computed once and committed. They are
 * compared, never regenerated: no code in this repository writes this file.
 * To change a case, add a new version with acceptSuccessor() in registry.ts.
 */
export const LOCK: Readonly<Record<string, { input: string; manifest: string }>> = frozen({
  'exhibition-plan-three-room': { input: '775e96226b1a0123773ccc7a9bfe55eed1f3b00f6aabab9e3bea98e7c70d78ce', manifest: '6cf978f0a6f77310e3dfcb8f938ac25547b9a9abf81d250686ce60e013979070' },
  'exhibition-plan-conflict': { input: '6751a651d3ea81cc64614d25a30db0a02f291d73cbd47c1ccc1ba82b8826e554', manifest: 'e0bcbeab52dcdc9219ac970ff1240720ec620de30e1f7f71e8779a50d91cb762' },
  'exhibition-plan-no-scale': { input: '3f2fb898ed57a00c9235c05d3739277256b39a5abf211c2849ac18e87c772481', manifest: 'b1e43c9a4e5774c5563321f61d738ae336431991c9f18559a3a54937235a3b0f' },
  'exhibition-scene-main-route': { input: '2923d932753bf1fd4ca5923ab35b4441abdf3a1922366c6ae916cd3b6783e031', manifest: 'b8f270eab2bafd5f96f861d9c46c59919887b0691ee2cc185e2356239d09a677' },
  'exhibition-scene-side-door': { input: '2923d932753bf1fd4ca5923ab35b4441abdf3a1922366c6ae916cd3b6783e031', manifest: '53b3c7ae795e106c7964050d007d38f6a421e7fb0b92be877124ad5cb30cdd77' },
  'architecture-door-in-wall': { input: 'dcd700b2edc8f6684bbf02b1239874398289d13beecd9a0718fcef1afd7387e5', manifest: '7896ae4e4b512fe1458e9cd32291c0c8f49187e842a7a3dd527c83057ecbb174' },
  'architecture-door-past-wall-end': { input: 'fddc87ea0c1ba1f93d9f747405efcb9c7691111fe2a30e9e8deb096bed1f7536', manifest: '15965bee8c70483eb5bf9f4e55f82347f8d45d286fb6b343ebf472aea8f4796d' },
  'games-passage-open': { input: '79b92a5b5955a87fede4cb12495992c4ec148a8a0121097718d215356e410f7e', manifest: '68863fae890c7b9c7a24bf57bf2b704a89cf68795c45d85c5fe34105b8f94100' },
  'games-passage-blocked': { input: 'b7942f4562f5b12e3ea7aa06bd2a405d23a4fe48fb208127f9c73163dea29ea4', manifest: '7c13055f77dcb5e7a5457d363292055314e027c768c017ab032dcdd3edeb7a60' },
  'film-flat-in-frame': { input: 'a9c36a03c1c0a01d51c47b15db734a8b9e9812992580fe6ce53ce7472ac8f2d5', manifest: '8d7fa307cee8f4f71d462f1c281b50f62a4331db997b77464fcce2dbc90567e8' },
  'film-flat-too-wide': { input: '43ba20af496f3ff6c638b07bfa29d5f41d4ea4dc447d267b0ae643f9c08d5c1d', manifest: '3295fe2772ad2556120e1b5e5adb9c093a01034dd5887f97f1424a902ffbdb9e' },
  'stage-stair-fits': { input: '7ee8eef875984ebaf2d588ee88f93bc58b891519a6dd45490f999680b7e2deb9', manifest: 'eb7c7cde12a309af291ef379c9140b03bb191a2270bf8e5c198c153d73a7a36d' },
  'stage-stair-too-short': { input: 'c2840fe0be88c9c0c9616c3849c97533cf7c0a0cbc252e501221bf3d67072640', manifest: '2c3e81b525c52016a9c9eefc6f2199800acccdf884e479bb1b3014e5ace55f32' },
});
