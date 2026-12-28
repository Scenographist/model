// How the product spreads a sound between left and right (#259), at any commit, against the panner of a real browser.
//   SCENO_PLAYWRIGHT=<playwright> node bin/run.mjs gpu/simulation/product-pan.mjs <clone of the product> <commit> [commit ...]
// The browser renders 1 s of a constant signal offline at 48 kHz, with equal power and no loss over distance, and the frame in
// the middle is read. Nothing is played. Without SCENO_PLAYWRIGHT the browser is left out and the record says so.
import { pathToFileURL } from 'node:url';
import { GitObjectReader, productModules, SCENE_PACKAGES } from '../../src/product/index.ts';

const [clone, ...commits] = process.argv.slice(2), RATE = 48_000, FRAME = 24_000;
if (!clone || !commits.length) throw new Error('give a clone of the product and a commit');
/** Degrees to the right of straight ahead. */
const ANGLES = [-135, -90, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75, 90, 120, 135, 180];
const at = (deg) => { const a = deg * Math.PI / 180; return { x: 2 * Math.sin(a), y: 0, z: -2 * Math.cos(a) }; };
const db = (a, b) => (Math.min(a, b) < 1e-6 ? null : 20 * Math.log10(a / b)), round = (v, n = 6) => (v === null ? null : Math.round(v * 10 ** n) / 10 ** n + 0);

const laws = [];
for (const commit of commits) {
  const sound = await productModules(new GitObjectReader(clone, commit), SCENE_PACKAGES).load('shared/sound/listener.ts');
  const ears = sound.listenerFromCamera({ position: [0, 0, 0], target: [0, 0, -1] }), flat = { refDistanceM: 1, maxDistanceM: 50, rolloff: 0 };
  laws.push({ commit, gains: ANGLES.map((d) => { const { left, right } = sound.spatialise(ears, at(d), flat); return [left, right]; }) });
}
let browser = null;
if (process.env.SCENO_PLAYWRIGHT) {
  const { chromium } = (await import(pathToFileURL(`${process.env.SCENO_PLAYWRIGHT}/index.js`).href)).default, b = await chromium.launch();
  try {
    const page = await b.newPage();
    browser = { name: 'Chromium', version: b.version(), rate: RATE, frame: FRAME, gains: await page.evaluate(async ({ places, RATE, FRAME }) => Promise.all(places.map(async (p) => {
      const c = new OfflineAudioContext(2, RATE, RATE), buffer = c.createBuffer(1, RATE, RATE), s = c.createBufferSource(), n = c.createPanner();
      buffer.getChannelData(0).fill(1); s.buffer = buffer;
      n.panningModel = 'equalpower'; n.rolloffFactor = 0; n.positionX.value = p.x; n.positionY.value = p.y; n.positionZ.value = p.z;
      s.connect(n).connect(c.destination); s.start();
      const out = await c.startRendering();
      return [out.getChannelData(0)[FRAME], out.getChannelData(1)[FRAME]];
    })), { places: ANGLES.map(at), RATE, FRAME }) };
  } finally { await b.close(); }
}
// Two rules, from their definitions and not from the product: even in the sine of the angle, or even in the angle itself.
const by = (rule) => ANGLES.map((d) => { const a = d * Math.PI / 180, x = Math.sin(a), f = Math.abs(Math.cos(a)), t = ((rule === 'sine' ? x : Math.atan2(x, f) * 2 / Math.PI) + 1) * Math.PI / 4; return [Math.cos(t), Math.sin(t)]; });
const far = (a, b) => Math.max(...a.flatMap((g, i) => g.map((v, k) => Math.abs(v - b[i][k])))), rules = { sine: by('sine'), angle: by('angle') };
const nearest = (g) => { const [rule, off] = Object.entries(rules).map(([r, v]) => [r, far(g, v)]).sort((a, b) => a[1] - b[1])[0]; return { rule: off < 1e-6 ? rule : 'neither', largestDifference: Number(off.toExponential(2)) }; };
const rows = ANGLES.map((deg, i) => ({ degrees: deg, ...Object.fromEntries([...laws.map((l) => [l.commit.slice(0, 8), l.gains[i]]), ...(browser ? [['browser', browser.gains[i]]] : [])].map(([k, [l, r]]) => [k, { left: round(l), right: round(r), rightOverLeftDb: round(db(r, l), 3) }])) }));
console.log(JSON.stringify({
  schema: 'scenographist.sound-pan-record.v1', evidence: 'synthetic', note: 'Gains of one source 2 m away, without loss over distance. No device played anything.',
  laws: Object.fromEntries([...laws.map((l) => [l.commit, nearest(l.gains)]), ...(browser ? [['browser', { ...nearest(browser.gains), name: browser.name, version: browser.version, rate: RATE, frame: FRAME }]] : [])]), rows,
}, null, 1));
