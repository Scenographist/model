# Offline creative contract negotiation

Issue #449 exercises a possible paired version with isolated, local Python fixture inputs. The existing Product and Model service contracts remain the entry points for their deployed service. A peer can offer text/JSON v1 or require a compatible version for scoped references and typed proposals. Image, sketch, plan, document, audio and video each require an available capability. A metadata-only capability produces an explicit refusal. Source handles bind immutable data and provenance to account, project, request, step, scene, plan revision, purpose, expiry, MIME, transform and byte limits.

Before any read, the fixture checks every declared reference and the intersection of peer limits. A trusted resolver supplies encoded fixture bytes and the observed decoded size. Rights and authority are checked before the next read and again before exposure. The receipt binds the negotiated request and accepts a response once. The receiver records no live usage. Tests exercise mismatched digests, out-of-scope references, expiry, oversize decode, stale plan, cancellation, withdrawn rights and concurrent duplicate responses.

Model base `e0468a31979646708df6bd526796991e26bd75fd`. The supported Product pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f` does not expose the reviewed service bridge. Separately, the Model v1 contract and Product v1 document at `17b573409847dc2ae2caa032d9b2bea22985da61` both have SHA-256 `d4818c9eaa0986478a6f3352371a2a8abb039e6f96c5478d848c1fc9eff10b01`. The future paired contract and reviewed decoder remain Product dependencies.

Per request the fixture limits are 6 references, 100 transferred bytes, 200 decoded bytes and 200 bytes of text in the benchmark. On the shared CPU one source transferred 13 bytes and reported 17 decoded bytes, with p50/p95 of 0.06/0.09 ms. Six transferred 78 bytes and reported 102 decoded bytes, with p50/p95 of 0.16/0.21 ms. Peak benchmark process RSS was 25,072 KiB. These are tiny synthetic byte values and measured negotiation overhead. A real decoder and media renderer were outside the run.

```sh
cd ml && uv run --locked pytest tests/service/creative_contract
```

Reverting the fixture removes the offline adapter and changes no deployed service contract.
