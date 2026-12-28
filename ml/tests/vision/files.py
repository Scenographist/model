"""Drawings made here, byte by byte, so that nobody else's file is in the repository."""

import struct
import zlib

import numpy as np
from numpy.typing import NDArray

type Grey = NDArray[np.uint8]


def chunk(kind: bytes, body: bytes) -> bytes:
    return len(body).to_bytes(4, "big") + kind + body + zlib.crc32(kind + body).to_bytes(4, "big")


def png(pixels: Grey, *, filters: int = 0, more: bytes = b"", size: tuple[int, int] | None = None, interlace: int = 0) -> bytes:
    """A PNG written after the specification, with every row using one filter."""
    rows = pixels.reshape(pixels.shape[0], -1).astype(np.int64)
    step = 1 if pixels.ndim == 2 else pixels.shape[2]
    out = bytearray()
    for y, row in enumerate(rows):
        up = rows[y - 1] if y else np.zeros_like(row)
        left, corner = np.zeros_like(row), np.zeros_like(row)
        left[step:], corner[step:] = row[:-step], up[:-step]
        p = left + up - corner
        da, db, dc = abs(p - left), abs(p - up), abs(p - corner)
        paeth = np.where((da <= db) & (da <= dc), left, np.where(db <= dc, up, corner))
        guess = (np.zeros_like(row), left, up, (left + up) // 2, paeth)[filters]
        out += bytes([filters]) + ((row - guess) % 256).astype(np.uint8).tobytes()
    height, width = size or pixels.shape[:2]
    header = struct.pack(">IIBBBBB", width, height, 8, {1: 0, 3: 2, 4: 6}[step], 0, 0, interlace)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + more + chunk(b"IDAT", zlib.compress(bytes(out))) + chunk(b"IEND", b"")


def drawing() -> Grey:
    """White, with a line of 200, one of 150 and one of 100 pixels, each three pixels thick."""
    image = np.full((120, 260), 255, np.uint8)
    for y, length in ((10, 200), (40, 150), (80, 100)):
        image[y : y + 3, 20 : 20 + length] = 0
    return image


def pdf(*pages: str, extra: str = "", states: str = "") -> bytes:
    """Pages of 400 by 300 points with these drawing operators."""
    kids = " ".join(f"{4 + 2 * i} 0 R" for i in range(len(pages)))
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>",
               "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]  # fmt: skip
    for i, content in enumerate(pages):
        objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] {extra} "
                       f"/Resources << {states}/Font << /F1 3 0 R >> >> /Contents {5 + 2 * i} 0 R >>")  # fmt: skip
        objects.append(f"<< /Length {len(content)} >>\nstream\n{content}\nendstream")
    out, offsets = b"%PDF-1.4\n", []
    for n, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{n} 0 obj\n{body}\nendobj\n".encode()
    table = "".join(f"{o:010d} 00000 n \n" for o in offsets)
    head = f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n{table}trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
    return out + f"{head}startxref\n{len(out)}\n%%EOF\n".encode()


def line(x1: float, y1: float, x2: float, y2: float) -> str:
    return f"{x1} {y1} m {x2} {y2} l S\n"


def words(x: float, y: float, text: str) -> str:
    return f"BT /F1 10 Tf {x} {y} Td ({text}) Tj ET\n"


PLAN = (line(50, 250, 250, 250) + words(130, 254, "4 m") + line(50, 200, 200, 200) + words(110, 204, "width 3 m")
        + line(50, 100, 150, 100) + words(90, 104, "Riser"))  # fmt: skip
