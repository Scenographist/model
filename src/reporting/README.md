# Local evaluation report

Turns sanitized receipts into a static page and a JSON summary. It needs no server, script or network.

```bash
node src/reporting/main.ts --sample /private/empty/directory
```

```bash
node src/reporting/main.ts bundle.json /private/empty/directory --only class=security --show invented-small
```

The output directory must be outside every Git checkout. Four files are written:

| File | Contents |
| --- | --- |
| `report.html`, `summary.json` | Private: task, model and approval names |
| `shared-report.html`, `shared-summary.json` | Names replaced by numbers unless passed with `--show`; no single tasks, no trial report |

Look through a shared copy before sending it. Counts, dates, costs and common quantization names stay in it.

## How figures are worked out

- **First attempt passed** divides by every assigned task. A missing receipt counts against it. Later attempts do not repair it.
- **Accepted** looks at the latest valid attempt. It needs a pass, an accepting reviewer other than the producer, and an approval that is current on the report date.
- **Cost per accepted** divides the cost of all valid attempts, failed ones included, by accepted tasks. It is N/A when nothing was accepted, a receipt or a price is missing, or currencies are mixed. Money spent on blocked, skipped or contaminated runs is listed separately and is not in this figure.
- **Latency** keeps cold and warm starts apart. If a run was cut off at its limit below the reported value, the value reads "at least".
- **Security and provenance failures** come from every receipt and trial, whatever `--only` hides. Missing attempts and passes that a reviewer rejected are listed too.
- Classes of work are never combined into one rate, and synthetic results never share a group with measured ones.

`--only` accepts `commit`, `model`, `device`, `class`, `purpose` and `profile`.

## Limits

- Receipts are taken at their word. A person must check that they are true.
- Labels that look like an address, a host name or a key are refused. This is a list of patterns, not a guarantee. Other private names pass, so they appear in the private report.
- The historical Drive levels could not be read and are shown as not available.
- There is no real result yet. The sample is invented.

A receipt after a gap is shown as an attempt. Acceptance and cost per accepted
task wait for a complete sequence of receipts, including earlier failures.

## Specialist qualification

The portfolio view uses the pinned [qualification plan](../../contracts/evaluation/specialist-qualification/plan.v1.json).
It binds existing reference choices, workload manifests and Product gate definitions before any run. The report
rechecks each recorded synthetic choice. It reports Wilson intervals on the public examples and paired differences
only for the same examples scored by both arms. Computed and fixture timings retain their evidence class and device.

From the Model checkout, with a private working directory outside Git and the pinned Product Git object available:

```bash
node bin/run.mjs src/models/portfolio-evidence.ts > "$work/observation.json"
(
  cd ml
  uv run --locked python -m scenographist_ml.qualification.portfolio \
    --observation "$work/observation.json" \
    --cases ../contracts/experience/qualification/portfolio/cases.v1.json > "$work/roles.json"
)
node bin/run.mjs scripts/native-bench.ts run "$work/native.json"
node bin/run.mjs src/reporting/portfolio-main.ts "$product" "$work/roles.json" "$work/report" "$work/native.json"
```

Omit the native receipt argument to display missing measurements. Open `index.html` locally or use `portfolio.json`
for automation. The report only includes named workload summaries, selected public probe results, approved policy
values and digests. Source and Product revisions must agree. Keep the underlying receipts private.

The existing [comparative trials](../evaluation/trials/README.md) handle independently held tasks and the
[pinned Product parity test](../../tests/ml/product-report.test.ts) checks blind-review and release semantics.
This page makes no qualification decision. A real foundation or learned arm needs a reviewed admission,
an independently held uncontaminated task set, matched budgets, and independent scoring. Physical hardware and
professional blind reviews need their own evidence. The portfolio report excludes raw prompts, answers, reviewer
identities and device names. Revert the reporting changes and discard the generated folder to roll back.
