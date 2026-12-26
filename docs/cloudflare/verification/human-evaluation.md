# Evaluate the posture rules with people (#62, #95)

The gate of CF-P3 needs people, and no person has judged a case so far. This page is the whole task for them.
It takes no Cloudflare account and touches nothing live.

## Who

| Role | How many | Must not have |
| --- | --- | --- |
| Author, who writes cases with labels | 1 or more | Worked on `src/cloudflare/posture`, read its code, its tests or an earlier set |
| Second judge, who labels the same cases | 1, another person | The same, and must not see the first labels |
| Runner, who freezes and runs the set | 1, not the author of the rules | |

## Steps

**1. Runner: write the packet**, and give it to the author and the judge. It has the rules in words, the example
project, the format and 12 examples without labels.

```bash
node --disable-warning=ExperimentalWarning tests/cloudflare/posture/findings/human.ts packet /path/to/set
```

**2. Author:** write at least 100 cases into `cases.json`, of which at least 40 are clean, and the labels into
`labels-first.json`: `{"by": "name", "labels": {"case-1": [["deviation","critical","tls-mode","site"]], "case-2": []}}`.
Cover every rule, exceptions that are not valid, evidence that is missing, and names of somebody else.

**3. Second judge:** label `cases.json` into `labels-second.json`, without the first labels.

**4. Runner: check, freeze, push.** The check shows no score. It refuses cases that repeat an earlier one. After the
push nothing changes any more, neither a case nor a label.

```bash
node --disable-warning=ExperimentalWarning tests/cloudflare/posture/findings/human.ts check /path/to/set
```

Commit the set as `contracts/cloudflare/verification/scorecard/evaluations/<id>/` and push that commit before step 5.

**5. Runner: run once** and keep the whole output.

```bash
node --disable-warning=ExperimentalWarning tests/cloudflare/posture/findings/human.ts score /path/to/set
```

## Pass or fail

The first labels count. The second ones show where the text leaves room.

| Number in the output | Target |
| --- | --- |
| `byFirst.strict.criticalRecall` | 1 |
| `byFirst.strict.recall` | at least 0.95. A refused case counts as missed |
| `byFirst.answered.falsePositiveRate` | at most 0.05 |
| `byFirst.unknown.passedInstead`, `byFirst.isolationViolations`, `byFirst.evidence.wrong` | 0 |

Record a set that fails as it is. Do not repair a rule and run the same set again: it is spent, and a repair needs a new one.

## What the record needs

The names or roles of the people, what each of them had seen before, the three digests, the commit of the freeze and
the commit that ran, the whole output, and each disagreement with the reason. A person who did not take part reviews it
before anybody says that the gate is met.
