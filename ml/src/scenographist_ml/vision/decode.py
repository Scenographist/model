"""Decoders for files that nobody has checked: greyscale samples of a PNG, lines and words of a PDF page.

Run them with `sandbox.read_isolated`, never directly on a file from outside.
"""

import io
import math
import struct
import zlib
from dataclasses import dataclass
from typing import Any

import numpy as np
from numpy.typing import NDArray

from ..errors import Refusal, need

MAX_SIDE = 8192
MAX_PIXELS = 24_000_000
MAX_PAGES = 50
MAX_MARKS = 5000
#: Of one page: bytes of its operators once unpacked, and how many operators. A packed page can be a thousand times larger.
MAX_CONTENT = 8 * 1024 * 1024
MAX_OPERATORS = 200_000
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
    out = np.zeros((height, width), np.uint8)
    above = np.zeros(stride, np.uint8)
    for y in range(height):
        above = _unfilter(int(rows[y, 0]), rows[y, 1:], above, channels)
        # One row at a time, because all of them as real numbers would need many times the memory.
        out[y] = _grey(above.reshape(width, channels))
    return out


def _grey(row: Grey) -> Grey:
    if row.shape[1] == 1:
        return row[:, 0]
    need(row.shape[1] == 3 or bool((row[:, 3] == 255).all()), "IMAGE_REFUSED", "transparent")
    out: Grey = np.rint(row[:, :3] @ np.array([0.299, 0.587, 0.114])).astype(np.uint8)
    return out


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
type Point = tuple[float, float]
_ONE: Matrix = (1, 0, 0, 1, 0, 0)
#: Operators that change colour, stroke or bookkeeping, and never where something is.
_HARMLESS = frozenset("w J j M d ri i g G rg RG k K cs CS sc SC scn SCN BMC EMC MP DP BX EX Tc Tw Tz".split())
_COUNT = {"cm": 6, "m": 2, "l": 2, "c": 6, "v": 4, "y": 4, "re": 4, "Tm": 6, "Td": 2, "TD": 2, "TL": 1, "Tr": 1, "Ts": 1}


def _times(m: Matrix, n: Matrix) -> Matrix:
    a, b, c, d, e, f = m
    p, q, r, s, t, u = n
    return a * p + b * r, a * q + b * s, c * p + d * r, c * q + d * s, e * p + f * r + t, e * q + f * s + u


def _refuse(why: str) -> Refusal:
    return Refusal("PDF_REFUSED", why)


class _Reader:
    """Follows every operator of a page, or refuses the page. One that is skipped would move whatever comes after it."""

    def __init__(self, box: tuple[float, float, float, float], fonts: set[str], states: set[str]) -> None:
        self.box, self.fonts, self.states = box, fonts, states
        self.marks: list[Mark] = []
        self.ctm = _ONE
        self.stack: list[tuple[Matrix, float, str | None]] = []
        self.lines: list[tuple[Point, Point]] = []
        self.start: Point | None = None
        self.at: Point | None = None
        self.clip = self.curved = False
        self.line_matrix = _ONE
        self.leading = 0.0
        self.font: str | None = None
        #: True while a second piece of text would continue where the last one ended.
        self.going_on = False

    def place(self, x: float, y: float, m: Matrix) -> Point:
        x0, _, _, y1 = self.box
        return round(m[0] * x + m[2] * y + m[4] - x0, 6), round(y1 - (m[1] * x + m[3] * y + m[5]), 6)

    def step(self, name: str, operands: list[Any]) -> None:
        need(len(self.marks) + len(self.lines) <= MAX_MARKS and len(self.stack) <= 64, "PDF_REFUSED", "too much on one page")
        n: list[float] = []
        if name in _COUNT:
            try:
                n = [float(v) for v in operands]
            except (TypeError, ValueError) as error:
                raise _refuse("an operand is no number") from error
            need(len(n) == _COUNT[name] and all(math.isfinite(v) for v in n), "PDF_REFUSED", f"the operands of {name}")
        if name in _HARMLESS:
            # A pattern has a name instead of numbers, and it can paint nothing at all.
            need(name not in ("scn", "SCN") or not any(isinstance(v, str) for v in operands), "PDF_REFUSED", "a pattern")
            return
        if name == "gs":
            need(operands and str(operands[0]) in self.states, "PDF_REFUSED", "a state that can hide or change what is drawn")
            return
        if name in ("q", "Q", "cm"):
            self.state(name, n)
        elif name in ("m", "l", "c", "v", "y", "h", "re"):
            self.path(name, n)
        elif name in ("S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "n", "W", "W*"):
            self.paint(name)
        elif name in ("BT", "ET", "Tm", "Td", "TD", "T*", "TL", "Tr", "Ts", "Tf"):
            self.move_text(name, operands, n)
        elif name in ("Tj", "TJ", "'", '"'):
            self.show(name, operands)
        elif name == "BDC" and operands and str(operands[0]) != "/OC":
            return
        else:
            # Among them forms, images and layers that can be hidden: each may hold a dimension that disagrees.
            raise _refuse(f"{name[:8]!r} is not read")

    def state(self, name: str, n: list[float]) -> None:
        if name == "q":
            self.stack.append((self.ctm, self.leading, self.font))
        elif name == "Q":
            need(self.stack, "PDF_REFUSED", "a state is restored that was never saved")
            self.ctm, self.leading, self.font = self.stack.pop()
        else:
            self.ctm = _times((n[0], n[1], n[2], n[3], n[4], n[5]), self.ctm)

    def path(self, name: str, n: list[float]) -> None:
        if name == "re":
            x, y, w, h = n
            corners = [self.place(a, b, self.ctm) for a, b in ((x, y), (x + w, y), (x + w, y + h), (x, y + h))]
            self.lines += [(corners[i], corners[(i + 1) % 4]) for i in range(4)]
            self.start = self.at = corners[0]
            return
        if name == "m":
            self.start = self.at = self.place(n[0], n[1], self.ctm)
            return
        if self.at is None or self.start is None:
            raise _refuse("a path without a start")
        if name == "h":
            self.close()
            return
        to = self.place(n[-2], n[-1], self.ctm)
        if name == "l":
            self.lines.append((self.at, to))
        else:
            # A curve isn't reported, so it must not look like a line. What follows it starts at its end.
            points = [self.place(n[i], n[i + 1], self.ctm) for i in range(0, len(n), 2)]
            need(not _flat([self.at, *points]), "PDF_REFUSED", "a curve that looks like a line")
            self.curved = True
        self.at = to

    def close(self) -> None:
        if self.at and self.start and self.at != self.start:
            self.lines.append((self.at, self.start))
        self.at = self.start

    def paint(self, name: str) -> None:
        if name in ("W", "W*"):
            self.clip = True
            return
        # A filled area can be a thick line, and it can cover what was drawn before it.
        need(name in ("S", "s", "n"), "PDF_REFUSED", "a filled area")
        if name == "s":
            self.close()
        if self.clip:
            self.check_clip()
        if name != "n":
            self.marks += [Mark("segment", line, "") for line in self.lines]
        self.lines, self.start, self.at, self.clip, self.curved = [], None, None, False, False

    def check_clip(self) -> None:
        """A clip that hides nothing is fine. Behind any other one, a line may look shorter than it is written."""
        x0, y0, x1, y1 = self.box
        xs, ys = {p[0] for line in self.lines for p in line}, {p[1] for line in self.lines for p in line}
        # Four different sides, each along an axis, are the outline of one rectangle.
        sides = {frozenset(line) for line in self.lines}
        along = all(a != b and (a[0] == b[0] or a[1] == b[1]) for a, b in self.lines)
        whole = not self.curved and len(self.lines) == len(sides) == 4 and along and len(xs) == len(ys) == 2
        need(whole and min(xs) <= 0 and min(ys) <= 0 and max(xs) >= x1 - x0 and max(ys) >= y1 - y0, "PDF_REFUSED", "part of the page is hidden")

    def move_text(self, name: str, operands: list[Any], n: list[float]) -> None:
        if name == "Tf":
            self.font = str(operands[0]) if operands else None
            return
        if name == "TL":
            self.leading = n[0]
            return
        if name in ("Tr", "Ts"):
            need(n[0] == 0, "PDF_REFUSED", "invisible, outlined or shifted text")
            return
        self.going_on = False
        if name in ("BT", "ET"):
            self.line_matrix = _ONE
        elif name == "Tm":
            self.line_matrix = (n[0], n[1], n[2], n[3], n[4], n[5])
        else:
            if name == "TD":
                self.leading = -n[1]
            x, y = (0.0, -self.leading) if name == "T*" else (n[0], n[1])
            self.line_matrix = _times((1, 0, 0, 1, x, y), self.line_matrix)

    def show(self, name: str, operands: list[Any]) -> None:
        need(self.font in self.fonts, "PDF_REFUSED", "a font with letters of its own")
        need(operands, "PDF_REFUSED", "no text to show")
        if name in ("'", '"'):
            self.move_text("T*", [], [])
        parts = operands[-1] if name == "TJ" else [operands[-1]]
        need(isinstance(parts, list), "PDF_REFUSED", "no text to show")
        text = ""
        for part in parts:
            if isinstance(part, str):
                text += str(part)
            elif isinstance(part, int | float):
                # A wide gap is how many programs write a space.
                text += " " if part <= -200 else ""
            else:
                raise _refuse("text that is not letters")
        if self.going_on and self.marks and self.marks[-1].kind == "text":
            last = self.marks.pop()
            self.marks.append(Mark("text", last.points, (last.text + text)[:200]))
        else:
            self.marks.append(Mark("text", (self.place(0, 0, _times(self.line_matrix, self.ctm)),), text[:200]))
        self.going_on = True


def _flat(points: list[Point]) -> bool:
    """Whether four points of a curve lie within a strip that is 20 times as long as wide."""
    a, b = max(((p, q) for p in points for q in points), key=lambda pair: math.dist(*pair))
    long = math.dist(a, b)
    return long == 0 or max(abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) for p in points) / long <= long / 20


#: Entries of a graphics state that move and hide nothing, and the values of others that switch nothing on.
_CALM = frozenset("/Type /LW /LC /LJ /ML /D /RI /OP /op /OPM /SA /FL /SM /AIS /TK".split())
_OFF = {"/CA": (1,), "/ca": (1,), "/BM": ("/Normal", "/Compatible"), "/SMask": ("/None",)}


def _resources(page: Any, kind: str) -> Any:
    """Named things of one kind that the page may use. A page need not have any."""
    found: Any = page
    for key in ("/Resources", kind):
        found = found.get(key)
        if found is None:
            return {}
        found = found.get_object()
    return found


def _calm_states(page: Any) -> set[str]:
    out = set()
    for name, reference in _resources(page, "/ExtGState").items():
        state = reference.get_object()
        if all(k in _CALM or (k in _OFF and state[k] in _OFF[k]) for k in state):
            out.add(str(name))
    return out


def _plain_fonts(page: Any) -> set[str]:
    """Names of fonts whose codes are ordinary letters. The others could show a 9 where the file says 4."""
    out = set()
    for name, reference in _resources(page, "/Font").items():
        font = reference.get_object()
        encoding = font.get("/Encoding", "/StandardEncoding")
        ordinary = isinstance(encoding, str) and encoding in ("/StandardEncoding", "/WinAnsiEncoding", "/MacRomanEncoding")
        if font.get("/Subtype") in ("/Type1", "/TrueType") and ordinary:
            out.add(str(name))
    return out


def decode_pdf(data: bytes, page: int) -> Page:
    """Straight lines and words of one page. Refuses a page with something that it cannot follow."""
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
        need(p.cropbox == p.mediabox, "PDF_REFUSED", "part of the page is hidden")
        need("/Annots" not in p, "PDF_REFUSED", "notes on the page are not read")
        x0, y0, x1, y1 = (float(v) for v in p.mediabox)
        follow = _Reader((x0, y0, x1, y1), _plain_fonts(p), _calm_states(p))
        content = p.get_contents()
        need(content is None or len(content.get_data()) <= MAX_CONTENT, "PDF_REFUSED", "too much on one page")
        operations = [] if content is None else ContentStream(content, reader).operations
        need(len(operations) <= MAX_OPERATORS, "PDF_REFUSED", "too much on one page")
        for operands, operator in operations:
            name = operator.decode("latin1") if isinstance(operator, bytes) else str(operator)
            follow.step(name, operands if isinstance(operands, list) else [operands])
    except (PyPdfError, ValueError, KeyError, TypeError, AttributeError, IndexError, RecursionError) as error:
        raise _refuse("the page cannot be read") from error
    return Page(x1 - x0, y1 - y0, tuple(follow.marks))
