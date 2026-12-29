"""PyTorch on the CPU behind the internal channel, for scripts/native-bench.ts. The right answers are not known here."""

import json

import torch
from torch.nn.functional import scaled_dot_product_attention

from scenographist_ml.protocol import Answer, Job, Tensor, Worker, serve


def read(job: Job, name: str, dtype: torch.dtype) -> torch.Tensor:
    t = job.tensors[name]
    return torch.frombuffer(bytearray(t.data), dtype=dtype).reshape(tuple(t.shape))


def write(name: str, x: torch.Tensor) -> Answer:
    text = json.dumps({"torch": torch.__version__, "threads": torch.get_num_threads()})
    return Answer(text, [Tensor(name, "f64" if x.dtype == torch.float64 else "f32", tuple(x.shape), x.numpy().tobytes())])


def attend(job: Job) -> Answer:
    values, lengths = read(job, "values", torch.float32), read(job, "lengths", torch.int32)
    rows, length, width = values.shape
    seen = torch.arange(length)[None, :] < lengths[:, None]
    with torch.inference_mode():
        got = scaled_dot_product_attention(torch.zeros(rows, 1, width), values, values, attn_mask=seen[:, None, :])
    return write("mean", got[:, 0])


def gradient(job: Job) -> Answer:
    x, y = read(job, "x", torch.float64), read(job, "y", torch.float64)
    w = torch.zeros(x.shape[1], dtype=torch.float64, requires_grad=True)
    ((x @ w - y) ** 2).mean().backward()
    assert w.grad is not None
    return write("gradient", w.grad)


if __name__ == "__main__":
    # A build tag comes after a plus, which the contract does not allow in a version.
    serve(Worker("bench-tensors", str(torch.__version__).replace("+", "-"), "bench", "computed", {("tensor.attend", 1): attend, ("tensor.gradient", 1): gradient}))
