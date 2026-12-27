"""Decoders for files that nobody has checked: greyscale samples of a PNG, lines and words of a PDF page.

Run them with `sandbox.read_isolated`, never directly on a file from outside.
"""

import io
import struct
import zlib
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

from ..errors import Refusal, need

MAX_SIDE = 8192
MAX_PIXELS = 24_000_000
MAX_PAGES = 50
MAX_MARKS = 5000
type Grey = NDArray[np.uint8]


def decode_png(data: bytes) -> Grey:
    """8-bit grey, RGB or RGBA without interlacing, as rows of grey samples. Refuses everything else a PNG can be."""
    need(data[:8] == b"\x89PNG\r\n\x1a\n", "IMAGE_REFUSED", "not a PNG")
    at, header, packed, ended = 8, b"", [], False
    while at + 12 <= len(data) and not ended:
        size = int.from_bytes(data[at : at + 4], "big")
        kind, body = data[at + 4 : at + 8], data[at + 8 : at + 8 + size]
        crc = data[at + 8 + size : at + 12 + size]
        need(len(crc) == 4 and zlib.crc32(kind + body) == int.from_bytes(crc, "big"), "IMAGE_REFUSED", "a damaged chunk")
        need((at == 8) == (kind == b"IHDR"), "IMAGE_REFUSED", "the header is not first")
        # A stored turn would change every coordinate, and text in a file is nothing to measure.
        need(kind not in (b"eXIf", b"acTL", b"tRNS"), "IMAGE_REFUSED", "turned, animated or transparent")
        if kind == b"IHDR":
            need(size == 13, "IMAGE_REFUSED", "header")
            header = body
        elif kind == b"IDAT":
            packed.append(body)
        elif kind == b"IEND":
            ended = True
        else:
            need(kind[0] & 0x20, "IMAGE_REFUSED", "a needed part is not supported")
        at += 12 + size
    need(ended and at == len(data) and packed, "IMAGE_REFUSED", "cut short, or something follows the image")
    width, height, depth, colour, method, filters, interlace = struct.unpack(">IIBBBBB", header)
    channels = {0: 1, 2: 3, 6: 4}.get(colour)
    need(channels and (depth, method, filters, interlace) == (8, 0, 0, 0), "IMAGE_REFUSED", "a kind of PNG that is not read")
    assert channels is not None  # noqa: S101 - for the type checker, checked above
    need(0 < width <= MAX_SIDE and 0 < height <= MAX_SIDE and width * height <= MAX_PIXELS, "IMAGE_TOO_LARGE", "pixels")
    stride = width * channels
    want = (stride + 1) * height
    unpack = zlib.decompressobj()
    try:
        raw = unpack.decompress(b"".join(packed), want + 1)
    except zlib.error as error:
        raise Refusal("IMAGE_REFUSED", "damaged samples") from error
    need(len(raw) == want and unpack.eof, "IMAGE_REFUSED", "more or fewer samples than the header says")
    rows = np.frombuffer(raw, np.uint8).reshape(height, stride + 1)
    need(int(rows[:, 0].max()) <= 4, "IMAGE_REFUSED", "an unknown filter")
    out = np.zeros((height, stride), np.uint8)
    above = np.zeros(stride, np.uint8)
    for y in range(height):
        above = out[y] = _unfilter(int(rows[y, 0]), rows[y, 1:], above, channels)
    pixels = out.reshape(height, width, channels).astype(np.float64)
    if channels == 4:
        need(bool((pixels[..., 3] == 255).all()), "IMAGE_REFUSED", "transparent")
    grey = pixels[..., 0] if channels == 1 else pixels[..., :3] @ np.array([0.299, 0.587, 0.114])
    return np.rint(grey).astype(np.uint8)


def _unfilter(kind: int, row: Grey, above: Grey, step: int) -> Grey:
    if kind == 0:
        return row
    if kind == 2:
        return row + above
    if kind == 1:
        return np.add.accumulate(row.reshape(-1, step), axis=0, dtype=np.uint8).reshape(-1)
    out, line, up = bytearray(len(row)), row.tolist(), above.tolist()
    for i, v in enumerate(line):
        a = out[i - step] if i >= step else 0
        b = up[i]
        if kind == 3:
            out[i] = (v + (a + b) // 2) & 255
            continue
        c = up[i - step] if i >= step else 0
        p = a + b - c
        pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
        out[i] = (v + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
    return np.frombuffer(bytes(out), np.uint8)


@dataclass(frozen=True, slots=True)
class Mark:
    """A straight line or a piece of text on a page, in points from the top left corner."""

    kind: str
    points: tuple[tuple[float, float], ...]
    text: str


@dataclass(frozen=True, slots=True)
class Page:
    width: float
    height: float
    marks: tuple[Mark, ...]


type Matrix = tuple[float, float, float, float, float, float]


def _times(m: Matrix, n: Matrix) -> Matrix:
    a, b, c, d, e, f = m
    p, q, r, s, t, u = n
    return a * p + b * r, a * q + b * s, c * p + d * r, c * q + d * s, e * p + f * r + t, e * q + f * s + u


def decode_pdf(data: bytes, page: int) -> Page:
    """Lines and words of one page. Curves, images, forms and fonts with their own encoding are not read."""
    from pypdf import PdfReader  # noqa: PLC0415 - only the isolated process needs it
    from pypdf.errors import PyPdfError  # noqa: PLC0415
    from pypdf.generic import ContentStream  # noqa: PLC0415

    need(data[:5] == b"%PDF-", "PDF_REFUSED", "not a PDF")
    try:
        reader = PdfReader(io.BytesIO(data), strict=True)
        need(not reader.is_encrypted, "PDF_REFUSED", "encrypted")
        need(0 <= page < len(reader.pages) <= MAX_PAGES, "PDF_REFUSED", "no such page, or too many")
        p = reader.pages[page]
        need(p.rotation == 0 and float(p.user_unit) == 1.0, "PDF_REFUSED", "a turned or rescaled page")
        x0, y0, x1, y1 = (float(v) for v in p.mediabox)
        content = p.get_contents()
        operations = [] if content is None else ContentStream(content, reader).operations
    except (PyPdfError, ValueError, KeyError, TypeError, AttributeError, RecursionError) as error:
        raise Refusal("PDF_REFUSED", "the page cannot be read") from error
    marks: list[Mark] = []
    ctm: Matrix = (1, 0, 0, 1, 0, 0)
    stack: list[Matrix] = []
    text: Matrix = ctm
    path: list[tuple[float, float]] = []
    lines: list[tuple[tuple[float, float], tuple[float, float]]] = []

    def on_page(x: float, y: float, m: Matrix) -> tuple[float, float]:
        return round(m[0] * x + m[2] * y + m[4] - x0, 6), round(y1 - (m[1] * x + m[3] * y + m[5]), 6)

    for operands, operator in operations:
        need(len(marks) <= MAX_MARKS and len(lines) <= MAX_MARKS and len(stack) <= 64, "PDF_REFUSED", "too much on one page")
        name = operator.decode("latin1") if isinstance(operator, bytes) else str(operator)
        try:
            n = [float(v) for v in operands] if name in ("cm", "m", "l", "Tm", "Td", "re") else []
        except (TypeError, ValueError) as error:
            raise Refusal("PDF_REFUSED", "an operand is no number") from error
        if name == "q":
            stack.append(ctm)
        elif name == "Q":
            ctm = stack.pop() if stack else ctm
        elif name == "cm" and len(n) == 6:
            ctm = _times((n[0], n[1], n[2], n[3], n[4], n[5]), ctm)
        elif name == "m" and len(n) == 2:
            path = [on_page(n[0], n[1], ctm)]
        elif name == "l" and len(n) == 2 and path:
            lines.append((path[-1], on_page(n[0], n[1], ctm)))
            path.append(lines[-1][1])
        elif name in ("S", "s", "B", "b"):
            marks += [Mark("segment", line, "") for line in lines]
            lines, path = [], []
        elif name in ("f", "f*", "F", "n"):
            lines, path = [], []
        elif name == "BT":
            text = (1, 0, 0, 1, 0, 0)
        elif name == "Tm" and len(n) == 6:
            text = (n[0], n[1], n[2], n[3], n[4], n[5])
        elif name == "Td" and len(n) == 2:
            text = _times((1, 0, 0, 1, n[0], n[1]), text)
        elif name == "Tj" and operands and isinstance(operands[0], str):
            marks.append(Mark("text", (on_page(0, 0, _times(text, ctm)),), str(operands[0])[:200]))
    return Page(x1 - x0, y1 - y0, tuple(marks))
