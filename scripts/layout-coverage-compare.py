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


def probe_budget(ref, program, budget):
    """Repeat only the exhausted two-box cases with a feasible lattice witness."""
    movable, scenes, truths, queries = next(row for row in corpus(ref) if row[0] == 2)
    before, timings = batches(ref, program, queries)
    baseline = measure(ref, movable, scenes, truths, queries, before, timings)
    missing = [row['case'] for row in baseline['missed']]
    retries = []
    for case in missing:
        original = json.loads(queries[case])
        if budget <= original['budget']:
            raise ValueError('the retry budget must exceed the original budget')
        retries.append(json.dumps({**original, 'budget': budget}).encode())
    revised, times = batches(ref, program, retries)
    rows = []
    for case, query, after in zip(missing, retries, revised, strict=True):
        scene, witness = scenes[case], truths[case]
        assert witness is not None and ref['fits'](scene, witness)
        ref['kept_in_fractions'](scene, after)
        outcome = ref['outcome'](after)
        assert outcome in ('proved-feasible', 'search-exhausted'), (case, outcome)
        row = {
            'case': case, 'witness': witness, 'witnessUnitsPerMetre': ref['UNIT'],
            'originalQuestionSha256': sha(queries[case]), 'originalReason': before[case]['open'],
            'retryQuestionSha256': sha(query), 'outcome': outcome, 'retryReason': after['open'],
        }
        if outcome == 'proved-feasible':
            # Exercise the same identity and order handoff as the Python planner before preview.
            first = {key: after['alternatives'][0][key] for key in ('id', 'moves')}
            order = json.dumps({'problem': sha(query), 'order': [first]}).encode()
            accepted, stale = ref['ask'](str(program), [('layout.confirm', [query, order]), ('layout.confirm', [queries[case], order])])
            assert accepted['problem'] == sha(query)
            checked, = accepted['order']
            assert {key: checked[key] for key in first} == first and not checked['failures']
            assert stale.get('refused') == 'STALE', stale
            row.update(confirmed=first, originalReplay=stale['refused'])
        rows.append(row)
    return {
        'evidence': 'synthetic', 'programSha256': sha(program.read_bytes()), 'baseline': baseline,
        'retryBudget': budget, 'retryBatchMeanMsP50': q(times, 0.5), 'diagnostics': rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fixture-script', type=Path, required=True)
    parser.add_argument('--original', type=Path)
    parser.add_argument('--program', type=Path, required=True)
    parser.add_argument('--alternate', type=Path)
    parser.add_argument('--probe-budget', type=int, help='repeat only two-box misses with a known feasible lattice witness')
    args = parser.parse_args()
    if args.probe_budget is not None:
        if args.original or args.alternate or not 2_001 <= args.probe_budget <= 20_000:
            parser.error('--probe-budget needs a budget from 2001 to 20000 and no comparison workers')
    elif args.original is None or args.alternate is None:
        parser.error('comparison requires --original and --alternate')
    ref = runpy.run_path(str(args.fixture_script))
    if args.probe_budget is not None:
        report = probe_budget(ref, args.program, args.probe_budget)
        print(json.dumps({**report, 'fixtureScriptSha256': sha(args.fixture_script.read_bytes())}, indent=2))
        return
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
