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
