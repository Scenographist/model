"""The internal protocol between the control plane and a compute process.

Standard library only. The contract is ``contracts/native-compute``; the copy of
``protocol.v1.json`` beside this file must hold the same bytes, and a test checks
it. TypeScript and Rust run the same vectors.
"""

from .canonical import canonical, parse_json
from .contract import DTYPES, LIMITS, PROTOCOL, ProtocolError, check_buffers, layout, read_control
from .frame import KEY_BYTES, Frame, FrameReader, Tensor, describe, encode_frame
from .serve import Answer, Failure, Job, Worker, serve

__all__ = [
    "DTYPES",
    "KEY_BYTES",
    "LIMITS",
    "PROTOCOL",
    "Answer",
    "Failure",
    "Frame",
    "FrameReader",
    "Job",
    "ProtocolError",
    "Tensor",
    "Worker",
    "canonical",
    "check_buffers",
    "describe",
    "encode_frame",
    "layout",
    "parse_json",
    "read_control",
    "serve",
]
