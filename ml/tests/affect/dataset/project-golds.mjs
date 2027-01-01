// Original fixture scenes. The pinned Product is the only scene reader and projector.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { box, sceneOf } from '../../../../tests/scene/support.ts';
import { project, records, sha, take } from '../../../../tests/scene/graph/support.ts';
import { canonical } from '../../../../src/product/index.ts';

const themes = [
  ['mica-cabinet', 'Mica Cabinet', 'museum-exhibition', 'cedar-institute', 'en-GB', 'desktop', 'exhibit', 'reflection'],
  ['ore-gallery', 'Ore Gallery', 'museum-exhibition', 'ore-institute', 'en-GB', 'physical', 'specimen', 'dwell'],
  ['daybreak-court', 'Daybreak Court', 'architecture', 'lattice-campus', 'en-GB', 'desktop', 'screen', 'orientation'],
  ['rain-loggia', 'Rain Loggia', 'architecture', 'rain-campus', 'fr-FR', 'physical', 'pier', 'reflection'],
  ['linen-atrium', 'Linen Atrium', 'hospitality', 'paper-house', 'en-GB', 'physical', 'seat', 'welcome'],
  ['copper-hostel', 'Copper Hostel', 'hospitality', 'copper-house', 'pt-PT', 'desktop', 'counter', 'welcome'],
  ['suspended-wing', 'Suspended Wing', 'stage', 'quill-stage', 'en-GB', 'render', 'wing', 'anticipation'],
  ['horizon-curtain', 'Horizon Curtain', 'stage', 'fir-stage', 'en-GB', 'render', 'scrim', 'release'],
  ['glass-current', 'Glass Current', 'immersive-installation', 'tidal-lab', 'en-GB', 'physical', 'light-fin', 'dwell'],
  ['echo-drift', 'Echo Drift', 'immersive-installation', 'meridian-lab', 'pt-PT', 'desktop', 'reflector', 'reflection'],
  ['cairn-network', 'Cairn Network', 'virtual-world', 'cairn-observatory', 'en-GB', 'VR', 'landmark', 'orientation'],
  ['lantern-terraces', 'Lantern Terraces', 'virtual-world', 'lantern-observatory', 'en-GB', 'desktop', 'beacon', 'release'],
];
const X = 'synthetic-experience-atlas';
const S = 48_000;
const rectangle = (x0, z0, x1, z1) => [{x: x0, z: z0}, {x: x1, z: z0}, {x: x1, z: z1}, {x: x0, z: z1}];
const evidence = sha({ programme: 'synthetic-experience-atlas', rights: 'original-fixture', purpose: 'evaluation' });
const instrument = { id: 'authored-atlas-reference', version: 'v1', sha256: sha({ instrument: 'no-human-measurement', version: 1 }) };
const population = [];
const sources = {};
let productCommit;

for (const [familyIndex, theme] of themes.entries()) {
  const [family, title, domain, venue, locale, mode, role, intention] = theme;
  for (const variant of [0, 1]) {
    const revision = variant + 1;
    const takeId = family + '-' + revision;
    const width = 20 + 3 * familyIndex;
    const depth = 14 + (familyIndex % 4) * 2;
    const height = 6 + familyIndex % 3;
    const z = variant === 0 ? -1 : 2;
    const reach = 4 + Math.floor(familyIndex / 2);
    const paint = variant === 0 ? '#94654a' : '#466f9b';
    const zEdge = depth / 2 - 1;
    const xEdge = width / 2 - 1;
    const route = [{ x: -reach, z: 0 }, { x: -2, z }, { x: 2, z }, { x: reach, z: 0 }];
    const objects = [
      box('frame-left', -reach, -zEdge + 2, [1 + familyIndex % 3, 1, 2], { name: role + ' array', material: 'paint' }),
      box('feature', 2, -zEdge + 2, [2, 1, 1.5 + variant / 4], { name: role + ' focus', material: 'paint' }),
      box('screen', reach - 1, 3, [0.5, 2 + familyIndex % 3, 2.5], { name: 'Threshold marker' }),
      box('beam', 0, 0, [4, 0.1, 0.1], { kind: 'lighting_position', position: { x: 0, y: 4, z: 0 }, params: { type: 'bar', label: 'Atlas', length: 4, height: 4 } }),
    ];
    const layout = {
      version: 1, units: 'm', profile: 'exhibition-event',
      venue: rectangle(-width / 2, -depth / 2, width / 2, depth / 2),
      grid: { origin: { x: 0, z: 0 }, spacing: 1 },
      zones: [
        { id: 'approach', name: title + ' approach', kind: 'experience', outline: rectangle(-xEdge, -zEdge, 0, zEdge), objectIds: ['frame-left'], notes: '' },
        { id: 'focus', name: title + ' focus', kind: 'dwell', outline: rectangle(0, -zEdge, xEdge, zEdge), objectIds: ['feature', 'screen'], notes: '' },
      ],
      routes: [{
        id: 'main', name: 'Approach and reveal', points: route, targetWidthM: 1.5, assumedSpeedMps: 1,
        waypointIds: ['a', 'b', 'c', 'd'], segmentIds: ['ab', 'bc', 'cd'],
        zoneIds: ['approach', 'approach', 'focus', 'focus'], stopIds: ['entry', 'approach-stop', 'focus-stop', 'exit'],
      }],
      pointsOfInterest: [], equipment: [], sequence: [],
    };
    const score = {
      version: 2, ticksPerSecond: S, frameRate: {num: 25, den: 1}, durationTicks: 14 * S, loop: null,
      tracks: [
        {id: 'wash', target: {kind: 'light', id: 'beam'}, param: 'intensity', base: 0},
        {id: 'tone', target: {kind: 'media', id: 'procedural-tone-' + family}, param: 'gain', base: 0},
      ],
      cues: [
        {id: 'light-change', order: 0, stopId: 'entry', trigger: {type: 'time', at: (2 + variant) * S},
          changes: [{trackId: 'wash', curve: 'step', points: [{at: 0, value: variant === 0 ? 0.5 : 0.75}]}]},
        {id: 'audio-change', order: 1, stopId: 'focus-stop', trigger: {type: 'time', at: (5 + variant) * S},
          changes: [{trackId: 'tone', curve: 'step', points: [{at: 0, value: variant === 0 ? 0.25 : 0.5}]}]},
        {id: 'threshold-entry', order: 2, trigger: {type: 'zone-entry', zoneId: 'focus', after: 0, rearm: 'once'}, changes: []},
      ],
    };
    const scene = sceneOf(objects, {
      id: family, title, projectId: X, revision, bounds: {width, depth, height},
      settings: {'lens-experience': layout, 'playback-score': score, 'parts-materials': {materials: [
        {id: 'paint', name: title + ' paint', color: paint, roughness: 0.75, metalness: 0},
      ], locked: false}},
    });
    const graph = await project(records({
      live: scene, projectId: X, sceneId: family,
      takes: [take(takeId, scene, {sceneId: family, number: revision})],
      grants: [
        {record: 'scene', id: family, status: 'granted', reference: 'atlas-authored-scene'},
        {record: 'take', id: takeId, status: 'granted', reference: 'atlas-frozen-take'},
      ],
    }), takeId);
    productCommit ??= graph.productCommit;
    if (productCommit !== graph.productCommit) throw Error('Product pin changed during projection');
    const dimensions = {
      schema: 'scenographist-model.dimensions/v1',
      graph: {contract: graph.contract, digest: graph.digest}, projectId: X, sceneId: family, revision, takeId,
      policy: evidence, frames: [], clocks: [{id: 'show', unit: 'tick', perSecond: String(S), event: null}],
      variants: [{id: 'gain', name: 'Authored score gain', status: 'known', choices: [], bounds: {unit: 'one', least: '0', most: '1'}, sources: []}],
      claims: [],
    };
    const payload = {schema: 'scenographist-model.affect-dataset-source/v1', graph, dimensions, clockEnd: String(score.durationTicks)};
    const sourceSha256 = sha(payload);
    sources[sourceSha256] = payload;
    const exposure = {
      schema: 'scenographist-model.affect-exposure/v1', projectId: X, sceneId: family, revision, takeId,
      takeSha256: graph.sceneDigest, graphSha256: graph.digest, routeId: 'main', stationId: 'focus-stop', roomId: 'focus',
      clock: {id: 'show', start: String(5 * S), end: String(9 * S)},
      scenario: {id: variant === 0 ? 'reference' : 'retimed-shift', variantId: 'gain', value: variant === 0 ? '1/4' : '1/2', unit: 'one'},
      modality: mode, instrument, policySha256: evidence,
      profiles: {render: mode === 'physical' ? null : sha({pipeline: 'original-geometry', mode}), device: mode === 'VR' ? sha('synthetic-xr-profile') : null, audio: sha('synthetic-gain-profile')},
    };
    population.push({
      id: takeId, domain, family, venue, locale, intention: variant === 0 ? intention : 'anticipation',
      exposure, assets: [], sourceSha256, licence: 'original-fixture', purposes: ['evaluation'], withdrawn: false,
    });
  }
}
const catalogue = {
  schema: 'scenographist-model.affect-dataset-catalogue/v1', synthetic: true, id: 'experience-atlas-v1', project: X, productCommit,
  split: {seed: 'experience-atlas-12', holdoutVenues: ['ore-institute'], holdoutLocales: ['fr-FR'], holdoutModalities: ['VR']},
  entries: population,
};
const output = process.argv[2];
if (output) {
  mkdirSync(output, {recursive: true});
  writeFileSync(join(output, 'catalogue.v1.json'), canonical(catalogue) + '\n');
  for (const domain of new Set(population.map(entry => entry.domain))) {
    const subset = population.filter(entry => entry.domain === domain);
    const shard = Object.fromEntries(subset.map(entry => [entry.sourceSha256, sources[entry.sourceSha256]]));
    writeFileSync(join(output, domain + '.v1.json'), canonical(shard) + '\n');
  }
} else {
  process.stdout.write(canonical({catalogue, sources}) + '\n');
}
