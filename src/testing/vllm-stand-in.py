"""Runs the real vLLM starter over a made-up `vllm` and `torch`, on any system.

It speaks the HTTP of vLLM and holds no model: a token is a word, and the answer
comes from the request. argv: starter, mode, then the arguments of the starter.
"""

import importlib.metadata
import json
import os
import platform
import runpy
import socketserver
import sys
import threading
import time
import types
from http.server import BaseHTTPRequestHandler

path, mode = sys.argv[1:3]
sys.argv = [path, *sys.argv[3:]]
lock, active, most = threading.Lock(), 0, 0
SEEN = []


def options():
    args, found = sys.argv[1:], {}
    assert args[0] == "serve" and not args[1].startswith("-"), args
    rest = args[2:]
    while rest:
        name = rest.pop(0)
        assert name.startswith("--") and name not in found, name
        found[name] = rest.pop(0) if rest and not rest[0].startswith("--") else True
    # As vLLM does in validate_parsed_serve_args.
    assert not ("--enable-per-request-metrics" in found and "--disable-log-stats" in found), "these timings need the statistics"
    return found


def main():
    flags = options()
    name, context = flags["--served-model-name"], int(flags["--max-model-len"])
    limit = int(flags["--max-num-queued-reqs"])

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):
            pass

        def send(self, value, status=200):
            body = json.dumps(value).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == "/version":
                return self.send({"version": "0.35.0" if mode == "old-server" else "0.36.0"})
            if self.path == "/v1/models":
                card = {"id": name, "object": "model", "root": sys.argv[2], "parent": None, "max_model_len": context // 2 if mode == "short" else context}
                return self.send({"object": "list", "data": [card, {**card, "id": "adapter"}] if mode == "adapter" else [card]})
            self.send({"error": {"message": "no", "type": "NotFoundError", "code": 404}}, 404)

        def do_POST(self):
            global active, most
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            prompt = body["messages"][0]["content"]
            if self.path == "/tokenize":
                n = len(prompt.split())
                return self.send({"count": n, "max_model_len": context, "tokens": list(range(n))})
            if mode == "crash":
                os._exit(1)
            if mode == "redirect":
                self.send_response(307)
                self.send_header("location", "http://192.0.2.1/")
                self.send_header("content-length", "0")
                return self.end_headers()
            with lock:
                if active >= limit or mode == "full":
                    return self.send({"error": {"message": "queue", "type": "ServiceUnavailableError", "code": 503}}, 503)
                active += 1
                most = max(most, active)
            try:
                self.answer(body, prompt)
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                with lock:
                    active -= 1

        def answer(self, body, prompt):
            self.close_connection = True
            self.send_response(200)
            self.send_header("content-type", "text/event-stream; charset=utf-8")
            self.send_header("connection", "close")
            self.end_headers()
            ident = "chatcmpl-other" if mode == "id" else f"chatcmpl-{body['request_id']}"

            def event(value):
                self.wfile.write(f"data: {json.dumps(value)}\n\n".encode())
                self.wfile.flush()

            def part(choices, **more):
                event({"id": ident, "object": "chat.completion.chunk", "created": 0, "model": name, "choices": choices, **more})

            def one(delta, reason=None):
                part([{"index": 0, "delta": delta, "logprobs": None, "finish_reason": reason}])

            one({"role": "assistant", "content": ""})
            if mode == "error":
                event({"error": {"message": "CUDA out of memory: secret", "type": "InternalServerError", "code": 500}})
                self.wfile.write(b"data: [DONE]\n\n")
                return
            while prompt == "forever":
                time.sleep(0.2)  # vLLM too needs a moment to notice that a client has gone
                one({"content": "w "})
            if prompt.startswith("together"):
                time.sleep(0.4)
            schema = body.get("response_format", {}).get("json_schema", {}).get("schema")
            text = '{"answer":"stand-in"}' if schema and mode != "invalid" else {"most": str(most), "salt": body["cache_salt"], "env": json.dumps(sorted(os.environ))}.get(prompt, "stand-in answer")
            for i in range(0, len(text), 5):
                one({"content": text[i : i + 5]})
            one({"content": ""}, "stop")
            counts = {"prompt_tokens": len(prompt.split()), "completion_tokens": 2, "total_tokens": len(prompt.split()) + 2, "prompt_tokens_details": {"cached_tokens": 3 if mode == "cached" else 0}}
            part([], usage=counts, metrics={"time_to_first_token_ms": 1.5, "generation_time_ms": 2.5, "queue_time_ms": 0.5, "mean_itl_ms": 1.0, "tokens_per_second": 9.0})
            self.wfile.write(b"data: [DONE]\n\n")

    class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
        daemon_threads = True
        request_queue_size = 64

    if mode == "oom-start":
        raise RuntimeError("CUDA out of memory")
    Server(flags["--uds"], Handler).serve_forever()


def module(name, **values):
    m = sys.modules[name] = types.ModuleType(name)
    vars(m).update(values)


platform.system, platform.machine = (lambda: "Linux"), (lambda: "x86_64")
importlib.metadata.version = {"vllm": "0.1.0" if mode == "version" else "0.36.0", "torch": "2.14.0"}.__getitem__
module("torch", version=types.SimpleNamespace(cuda="12.8" if mode == "cuda" else "13.0"), cuda=types.SimpleNamespace(device_count=lambda: 2 if mode == "cards" else 1))
for package in ("vllm", "vllm.entrypoints", "vllm.entrypoints.cli"):
    module(package)
module("vllm.entrypoints.cli.main", main=main)
runpy.run_path(path, run_name="__main__")
