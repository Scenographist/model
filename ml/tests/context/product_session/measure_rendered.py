"""Compare complete offline service prompts on new synthetic sessions."""

import json
import math
import platform
import resource
import statistics
import subprocess
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any, TypedDict

import tokenizers
from tokenizers import Tokenizer, models, pre_tokenizers, processors

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.context.product_session import Compacted, Manifest, RenderedBudget, compact

from .sequences import MARK, Talk, documents, judge, line

ROOT = Path(__file__).resolve().parents[4]
SEEDS = range(4100, 4116)
INPUT_LIMIT, CONTEXT_LIMIT, OUTPUT_RESERVE, TOOL_RESERVE = 8192, 8192, 512, 256
HISTORY_LIMIT = 7_000
STRATEGIES = ("full-replay", "structured", "no-history")

type Renderer = Callable[[Sequence[Mapping[str, str]], int], str]


class Outcome(TypedDict):
    tokens: int
    latency: float
    over_budget: bool
    meets_fixture: bool
    exposed_retired_facts: int
    lost_protected_lines: int
    lost_open_questions: bool


def byte_tokenizer() -> Tokenizer:
    """Frozen byte-level tokenizer with two declared template tokens and no learned state."""
    vocab = {char: idx for idx, char in enumerate(sorted(pre_tokenizers.ByteLevel.alphabet()))}
    template = [("<|prompt_start|>", 256), ("<|prompt_end|>", 257)]
    vocab.update(template)
    tokenizer = Tokenizer(models.BPE(vocab=vocab, merges=[]))
    tokenizer.pre_tokenizer = pre_tokenizers.ByteLevel(add_prefix_space=False, use_regex=False)
    tokenizer.post_processor = processors.TemplateProcessing(single="<|prompt_start|> $A <|prompt_end|>", special_tokens=template)
    return tokenizer


@contextmanager
def bridge() -> Iterator[Renderer]:
    command = ["node", "--disable-warning=ExperimentalWarning", "--import", "./src/testing/deny-network.ts", "tests/service/render-session-prompt.ts"]
    with subprocess.Popen(command, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8") as child:
        assert child.stdin is not None and child.stdout is not None
        writer, reader = child.stdin, child.stdout

        def render(docs: Sequence[Mapping[str, str]], revision: int) -> str:
            writer.write(json.dumps({"documents": list(docs), "revision": revision}) + "\n")
            writer.flush()
            prompt = json.loads(reader.readline())
            if not isinstance(prompt, str):
                raise TypeError("The offline service renderer did not return prompt text")
            return prompt

        try:
            yield render
        finally:
            writer.close()
            if child.wait(timeout=10) != 0:
                raise RuntimeError("The offline service renderer exited unsuccessfully")


def conversation(seed: int, exchanges: int) -> tuple[Talk, str]:
    talk = Talk(seed)
    left, right = talk.remember(talk.mark(), None), talk.remember(talk.mark(), None)
    talk.memory.append(line("memory", "contradiction", "conflict", "computed", contradicts=[left, right]))
    talk.behind["conflict"] = set()
    talk.pin(f"Keep the alternate entrance {talk.mark()} open", None)
    talk.locks.append(line("ledger", "lock", "lock-door", "record", kind="lock", sceneId="scene-1", objectId="o0", locked=True))
    old_width = talk.mark()
    talk.source()
    for n in range(exchanges):
        if n == 1:
            revised = json.loads(talk.turns[0]["text"])
            talk.turns[0]["text"] = json.dumps({**revised, "text": "Measured width needs review"})
            talk.outdated.add(old_width)
        if n == exchanges // 2:
            talk.edit()
            talk.withdraw()
        asked = f"Earlier width {old_width}." if n == 0 else talk.words(25)
        got = talk.ask(asked, ["o0"])
        talk.say("user", asked, refs=["o0"])
        seen = " ".join(dict.fromkeys(MARK.findall("".join(d["text"] for d in got.documents))))
        event = {"kind": "question"} if n == exchanges - 1 else None
        if event:
            answer = f"Which entrance should remain open? {seen}"
        else:
            answer = f"{talk.words(75)} {seen}"
        talk.say("assistant", answer, got.manifest, refs=["o0"], event=event)
    return talk, "Keep the alternate entrance open. Compare both measurements before deciding."


def exercise(seed: int, exchanges: int, render: Renderer, tokenizer: Tokenizer) -> dict[str, Outcome]:
    talk, question = conversation(seed, exchanges)
    last = talk.message("user", question, refs=["o0"])
    docs, manifest = documents(talk.lines([*talk.turns, last], talk.evidence), talk.session, INPUT_LIMIT)
    bare, _ = documents([x for x in talk.lines([last], talk.evidence) if x["part"] not in ("memory", "pins", "ledger")])
    prompt_limit = min(INPUT_LIMIT, CONTEXT_LIMIT - OUTPUT_RESERVE - TOOL_RESERVE)

    def rendered(candidate: Sequence[Mapping[str, str]]) -> tuple[str, int]:
        prompt = render(candidate, talk.revision)
        return prompt, len(tokenizer.encode(prompt).ids)

    budget = RenderedBudget(CONTEXT_LIMIT, OUTPUT_RESERVE, lambda candidate: rendered(candidate)[1], TOOL_RESERVE)

    def reduce(current: Sequence[Mapping[str, str]], receipt: Manifest, earlier: Mapping[str, Manifest | None]) -> Compacted:
        return compact(
            current,
            receipt,
            earlier,
            scope=talk.scope(),
            history=HISTORY_LIMIT,
            allowed=talk.allowed.intersection,
            origin=talk.origin,
            corrected=talk.corrected,
            rendered_budget=budget,
        )

    results: dict[str, Outcome] = {}
    for kind in STRATEGIES:
        selected: Sequence[Mapping[str, str]]
        start = time.perf_counter()
        if kind == "structured":
            compacted = reduce(docs, manifest, talk.earlier)
            selected = compacted.documents
        else:
            selected = docs if kind == "full-replay" else bare
        prompt, tokens = rendered(selected)
        latency = (time.perf_counter() - start) * 1000
        if kind == "structured":
            assert tokens == compacted.prompt_tokens
            replay = json.loads(json.dumps([docs, manifest, talk.earlier]))
            assert reduce(*replay) == compacted
        parsed = json.loads(prompt)
        parts = {d["ref"]: d["part"] for d in selected}
        projected = [item | {"part": parts[item["ref"]]} for item in parsed["data"] if item["ref"] in parts]
        assert [x["text"] for x in projected] == [x["text"] for x in selected]
        assert parsed["rules"] and parsed["instruction"] and parsed["tools"][0]["name"] == "scene.summary"
        assert json.loads(parsed["toolResults"][0]["result"]) == {
            "bounds": {"width": 12, "depth": 8, "height": 6},
            "kinds": {"truss": 1, "prop": 1},
            "objects": 2,
        }
        verdict = judge(talk, projected)
        lines = {x for doc in projected for x in doc["text"].splitlines()}
        conflict_preserved = talk.memory[-1]["text"] in lines
        required = not (verdict.forbidden or verdict.protected_lost or verdict.question_lost) and last["text"] in lines and conflict_preserved
        results[kind] = {
            "tokens": tokens,
            "latency": latency,
            "over_budget": tokens > prompt_limit,
            "meets_fixture": required,
            "exposed_retired_facts": verdict.forbidden,
            "lost_protected_lines": verdict.protected_lost,
            "lost_open_questions": verdict.question_lost,
        }
    return results


def main() -> None:
    tokenizer = byte_tokenizer()
    report: dict[str, Any] = {
        "seeds": [SEEDS.start, SEEDS.stop - 1],
        "python": platform.python_version(),
        "machine": platform.machine(),
        "tokenizer_version": tokenizers.__version__,
        "tokenizer_sha256": sha256_hex(tokenizer.to_str()),
        "context_tokens": CONTEXT_LIMIT,
        "max_input_tokens": INPUT_LIMIT,
        "reserved_output_tokens": OUTPUT_RESERVE,
        "reserved_future_tool_tokens": TOOL_RESERVE,
        "exchanges": {},
    }
    with bridge() as render:
        start = time.perf_counter()
        tokenizer.encode(render([], 1))
        report["cold_renderer_and_tokenizer_ms"] = round((time.perf_counter() - start) * 1000, 2)
        for n in (5, 20, 50):
            runs = [exercise(seed, n, render, tokenizer) for seed in SEEDS]
            full_tokens = sum(run["full-replay"]["tokens"] for run in runs)
            report["exchanges"][n] = {}
            for strategy in STRATEGIES:
                rows = [run[strategy] for run in runs]
                latencies = sorted(row["latency"] for row in rows)
                report["exchanges"][n][strategy] = {
                    "mean_prompt_tokens": round(statistics.mean(row["tokens"] for row in rows)),
                    "reduction_pct": round(100 * (1 - sum(row["tokens"] for row in rows) / full_tokens), 1),
                    "p50_ms": round(statistics.median(latencies), 2),
                    "p95_ms": round(latencies[math.ceil(0.95 * len(latencies)) - 1], 2),
                    "over_budget": sum(row["over_budget"] for row in rows),
                    "fixture_passes": sum(row["meets_fixture"] for row in rows),
                    "exposed_retired_facts": sum(row["exposed_retired_facts"] for row in rows),
                    "lost_protected_lines": sum(row["lost_protected_lines"] for row in rows),
                    "lost_open_questions": sum(row["lost_open_questions"] for row in rows),
                }
    report["python_peak_rss_mib"] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1)
    report["renderer_peak_rss_mib"] = round(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024, 1)
    print(json.dumps(report, indent=2))
    assert all(v["structured"]["fixture_passes"] == len(SEEDS) and v["structured"]["over_budget"] == 0 for v in report["exchanges"].values())
    assert all(report["exchanges"][n]["structured"]["reduction_pct"] >= 30 for n in (20, 50))


if __name__ == "__main__":
    main()
