// Generate frozen, original exhibition controls using the supported Product Git objects.
import { contract } from '../../../../tests/scene/support.ts';
import { exhibition, project, records, take } from '../../../../tests/scene/graph/support.ts';

const pin = await contract();
const { score48ToLegacy } = await pin.modules.load('shared/playback/score48.ts');
const { validateExperiencePlan } = await pin.modules.load('shared/lens/experience/schema.ts');
const S = 48_000;
const profiles = ['main', 'quiet', 'step-free'];
const positions = [-7, -5, -2, 1, 3, 5, 6, 8];

function design(revision) {
  return exhibition(revision, (scene) => {
    scene.title = 'Cloud Archive';
    scene.objects[2].asset = 'synthetic-room-tone';
    scene.objects[3].asset = 'synthetic-moving-shadows';
    const layout = scene.settings['lens-experience'];
    layout.zones[0].name = 'Preparation';
    layout.zones[1].name = 'Cloud chamber';
    layout.routes = profiles.map((profile, index) => {
      const z = index * 2 - 2;
      return {
        id: profile, name: profile, points: positions.map((x) => ({ x, z })),
        targetWidthM: index === 2 ? 2 : 1.5, assumedSpeedMps: 1,
        waypointIds: positions.map((_, n) => `${profile}-p${n}`),
        segmentIds: positions.slice(1).map((_, n) => `${profile}-segment${n}`),
        stopIds: positions.map((_, n) => `${profile}-stop${n}`),
        zoneIds: positions.map((x) => x < 0 ? 'zone-a' : 'zone-b'),
      };
    });
    validateExperiencePlan(layout, scene);
    const tracks = [
      { id: 'wash', target: { kind: 'light', id: 'bar-1' }, param: 'intensity', base: 0 },
      { id: 'sound', target: { kind: 'media', id: scene.objects[2].asset }, param: 'gain', base: 0 },
      { id: 'picture', target: { kind: 'media', id: scene.objects[3].asset }, param: 'level', base: 0 },
    ];
    const change = (trackId) => [{ trackId, curve: 'step', points: [{ at: 0, value: 1 }] }];
    scene.settings['playback-score'] = {
      version: 2, ticksPerSecond: S, frameRate: { num: 25, den: 1 }, durationTicks: 18 * S, loop: null, tracks,
      cues: [
        { id: 'wash-up', order: 0, trigger: { type: 'time', at: (revision === 3 ? 6 : 7) * S }, changes: change('wash') },
        { id: 'bed-start', order: 1, trigger: { type: 'time', at: 6 * S }, changes: change('sound') },
        { id: 'screen-start', order: 2, trigger: { type: 'time', at: 7 * S }, changes: change('picture') },
        { id: 'cross-threshold', order: 3, trigger: { type: 'zone-entry', zoneId: 'zone-b', after: 0, rearm: 'once' }, changes: [] },
      ],
    };
  });
}

const snapshots = [];
for (const revision of [3, 4]) {
  const snapshot = design(revision);
  const takeId = `cloud-take-${revision}`;
  const graph = await project(records({
    live: snapshot, takes: [take(takeId, snapshot)],
    grants: [{ record: 'scene', id: 'scene-1', status: 'granted', reference: 'synthetic-scene' },
      { record: 'take', id: takeId, status: 'granted', reference: 'synthetic-take' }],
  }), takeId);
  const timeline = { schema: 'scenographist.timeline/v1', score: score48ToLegacy(snapshot.settings['playback-score']) };
  snapshots.push({ graph, timeline });
}
process.stdout.write(JSON.stringify({ schema: 'scenographist-model.affect-journey-fixture/v1', rights: 'original synthetic exhibition', snapshots }) + '\n');
