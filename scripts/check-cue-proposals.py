#!/usr/bin/env python3
"""Checks proposed cue changes against exact show time (#342). Needs Python 3.12 and nothing else, and opens no connection.

python3 scripts/check-cue-proposals.py --offline                         every public case on both clocks
python3 scripts/check-cue-proposals.py --offline --bench                 and time and memory of small and dense scores
python3 scripts/check-cue-proposals.py --offline --scene S --request R [--proposal P]   one report, for a person
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "ml" / "src"))
from scenographist_ml.evaluation.cue_cases import main

sys.exit(main(sys.argv[1:]))
