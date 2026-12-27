"""Runs the real MLX worker over a made-up `mlx` and `mlx_lm`, on any system.

It holds no model: a token is a word, and the answer is written here. What it
shows is the worker: its protocol, its limits and its failures. What it cannot
show is MLX. argv: worker, mode, then the arguments of the worker.
"""

import importlib.metadata
import platform
import runpy
import sys
import time
import types
from pathlib import Path

path, mode = sys.argv[1:3]
sys.argv = [path, *sys.argv[3:]]
GIB = 1024**3
seen = {"memory": None, "cache": None, "seed": None, "used": []}


class Out:
    def __init__(self, text, n, reason=None):
        self.text, self.generation_tokens, self.finish_reason = text, n, reason


class KVCache:
    pass


class Tokenizer:
    chat_template = "other" if mode == "template" else "{{ stand-in template }}"

    def apply_chat_template(self, messages, **options):
        assert options == {"add_generation_prompt": True, "tokenize": True, "return_dict": False}
        return messages[0]["content"].split()


def load_model(folder, trust_remote_code):
    assert trust_remote_code is False and isinstance(folder, Path)
    assert seen["memory"] and seen["cache"], "the limits come before the weights"
    if mode == "missing":
        raise FileNotFoundError("/private/path")
    if mode == "oom-load":
        raise RuntimeError("[metal::malloc] Attempting to allocate 9 bytes which is greater than the maximum allowed buffer size of 1 bytes.")
    if mode == "slow":
        time.sleep(0.5)
    return object(), {"eos_token_id": 0}


def stream_generate(model, tokenizer, prompt, max_tokens, sampler, prompt_cache, prefill_step_size, prompt_progress_callback):
    assert sampler == "greedy"
    assert all(type(c) is KVCache for c in prompt_cache)
    # Kept alive here, so that a new object cannot look like an old one.
    assert not any(c is old for c in prompt_cache for old in seen["used"]), "a cache was used before"
    seen["used"] += prompt_cache
    seed, seen["seed"] = seen["seed"], None
    text = " ".join(prompt)
    prompt_progress_callback(0, len(prompt))
    if text == "prefill":
        while True:
            time.sleep(0.02)
            prompt_progress_callback(1, 2)
    if text == "oom":
        raise RuntimeError("[METAL] Command buffer execution failed: Insufficient Memory (00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory)")
    if text == "error":
        raise RuntimeError("secret words")
    words = {"json": ['{"ans', 'wer":', '"mlx"}'], "stop": ["one ", "EN", "D two"], "half": ["one ", "EN", "X"], "report": [f"seed={seed} ", f"memory={seen['memory']}"], "timed": ["a ", "b ", "c"]}.get(text, ["stand-in ", "answer"])
    if text == "forever":
        words = ["w "] * 10**5
    if text == "timed":
        time.sleep(0.1)
    for n, word in enumerate(words, 1):
        if text == "forever" or (text == "timed" and n > 1):
            time.sleep(0.02)
        if n == max_tokens and n < len(words):
            yield Out(word, n, "length")
            return
        yield Out(word, n)
    yield Out("", len(words) + 1 if max_tokens > len(words) else len(words), "stop")


def module(name, **values):
    m = sys.modules[name] = types.ModuleType(name)
    vars(m).update(values)
    return m


platform.system, platform.machine = (lambda: "Darwin"), (lambda: "arm64")
versions = {"mlx": "0.33.0", "mlx-lm": "0.1.0" if mode == "version" else "0.32.2"}
importlib.metadata.version = versions.__getitem__
core = module(
    "mlx.core", metal=types.SimpleNamespace(is_available=lambda: mode != "no-metal"), device_info=lambda: {"max_recommended_working_set_size": GIB if mode != "small" else 1024, "memory_size": 2 * GIB},
    set_memory_limit=lambda n: seen.update(memory=n), set_cache_limit=lambda n: seen.update(cache=n), random=types.SimpleNamespace(seed=lambda n: seen.update(seed=n)), reset_peak_memory=lambda: None, get_peak_memory=lambda: 12345, clear_cache=lambda: None,
)
module("mlx", core=core)
module("mlx_lm")
module("mlx_lm.generate", stream_generate=stream_generate)
module("mlx_lm.models")
module("mlx_lm.models.cache", KVCache=KVCache, make_prompt_cache=lambda model: [KVCache() if mode != "rotating" else object()])
module("mlx_lm.sample_utils", make_sampler=lambda temp: {0.0: "greedy"}[temp])
module("mlx_lm.utils", load_model=load_model, load_tokenizer=lambda folder, options, eos_token_ids: Tokenizer())
runpy.run_path(path, run_name="__main__")
