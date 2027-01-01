# Non-destructive colour proof

`scenographist_ml.media.colour.proof` uses the digest-bound built-in reference configuration. It accepts full-range linear Rec.709 float32 beauty pixels or straight-alpha 8-bit sRGB beauty pixels, with D65 white and a separate alpha plane. It decodes the transfer once, resolves linear premultiplication when declared, applies exposure and three positive channel gains in linear light, and makes a separate straight-alpha sRGB delivery proof. An sRGB tag on linear floats is refused. Missing or unsupported tags and look configuration or LUT overrides are refused.

The source is preserved. The proof carries the original locked scene, materials, depth, mask and camera digests, the grade recipe digest, a new scene-linear working array and separately encoded delivery bytes. A neutral grade reruns from the original source for recovery. Finite nonnegative scene-linear highlights survive in the working array; the display proof clips at white and records the count. Alpha is preserved without applying the colour transfer to it. Rec.709 video transfer, PQ, HLG and data maps require a separately qualified configuration.

From `ml`, run `uv run --locked pytest tests/media/colour`. The analytical sample set checks 18% grey, transfer boundaries, premultiplied transparent edges, negative and non-finite samples, highlight clipping, immutable camera/material provenance and a receiver byte/tag round trip. The round trip is an array-level lossless reference. This package does not encode files, measure a calibrated display, install OpenColorIO, or adopt third-party looks. Rollback is a revert of this isolated package and its fixtures.


The default configuration continues to produce its existing sRGB proof and
recipe digest. The separately digest-bound `WIDE_CONFIG_SHA256` enables
D65 Display-P3 input and output. Select `display="display-p3"` for encoded
P3 delivery. It uses the same piecewise transfer as sRGB and different
primaries. Decoding and straight-alpha recovery happen before the
linear-primary conversion and grade. The matrices are defined by the
[CSS Color 4 predefined spaces](https://www.w3.org/TR/css-color-4/#predefined).

The Rec.709 working image retains negative or above-one values produced by
the conversion. The output preview clips at its own gamut boundary and
reports visible channels above white or below black. The grade keeps the
source, alpha and locked scene layers intact. A caller can supply the
expected scene digest to reject a stale proof before inspecting pixels.
