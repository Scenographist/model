"""The shared cases of contracts/native-compute/vectors.v1.json. Runs with pytest or unittest."""

from __future__ import annotations

import base64
import io
import json
import unittest
from functools import partial
from pathlib import Path
from typing import Any

from scenographist_ml.protocol import (
    DTYPES,
    Frame,
    FrameReader,
    ProtocolError,
    Tensor,
    canonical,
    describe,
    encode_frame,
    layout,
    parse_json,
    read_control,
)
from scenographist_ml.protocol.contract import CONTRACT_TEXT

ROOT = Path(__file__).resolve().parents[3]
VECTORS: dict[str, Any] = json.loads((ROOT / "contracts/native-compute/vectors.v1.json").read_text("utf-8"))
KEY = bytes.fromhex(VECTORS["key"])


def code(run: Any) -> str | None:
    try:
        run()
    except ProtocolError as error:
        return error.code
    return None


def read_all(data: bytes) -> tuple[list[Frame], str | None]:
    reader, frames = FrameReader(io.BytesIO(data), KEY), []
    try:
        while (frame := reader.read()) is not None:
            frames.append(frame)
    except ProtocolError as error:
        return frames, error.code
    return frames, None


def write_all(frames: list[Frame]) -> bytes:
    return b"".join(bytes(p) for i, f in enumerate(frames) for p in encode_frame(f.control, f.tensors, KEY, i + 1))


class SharedVectors(unittest.TestCase):
    def test_the_contract_is_the_one_in_contracts(self) -> None:
        self.assertEqual(CONTRACT_TEXT, (ROOT / "contracts/native-compute/protocol.v1.json").read_text("utf-8"))

    def test_json_has_one_canonical_text_or_is_refused(self) -> None:
        for case in VECTORS["json"]:
            with self.subTest(case["name"]):
                if "base64" in case:
                    data = base64.b64decode(case["base64"])
                    self.assertEqual(code(lambda data=data: read_control("cancel", data)), case["code"])
                elif "code" in case:
                    self.assertEqual(code(lambda case=case: parse_json(case["text"])), case["code"])
                else:
                    self.assertEqual(canonical(parse_json(case["text"])), case["canonical"])

    def test_control_documents(self) -> None:
        for case in VECTORS["control"]:
            with self.subTest(case["name"]):
                text = case["text"]
                if "repeat" in case:
                    text = text.replace("<long>", case["repeat"][0] * case["repeat"][1])
                self.assertEqual(code(partial(read_control, case["kind"], text.encode())), case["code"])

    def test_frames_are_read_and_written_again_byte_for_byte(self) -> None:
        for case in VECTORS["frames"]:
            with self.subTest(case["name"]):
                data = base64.b64decode(case["base64"])
                frames, end = read_all(data)
                self.assertEqual([f.kind for f in frames], [f["kind"] for f in case["frames"]])
                self.assertEqual(end, case["code"])
                if end is None:
                    self.assertEqual(write_all(frames), data)

    def test_every_changed_bit_is_noticed(self) -> None:
        data = base64.b64decode(next(c for c in VECTORS["frames"] if c["name"] == "a request with two buffers")["base64"])
        for bit in range(len(data) * 8):
            changed = bytearray(data)
            changed[bit >> 3] ^= 1 << (bit & 7)
            self.assertIsNotNone(read_all(bytes(changed))[1], bit)


class Writer(unittest.TestCase):
    def test_a_shape_must_fit_its_data(self) -> None:
        self.assertEqual(code(lambda: describe([Tensor("x", "f32", (3,), b"1234")])), "BUFFER_MISMATCH")
        self.assertEqual(layout("f32", (2, 3, 4)), ([48, 16, 4], 96))
        self.assertIsNone(layout("u8", (2**40, 2)))
        self.assertEqual(len(DTYPES), 11)

    def test_values_without_a_canonical_text_are_refused(self) -> None:
        for value in (float("nan"), float("inf"), "\ud800", {1: 2}, {"a": object()}):
            self.assertEqual(code(lambda value=value: canonical(value)), "MALFORMED_JSON")

    def test_a_key_has_32_bytes(self) -> None:
        self.assertEqual(code(lambda: FrameReader(io.BytesIO(), b"short")), "BAD_KEY")


if __name__ == "__main__":
    unittest.main()
