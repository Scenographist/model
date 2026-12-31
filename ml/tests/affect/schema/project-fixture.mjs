// Frozen synthetic scene through the existing pinned Product → Experience Graph projection.
import { exhibition, project, records, take } from '../../../../tests/scene/graph/support.ts';

const graph = await project(records({
  takes: [take('take-1', exhibition(3))],
  grants: [{ record: 'scene', id: 'scene-1', status: 'granted', reference: 'fixture-scene' },
    { record: 'take', id: 'take-1', status: 'granted', reference: 'fixture-take' }],
}), 'take-1');
process.stdout.write(JSON.stringify(graph));
