/** Writes the good and the damaged fixture of each format to a folder, for the applications to open. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { wallIfc } from '../../cad/support.ts';
import { deckStep, dxf, glb, mvr, usd } from '../support.ts';

/** A 2 × 2 picture, so that a texture has something to load. */
export function png(): Uint8Array {
  const chunk = (type: string, body: Uint8Array) => { const b = Buffer.concat([Buffer.from(type), body]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(body.length); c.writeUInt32BE(crc32(b) >>> 0); return Buffer.concat([n, b, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(2, 0); head.writeUInt32BE(2, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.from([0, 180, 120, 60, 170, 110, 50, 0, 160, 100, 40, 150, 90, 30]))), chunk('IEND', new Uint8Array())]);
}
export function files(): Record<string, string | Uint8Array> {
  return {
    'good/scene.glb': glb(), 'good/oak.png': png(), 'bad/scene.glb': glb({ texture: false }), 'bad/oak.png': png(),
    ...Object.fromEntries(Object.entries(usd()).map(([k, v]) => [`good/${k}`, v])), 'good/paint.png': png(), ...Object.fromEntries(Object.entries(usd({ samples: false })).map(([k, v]) => [`bad/${k}`, v])), 'bad/paint.png': png(),
    ...Object.fromEntries(Object.entries(usd({ fps: 25 })).map(([k, v]) => [`rate/${k}`, v])), 'rate/paint.png': png(),
    'good/layout.dxf': dxf(), 'bad/layout.dxf': dxf({ units: 4 }), 'good/millimetres.dxf': dxf({ inMm: true }), 'good/deck.step': deckStep(), 'bad/deck.step': deckStep(2000, null),
    'good/flat.mvr': mvr({ flat: true }), 'good/nested.mvr': mvr(), 'bad/flat.mvr': mvr({ flat: true, gdtf: false }), 'bad/yoke.mvr': mvr({ flat: true, geometry: 'Yoke' }), 'good/wall.ifc': wallIfc(), 'bad/wall.ifc': wallIfc({ void: false }),
  };
}
export function writeFiles(dir: string): void {
  for (const [name, body] of Object.entries(files())) { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), body); }
}
if (import.meta.main ?? process.argv[1]?.endsWith('write-files.ts')) writeFiles(process.argv[2]!);
