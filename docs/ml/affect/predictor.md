# Cohort experience estimator model card

Version 1 evaluates the distribution of ordinal, voluntary cohort responses under comparable exposures. The repository ships a CPU evaluator, interpretable baselines and publicly reproducible synthetic controls. Deployment requires held-out human evidence from independently approved cohorts. No human datasets, personal profiles, model weights, training jobs, production routes or human qualifications are included.

## Inputs and comparison

`evaluate(preregistration, development, calibration, holdout, authorize=…)` takes the versioned contracts in `contracts/experience/affect/predictor/`. `Evaluation.report()` releases scoped aggregate evaluation results. `Evaluation.predict(query)` applies the independently authorized release gate and otherwise returns a stable refusal reason.

The preregistration fixes the ordinal endpoint and level grid, instrument, independent-cluster minimum, practical improvement margin, reference arm, coverage requirements and calibration limits before scoring. AFF09 validation maps to calibration. Within each project all three packets must isolate scene, take, graph, family, source lineage, custody components and participant groups. Membership tokens and ordinal counts go only to the evaluator; participants must be distinct within a cohort. Connected scene and participant groups receive one vote. AFF07 adapters use authorized, unsuppressed aggregate cells. AFF05 adapters take exact verified environmental features, including unknowns. Directed connectivity summaries are calculated before inference using approved scene or cue relationships. The model sees only numeric environmental summaries and missingness, so node names, identifiers and lineage labels cannot become features.

Models isolate locale, reviewed cohort context and population, instrument version, feature protocol, evidence policy, modality and render, device and audio profiles. The context-aware arms additionally isolate exact scenario and variant. A missing-channel pattern needs independent fitting and calibration support. Measures outside the development range or regularized covariance support abstain.

| Arm | Method |
| --- | --- |
| Empirical | Linked-component-weighted marginal rating distribution |
| Ridge | Regularized least squares for class probabilities |
| Ordinal | Regularized cumulative logits with shared slopes and ordered intercepts |
| Context | Cumulative logits fitted separately for comparable scenarios with compact inputs |
| Relational | Context model with authorized directed route and cue reachability added |

The optional aggregate trainer and estimator protocols use numeric feature matrices and aggregate histograms. They leave room for compact PyTorch or approved embedding research. Any new arm requires explicit integration and separate evaluation, licensing, data rights and approval.

## Calibration, evaluation and refusals

The evaluator uses disjoint connected calibration components for temperature selection and conformal scoring. The reported intervals apply to ordinal cumulative probabilities of future comparable cohorts. The calibration score is the largest CDF deviation among linked exposures in an independent component. Guarantees rely on comparable, exchangeable components and an unchanged measurement process. Venue, language, modality, access, occupancy or instrument shifts can break comparability.

The primary metric is ranked probability score. The evaluator also reports ordinal log loss, normalized ordinal absolute error, cumulative probability calibration error, interval coverage and selective risk at prespecified radius cutoffs. A paired component bootstrap reports improvement on shared covered exposures, with coverage and abstention reported separately. Release requires per-context independent sample size, accepted coverage, calibrated bands and a lower improvement bound meeting the preregistered margin. Qualifying comparisons and release also require separate, live authority for the preregistration, exact source and feature packets, held-out human evidence, custody boundary and independently reviewed report. The authority callback is supplied by the approved host and must enforce chronology, independent custody, purpose, rights, one-shot holdout access, and withdrawal. Changing a packet or toggling its synthetic field does not confer authority.

`NO_APPROVED_HUMAN_HOLDOUT` and `NO_QUALIFIED_CONTEXT` keep serving closed. `OUTSIDE_COMPARABLE_CONTEXT`, `MISSING_OR_UNCALIBRATED_CHANNELS`, `OUTSIDE_FEATURE_SUPPORT`, `UNCERTAINTY_TOO_WIDE` and `CONTEXT_NOT_QUALIFIED` refuse extrapolation. Scope, evidence and authorization errors fail closed. Evaluation suppresses per-context human summaries with insufficient independent clusters. Bounded input sizes cap processing and memory.

## Reproducible evidence

The fixture creates original directed route counterfactuals whose degree counts and compact measurements agree while target connectivity changes. Ordinal counts come from a separately tabulated synthetic oracle. No-signal and seeded label-shuffle controls test sensitivity to missing signal. The upstream curriculum and relation-pair manifests provide separate development evidence about domain coverage, lineage and feature identifiability. Their design tasks and authored answers never become visitor labels.

From `ml/` run:

```sh
OPENBLAS_NUM_THREADS=1 uv run --locked python -m tests.affect.predictor.benchmark --scores
OPENBLAS_NUM_THREADS=1 uv run --locked python -m tests.affect.predictor.benchmark
uv run --locked pytest tests/affect/predictor tests/curriculum tests/relational
```

The timing harness measures CPU fitting and calibration for all arms, per-arm inference latency and throughput, traced allocation peaks and process peak RSS on Linux. No GPU measurements are claimed. Exact inputs, results, unresolved limits and rollback are recorded on the implementation PR.
