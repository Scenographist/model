// Freeze the original Rain Cabinet exhibition through the supported Product readers.
import { box, contract } from '../../../../tests/scene/support.ts';
import { exhibition, project, records, take } from '../../../../tests/scene/graph/support.ts';
import { canonical } from '../../../../src/product/index.ts';

const pin = await contract();
const { score48ToLegacy } = await pin.modules.load('shared/playback/score48.ts');
const { validateExperiencePlan } = await pin.modules.load('shared/lens/experience/schema.ts');
const S = 48_000;
const routes = [['standard', -1], ['low-stimulation', 3]];
const xAxis = [-7, -3, 2, 7];
const projectId = 'rain-cabinet-workspace-fixture';
const sceneId = 'rain-cabinet';

const snapshots = [];
for (const revision of [3, 4]) {
  const snapshot = exhibition(revision, (s) => {
    s.id = sceneId;
    s.projectId = projectId;
    s.title = 'Rain Cabinet';
    s.objects[2].name = 'Dried seed cabinet';
    s.objects[2].asset = 'synthetic-air-signal';
    s.objects[3].name = 'Rain prism';
    s.objects[3].position.x = revision === 4 ? 5.5 : 5;
    s.objects.push(
      box('threshold-south-wing', 0, -5.5, [0.2, 6, 3], {kind: 'wall', name: 'South partition wing'}),
      box('threshold-north-wing', 0, 6, [0.2, 4, 3], {kind: 'wall', name: 'North partition wing'}),
    );
    s.settings['authoring-requirements/v1'] = [];
    const plan = s.settings['lens-experience'];
    plan.zones[0].name = 'Seed room';
    plan.zones[1].name = 'Prism room';
    plan.routes = routes.map(([id, z]) => ({
      id, name: id, points: xAxis.map((x) => ({x, z})), targetWidthM: 1.5, assumedSpeedMps: 1,
      waypointIds: xAxis.map((_, n) => id + '-p' + n), segmentIds: xAxis.slice(1).map((_, n) => id + '-segment' + n),
      stopIds: xAxis.map((_, n) => id + '-stop' + n), zoneIds: xAxis.map((x) => x < 0 ? 'zone-a' : 'zone-b'),
    }));
    validateExperiencePlan(plan, s);
    s.settings['playback-score'] = {
      version: 2, ticksPerSecond: S, frameRate: {num:25,den:1}, durationTicks: 12*S, loop: null,
      tracks: [
        {id:'prism-wash',target:{kind:'light',id:'bar-1'},param:'intensity',base:0},
        {id:'air-gain',target:{kind:'media',id:'synthetic-air-signal'},param:'gain',base:0},
      ],
      cues: [
        {id:'prism-reveal',order:0,trigger:{type:'time',at:6*S},changes:[{trackId:'prism-wash',curve:'step',points:[{at:0,value:0.6}]}]},
        {id:'air-on',order:1,trigger:{type:'time',at:6*S},changes:[{trackId:'air-gain',curve:'step',points:[{at:0,value:0.2}]}]},
      ],
    };
  });
  const takeId = 'rain-cabinet-take-' + revision;
  const graph = await project(records({
    projectId, sceneId, live:snapshot, takes:[take(takeId,snapshot,{sceneId})],
    grants:[{record:'scene',id:sceneId,status:'granted',reference:'fixture-scene'},{record:'take',id:takeId,status:'granted',reference:'fixture-take'}],
  }), takeId);
  const timeline = {schema:'scenographist.timeline/v1',score:score48ToLegacy(snapshot.settings['playback-score'])};
  const {id, discipline, bounds, objects} = snapshot;
  const scene = {id,revision,discipline,bounds,objects:objects.map(({provenance: _provenance, ...o}) => o)};
  snapshots.push({graph,timeline,scene});
}
process.stdout.write(canonical({schema:'scenographist-model.affect-pilot-fixture/v1',rights:'original-synthetic',snapshots}) + '\n');
