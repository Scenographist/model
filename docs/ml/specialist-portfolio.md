# Offline specialist portfolio

The report for #448 lists registry candidates alongside fallback decisions for eleven engineering, retrieval, spatial and creative roles. The current source has no reviewed model authority. Every model arm is blocked and leaves latency, throughput, memory, cost and quality unknown.

The observer reads the checked registry, current product pin, reviewed-authority flag, runtime manifests and local host checks. It lists five runtime and device combinations without starting a runtime. The report binds observations and synthetic cases by digest and rejects input claiming positive model evidence. The digest checks consistency. Approval must come from the separate native admission and evaluation process.

## Reproduce from a clean checkout

```sh
mkdir -p .scratch/portfolio
node bin/run.mjs src/models/portfolio-evidence.ts > .scratch/portfolio/observation.json
cd ml
uv sync --locked
uv run --locked python -m scenographist_ml.qualification.portfolio \
  --observation ../.scratch/portfolio/observation.json \
  --cases ../contracts/experience/qualification/portfolio/cases.v1.json \
  > ../.scratch/portfolio/report.json
uv run --locked pytest tests/qualification/portfolio
```

The deterministic arm uses the first offered choice for the four text retrieval fixtures. The retrieval-assisted arm ranks the same choices with the existing overlap scorer. A match with the fixed reference choice is a fixture pass. The embedding row exercises text ranking only. Spatial cases requiring geometry defer to a native check. The visual and generation cases exercise abstention. Each case permits at most eight choices of 256 characters and uses synthetic English inputs. Changing the fixture set requires reviewing its contents and updating the expected digest. The comparison neither scores generation quality nor runs an embedding checkpoint.

Operators can attach the source SHA, product SHA, observation digest and fixture digest to review. A changed build changes the report identity. An unreviewed host, checkpoint, processor, conversion, or data grant cannot be supplied through this report. Use the existing [commissioning](../commissioning.md) and [runtime comparison](../runtime-comparison.md) procedures once the corresponding owner decisions are recorded. Keep adaptation blocked until #40, #243, #288 and data rights have separate approval.

Revert the portfolio commit to remove the harness and discard generated reports. No service is wired to it.
