"""Compare native workers against the existing #375 whole-coordinate reference."""

import argparse
import hashlib
import json
import math
import random
import runpy
import time
from pathlib import Path


def sha(content):
    return hashlib.sha256(content).hexdigest()


def corpus(ref):
    rng = random.Random(20261228)
    for movable, room, count in [(1, (0, 0, 44, 36), 600), (2, (0, 0, 24, 20), 150)]:
        scenes = [ref['drawn'](rng, room, movable) for _ in range(count)]
        oracle = ref['nearest'] if movable == 1 else ref['somewhere']
        yield movable, scenes, [oracle(scene) for scene in scenes], [json.dumps(ref['layout_question'](s)).encode() for s in scenes]


def batches(ref, program, queries):
    replies, timings = [], []
    for start in range(0, len(queries), 50):
        chunk = queries[start:start + 50]
        before = time.perf_counter()
        replies.extend(ref['ask'](str(program), [(ref['SOLVE'], [q]) for q in chunk]))
        timings.append((time.perf_counter() - before) * 1000 / len(chunk))
    return replies, sorted(timings)


def q(values, p):
    return values[math.ceil(p * len(values)) - 1] if values else None


def measure(ref, movable, scenes, truths, queries, replies, timings):
    found = proofs = wrong = 0
    missed, regret = [], []
    for index, (scene, truth, reply) in enumerate(zip(scenes, truths, replies, strict=True)):
        ref['kept_in_fractions'](scene, reply)
        state = ref['outcome'](reply)
        if truth is not None:
            found += state == 'proved-feasible'
            wrong += state == 'proved-infeasible'
            if state != 'proved-feasible':
                assert state == 'search-exhausted', reply
                missed.append({'case': index, 'reason': reply['open']})
            elif movable == 1:
                regret.append(reply['alternatives'][0]['loss'] - math.sqrt(truth) / ref['UNIT'])
        elif movable == 1:
            proofs += state == 'proved-infeasible'
            wrong += state == 'proved-feasible'
    assert wrong == 0
    return {
        'movable': movable, 'cases': len(scenes), 'corpusSha256': sha(b'\n'.join(queries)), 'referenceFound': sum(x is not None for x in truths),
        'found': found, 'proofsOfInfeasibility': proofs, 'wrong': wrong, 'missed': missed, 'regretMetresP50': q(sorted(regret), 0.5),
        'regretMetresP95': q(sorted(regret), 0.95), 'batchMeanMsP50': q(timings, 0.5), 'batchMeanMsP95': q(timings, 0.95),
    }


def confirmed(ref, program, queries, original, candidate):
    rows = []
    for index, (before, after) in enumerate(zip(original, candidate, strict=True)):
        if before['status'] != 'exhausted' or after['status'] != 'alternatives':
            continue
        question = queries[index]
        digest = sha(question)
        order = [{key: alternative[key] for key in ('id', 'moves')} for alternative in after['alternatives']]
        answer, = ref['ask'](str(program), [('layout.confirm', [question, json.dumps({'problem': digest, 'order': order}).encode()])])
        assert answer['problem'] == digest
        assert [{key: item[key] for key in ('id', 'moves')} for item in answer['order']] == order
        assert all(not item['failures'] for item in answer['order'])
        rows.append({'case': index, 'questionSha256': digest, 'beforeReason': before['open'], 'witnesses': order})
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fixture-script', type=Path, required=True)
    parser.add_argument('--original', type=Path, required=True)
    parser.add_argument('--program', type=Path, required=True)
    parser.add_argument('--alternate', type=Path, required=True)
    args = parser.parse_args()
    ref = runpy.run_path(str(args.fixture_script))
    programs = {'original': args.original, 'current': args.program, 'alternate': args.alternate}
    reports = {label: {'programSha256': sha(path.read_bytes()), 'rows': []} for label, path in programs.items()}
    changes = []
    for movable, scenes, truths, queries in corpus(ref):
        replies = {}
        for label, path in programs.items():
            replies[label], timings = batches(ref, path, queries)
            reports[label]['rows'].append(measure(ref, movable, scenes, truths, queries, replies[label], timings))
        if movable == 1:
            changes = confirmed(ref, args.program, queries, replies['original'], replies['current'])
    print(json.dumps({'fixtureScriptSha256': sha(args.fixture_script.read_bytes()), 'workers': reports, 'confirmedChanges': changes}, indent=2))


if __name__ == '__main__':
    main()
