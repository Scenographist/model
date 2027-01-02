"""Public synthetic study inputs, with an independent valid Product binding check."""

import json
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any

from scenographist_ml.affect.schema import ExposureBinding, Reading, bind_exposure, read_exposure
from scenographist_ml.affect.study import Protocol, Study, StudyLedger, build, read_protocol
from scenographist_ml.canonical import canonical
from scenographist_ml.dimensions.schema.model import read as read_dimensions

ROOT = Path(__file__).resolve().parents[4] / "contracts/experience/affect"
ScaleWire = {"kind": "ordinal", "unit": "one", "lower": "1", "upper": "5", "step": "1", "polarity": "higher-more"}
CONDITIONS = ("candidate-a", "candidate-b", "candidate-c", "reference")
SECRET = "01" * 32


def load(area: str, suffix: str) -> Any:
    return json.loads((ROOT / area / f"{suffix}.v1.json").read_text())


def input_data() -> tuple[dict[str, Any], dict[str, ExposureBinding]]:
    data = load("study", "example")
    graph = load("schema", "graph")
    dims = read_dimensions(load("schema", "dimensions"))
    bindings = {}
    for value in data["exposures"]:
        context = read_exposure(canonical(value))
        binding = bind_exposure(context, project_id=context.project_id, dimensions=dims, graph=graph, clock_end=Fraction(144000))
        bindings[context.digest()] = binding
    return data["protocol"], bindings


def fixture(planned: int | None = None) -> Protocol:
    wire, accepted = input_data()
    if planned is not None:
        for block in wire["blocks"]:
            block["planned"] = planned
    return read_protocol(canonical(wire), accepted=accepted, authorize=lambda _: True)


def choices(evaluate: bool = True) -> str:
    return canonical({"schema": "scenographist-model.affect-consent/v1", "evaluation": evaluate, "research": False, "training": False})


@dataclass
class FixtureClock:
    now: int = 100
    authorized: bool = True

    def make(self, study: Study | None = None) -> StudyLedger:
        selected = study if study is not None else build(fixture(), secret=SECRET)
        return StudyLedger(
            selected,
            clock_ms=lambda: self.now,
            authorize=lambda _: self.authorized,
            eligible=lambda _, subject, locale, age: subject != "synthetic-ineligible" and locale == "en-GB" and age == 18,
        )


def enroll(ledger: StudyLedger, index: int, *, evaluate: bool = True) -> str:
    assignment = ledger.study.assignments[index].id
    assert (
        ledger.enroll(
            assignment,
            canonical(ledger.study.packet(assignment)),
            subject=f"synthetic-{index:08x}",
            locale="en-GB",
            choices=choices(evaluate),
        )
        is evaluate
    )
    return assignment


def reading(protocol: Protocol, value: int, construct: str = "valence") -> Reading:
    p = next(p for p in protocol.prompts if p.construct == construct)
    return Reading(p.construct, "present", p.scale, Fraction(value), None, ())
