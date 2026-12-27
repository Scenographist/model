"""One model on MLX, behind a private Unix socket.

The supervisor in src/runtime/supervisor starts this file as a confined process
of its own and is its only client. The protocol is sceno.model.worker/v1 in
src/runtime/backends/worker/backend.ts. Importing this file needs nothing but
the standard library, on every system; MLX is imported only to load a model.

    mlx_backend.py --probe                        what this machine offers, as JSON
    mlx_backend.py <socket> <model folder> <settings as JSON>

The files were hashed and compared with a signed grant before this process
existed. It downloads nothing and runs no code from the model folder.
"""

from __future__ import annotations

import hashlib
import importlib.metadata
import json
import os
import platform
import queue
import select
import sys
import threading
import time
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import ThreadingMixIn, UnixStreamServer
from typing import Any

PROTOCOL = "sceno.model.worker/v1"
RUNTIME = "mlx-lm"
MAX_REQUEST_BYTES = 8 * 1024 * 1024
PREFILL_STEP = 512  # a request can be cancelled between two steps
Json = dict[str, Any]
REQUEST: Json = {
    "schema": str, "id": str, "prompt": str, "maxOutputTokens": int, "seed": int,
    "temperature": int, "stop": list, "outputSchema": (dict, type(None)),
}  # fmt: skip


class Refused(Exception):
    """A failure with one of the names that the protocol knows."""

    def __init__(self, failure: str) -> None:
        super().__init__(failure)
        self.failure = failure


class Cancelled(Exception):
    """The client has gone."""


def capability() -> Json:
    """What can be said about this machine without loading anything. MLX exists for other systems too, but only Apple silicon is supported here."""
    system, machine = platform.system(), platform.machine()
    found: Json = {
        "schema": "sceno.model.mlx-capability/v1", "available": False, "reason": None, "system": system, "machine": machine,
        "versions": {}, "workingSetBytes": None, "memoryBytes": None,
    }  # fmt: skip
    if system != "Darwin" or machine != "arm64":
        return {**found, "reason": f"MLX is supported here only on macOS with Apple silicon; this is {system} on {machine}"}
    for name in ("mlx", "mlx-lm"):
        try:
            found["versions"][name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            return {**found, "reason": f"{name} is not installed"}
    try:
        import mlx.core as mx  # noqa: PLC0415 - it exists only on a Mac

        if not mx.metal.is_available():
            return {**found, "reason": "MLX finds no Metal device"}
        info = mx.device_info()
        found["workingSetBytes"] = int(info["max_recommended_working_set_size"])
        found["memoryBytes"] = int(info["memory_size"])
    except Exception:  # a broken installation is reported and not raised
        return {**found, "reason": "MLX does not start"}
    return {**found, "available": True}


def failure_of(error: BaseException) -> str:
    if isinstance(error, Refused):
        return error.failure
    text = str(error).lower()
    # MLX reports lack of memory as an ordinary RuntimeError.
    if isinstance(error, MemoryError) or "insufficient memory" in text or "unable to allocate" in text or "maximum allowed buffer size" in text:
        return "OUT_OF_MEMORY"
    return "PROTOCOL_ERROR"


def milliseconds(start: float, end: float) -> float:
    return round((end - start) * 1000, 3)


class StopAt:
    """Passes text on and holds back what could be the start of a stop text."""

    def __init__(self, stops: list[str]) -> None:
        self.stops, self.held, self.hit = stops, "", False

    def add(self, text: str) -> str:
        self.held += text
        found = [i for i in (self.held.find(s) for s in self.stops) if i >= 0]
        if found:
            self.hit = True
            out, self.held = self.held[: min(found)], ""
            return out
        keep = max((n for s in self.stops for n in range(1, len(s)) if self.held.endswith(s[:n])), default=0)
        cut = len(self.held) - keep
        out, self.held = self.held[:cut], self.held[cut:]
        return out

    def rest(self) -> str:
        out, self.held = self.held, ""
        return out


class Engine:
    """The model. Every call after `__init__` comes from one thread, because MLX keeps its streams by thread."""

    def __init__(self, folder: Path, settings: Json) -> None:
        found = capability()
        if not found["available"]:
            raise Refused("HARDWARE_UNSUPPORTED")
        if found["versions"]["mlx-lm"] != settings["version"]:
            raise Refused("ARTIFACT_REFUSED")
        if settings["memoryBytes"] > found["workingSetBytes"]:
            raise Refused("OUT_OF_MEMORY")
        # Here and not above, because they exist only on a Mac.
        import mlx.core as mx  # noqa: PLC0415
        from mlx_lm.generate import stream_generate  # noqa: PLC0415
        from mlx_lm.models.cache import KVCache, make_prompt_cache  # noqa: PLC0415
        from mlx_lm.sample_utils import make_sampler  # noqa: PLC0415
        from mlx_lm.utils import load_model, load_tokenizer  # noqa: PLC0415

        self._mx, self._stream, self._make_cache, self._sampler = mx, stream_generate, make_prompt_cache, make_sampler(temp=0.0)
        mx.set_memory_limit(settings["memoryBytes"])
        mx.set_cache_limit(min(settings["memoryBytes"] // 8, 512 * 1024 * 1024))
        self._model, config = load_model(folder, trust_remote_code=False)
        self._tokenizer = load_tokenizer(folder, {"trust_remote_code": False, "local_files_only": True}, eos_token_ids=config.get("eos_token_id"))
        # What will be used, not what the folder says.
        template = self._tokenizer.chat_template
        if not isinstance(template, str) or hashlib.sha256(template.encode()).hexdigest() != settings["identity"]["chatTemplateDigest"]:
            raise Refused("ARTIFACT_REFUSED")
        # Another kind of cache forgets tokens or needs other arithmetic.
        if any(type(c) is not KVCache for c in make_prompt_cache(self._model)):
            raise Refused("HARDWARE_UNSUPPORTED")

    def tokens(self, prompt: str) -> list[int]:
        messages = [{"role": "user", "content": prompt}]
        return list(self._tokenizer.apply_chat_template(messages, add_generation_prompt=True, tokenize=True, return_dict=False))

    def generate(self, request: Json, emit: Callable[[str], None], check: Callable[[], None]) -> Json:
        mx, started = self._mx, time.perf_counter()
        prompt, stop = self.tokens(request["prompt"]), StopAt(request["stop"])
        mx.random.seed(request["seed"])
        mx.reset_peak_memory()
        first, made, reason, read = None, 0, "length", time.perf_counter()
        # A new cache for every request: nothing of an earlier prompt can be in it.
        parts = self._stream(
            self._model, self._tokenizer, prompt, max_tokens=request["maxOutputTokens"], sampler=self._sampler,
            prompt_cache=self._make_cache(self._model), prefill_step_size=PREFILL_STEP, prompt_progress_callback=lambda *_: check(),
        )  # fmt: skip
        try:
            for part in parts:
                check()
                first = first if first is not None else time.perf_counter()
                made = part.generation_tokens
                text = stop.add(part.text)
                if text:
                    emit(text)
                if stop.hit:
                    reason = "stop"
                    break
                if part.finish_reason is not None:
                    reason = part.finish_reason
        finally:
            parts.close()
            mx.clear_cache()
        if not stop.hit and (rest := stop.rest()):
            emit(rest)
        now = time.perf_counter()
        first = first if first is not None else now
        # The first token is seen only when the prompt has been read, so prefill includes making it.
        timing = {
            "firstTokenMs": milliseconds(started, first), "prefillMs": milliseconds(read, first), "decodeMs": milliseconds(first, now),
            "peakBytes": int(mx.get_peak_memory()),
        }  # fmt: skip
        return {"stopReason": reason, "usage": {"inputTokens": len(prompt), "outputTokens": made}, "timing": timing}


class Worker:
    """What the connections share. Work for the model goes to the main thread through one queue."""

    def __init__(self, settings: Json) -> None:
        self.settings, self.state = settings, "loading"
        self.failure: str | None = None
        self.jobs: queue.Queue[tuple[Callable[[Engine], None], threading.Event]] = queue.Queue(maxsize=4)
        self.active, self.lock = 0, threading.Lock()

    def identity(self) -> Json:
        return {
            "schema": PROTOCOL, "runtime": {"name": RUNTIME, "version": self.settings["version"]}, "identity": self.settings["identity"],
            # MLX-LM has nothing that forces an answer into a schema. The gateway checks it.
            "capabilities": {"structuredOutput": False, "images": False, "kvBytesPerToken": self.settings["kvBytesPerToken"]},
        }  # fmt: skip

    def run(self, engine: Engine) -> None:
        """The main thread, for good."""
        while True:
            job, done = self.jobs.get()
            try:
                job(engine)
            except Cancelled:
                pass
            finally:
                with self.lock:
                    self.active -= 1
                done.set()

    def submit(self, job: Callable[[Engine], None]) -> None:
        with self.lock:
            # One answer at a time: the client waits until the last one has ended.
            if self.active:
                raise Refused("REQUEST_TOO_LARGE")
            self.active += 1
        done = threading.Event()
        self.jobs.put((job, done))
        done.wait()


def checked_request(raw: bytes, shape: Json) -> Json:
    def once(pairs: list[tuple[str, Any]]) -> Json:
        if len({k for k, _ in pairs}) != len(pairs):
            raise ValueError("a name is there twice")
        return dict(pairs)

    value = json.loads(raw.decode("utf-8"), object_pairs_hook=once)
    if not isinstance(value, dict) or set(value) != set(shape) or value["schema"] != PROTOCOL:
        raise ValueError("wrong shape")
    if any(not isinstance(value[k], t) or (t is int and isinstance(value[k], bool)) for k, t in shape.items()) or len(value["id"]) != 36:
        raise ValueError("wrong type")
    if "stop" in shape:
        numbers = value["temperature"] == 0 and value["maxOutputTokens"] >= 1 and 0 <= value["seed"] < 2**32
        if not numbers or len(value["stop"]) > 8 or any(not isinstance(s, str) or not s for s in value["stop"]):
            raise ValueError("out of range")
    return value


def handler(worker: Worker) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        timeout = 30

        def log_message(self, *_: object) -> None:  # a request line is nobody's business
            pass

        def address_string(self) -> str:
            return "local"

        def reply(self, value: Json, status: int = 200) -> None:
            body = json.dumps(value).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(body)
            self.close_connection = True

        def do_GET(self) -> None:
            if self.path == "/v1/health":
                self.reply({"schema": PROTOCOL, "state": worker.state, "failure": worker.failure})
            elif self.path == "/v1/identity" and worker.state == "ready":
                self.reply(worker.identity())
            elif self.path == "/v1/idle":
                self.reply({"schema": PROTOCOL, "active": worker.active})
            else:
                self.reply({"error": "not here"}, 404 if worker.state == "ready" else 503)

        def do_POST(self) -> None:
            shape = {"/v1/count": {k: REQUEST[k] for k in ("schema", "id", "prompt")}, "/v1/generate": REQUEST}.get(self.path)
            if shape is None or worker.state != "ready":
                return self.reply({"error": "not here"}, 404 if shape is None else 503)
            size = self.headers.get("Content-Length", "")
            if not size.isascii() or not size.isdigit() or int(size) > MAX_REQUEST_BYTES or "Transfer-Encoding" in self.headers:
                return self.reply({"error": "size"}, 413)
            try:
                request = checked_request(self.rfile.read(int(size)), shape)
            except (ValueError, RecursionError):
                return self.reply({"error": "request"}, 400)
            return self.count(request) if self.path == "/v1/count" else self.generate(request)

        def count(self, request: Json) -> None:
            answer: Json = {}

            def job(engine: Engine) -> None:
                try:
                    answer.update(schema=PROTOCOL, id=request["id"], inputTokens=len(engine.tokens(request["prompt"])))
                except Exception:  # noqa: S110 - the text of an error can hold the prompt
                    pass

            try:
                worker.submit(job)
            except Refused:
                return self.reply({"error": "busy"}, 503)
            return self.reply(answer) if answer else self.reply({"error": "count"}, 500)

        def gone(self) -> bool:
            """The client sends nothing after its request, so anything to read is the end."""
            return bool(select.select([self.connection], [], [], 0)[0])

        def generate(self, request: Json) -> None:
            n = 0

            def event(kind: str, **fields: Any) -> None:
                nonlocal n
                try:
                    self.wfile.write(f"data: {json.dumps({'id': request['id'], 'n': n, 'type': kind, **fields})}\n\n".encode())
                except OSError as error:
                    raise Cancelled from error
                n += 1

            def check() -> None:
                if self.gone():
                    raise Cancelled

            def job(engine: Engine) -> None:
                try:
                    end = engine.generate(request, lambda text: event("text", text=text), check)
                except Cancelled:
                    raise
                except Exception as error:  # only the name of the failure leaves
                    event("failed", failure=failure_of(error))
                else:
                    event("end", **end)

            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            try:
                worker.submit(job)
            except Refused as error:
                event("failed", failure=error.failure)
            try:
                self.wfile.write(b"data: [DONE]\n\n")
            except OSError:
                pass

    return Handler


class Server(ThreadingMixIn, UnixStreamServer):
    daemon_threads = True
    request_queue_size = 8

    def get_request(self) -> tuple[Any, Any]:
        connection, _ = super().get_request()
        return connection, ("local", 0)

    def handle_error(self, *_: object) -> None:  # a traceback can hold a prompt
        pass


def serve(address: str, folder: str, text: str) -> None:
    settings = json.loads(text)
    for name in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "DO_NOT_TRACK"):
        os.environ[name] = "1"
    worker = Worker(settings)
    server = Server(address, handler(worker))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        engine = Engine(Path(folder), settings)
    except BaseException as error:  # the reason is told on the socket, and the supervisor ends the process
        known = error.failure if isinstance(error, Refused) else failure_of(error)
        worker.failure, worker.state = known, "failed"
        threading.Event().wait()
        return
    worker.state = "ready"
    worker.run(engine)


if __name__ == "__main__":
    if sys.argv[1:] == ["--probe"]:
        print(json.dumps(capability()))
    elif len(sys.argv) == 4:
        serve(*sys.argv[1:])
    else:
        sys.exit("usage: mlx_backend.py --probe | <socket> <model folder> <settings>")
