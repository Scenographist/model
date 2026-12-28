"""Vectors of the baseline without a model, for scripts/calibration-rows.ts: a JSON list of texts in, their digest line and float32 rows out."""

import json
import sys

import numpy as np

from scenographist_ml.retrieval import HashEncoder

encoder = HashEncoder(512)
rows = encoder.encode([encoder.tokenize(t) for t in json.load(sys.stdin)])
length = np.linalg.norm(rows, axis=1, keepdims=True)
sys.stdout.buffer.write(encoder.identity.digest.encode() + b"\n" + (rows / np.where(length > 0, length, 1)).astype("<f4").tobytes())
