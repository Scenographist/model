"""Checks proposed cue changes against exact fractions of a second (#342). Reads files of this repository and nothing else.

  python3 scripts/check-cue-proposals.py --offline            check, and print a report
  python3 scripts/check-cue-proposals.py --offline --write    also write expected.v1.json, which Rust and the product read
  python3 scripts/check-cue-proposals.py --offline --bench    also measure time and memory

`Reference` works everything out in seconds with `Fraction`. It takes only the plain data types from the planner's side,
no arithmetic. Needs Python 3.13 and no packages. Exit code 0: passed. 1: something differs. 2: the call was wrong.
"""

import argparse
import json
import sys
import time
import tracemalloc
from collections.abc import Callable
from fractions import Fraction
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "ml/src"))

from scenographist_ml.evaluation.cue_proposals import Change, Cue, Link, Timeline, analyse, fired, projected  # noqa: E402

HOME = ROOT / "contracts/evaluation/cue-proposals"
SECONDS = {"s": Fraction(1), "ms": Fraction(1, 1000), "min": Fraction(60)}
type Json = dict[str, Any]


class Reference:
    """One case on one clock, in seconds."""

    def __init__(self, book: Json, case: Json, rate: int) -> None:
        line = {**book["timeline"], **case.get("timeline", {})}
        self.rate, self.line, self.case, self.until = rate, line, case, Fraction(book["until"])
        self.known = "timebase" not in line
        self.end = Fraction(line["duration"])
        self.at = {c["id"]: Fraction(c["at"]) for c in line["cues"]}
        self.rank = {c["id"]: (c["order"], c["id"]) for c in line["cues"]}
        self.events = {i: None if e["at"] is None else Fraction(e["at"]) for i, e in line["events"].items()}
        self.links = {k["id"]: k for k in line["links"]}
        self.then = dict(self.at)
        for change in case["changes"]:
            if (by := self.length(change)) is not None and change["cue"] in self.at:
                self.then[change["cue"]] = by + (self.at[change["cue"]] if change["kind"] == "by" else 0)

    def length(self, change: Json) -> Fraction | None:
        amount, unit = Fraction(change["amount"]), change["unit"]
        if unit == "tick":
            return amount / self.rate
        if unit == "frame":
            return amount / Fraction(self.line["frameRate"]) if self.line["frameRate"] else None
        return amount * SECONDS[unit] if unit else None

    def order(self, at: dict[str, Fraction]) -> list[str]:
        return sorted(at, key=lambda i: (at[i], *self.rank[i]))

    def states(self, at: dict[str, Fraction]) -> dict[str, str]:
        moments, out = {**self.events, **at}, {}
        for i, k in self.links.items():
            first, then = moments[k["first"]], moments[k["then"]]
            if first is None or then is None:
                out[i] = "not-measurable"
                continue
            least, most, extra, gap = Fraction(k["least"]), Fraction(k["most"]), Fraction(k["jitter"]), then - first
            out[i] = "kept" if least <= gap <= most else "within-jitter" if least - extra <= gap <= most + extra else "broken"
        return out

    def fires(self, at: dict[str, Fraction]) -> list[tuple[Fraction, str]]:
        """Cuts the evening into stretches without a jump. In each one, a cue fires if its time lies in the stretch."""
        out, show, since, playing = [], Fraction(0), Fraction(0), False
        steps: list[Any] = [*self.case.get("play", []), [self.until, "pause"]]
        for step in steps:
            now = Fraction(step[0])
            reached = show + (now - since) if playing else show
            if playing:
                inside = [i for i in self.order(at) if show <= at[i] < min(reached, self.end)]
                out += [(since + at[i] - show, i) for i in inside]
            show, since, playing = min(reached, self.end), now, playing and reached < self.end
            if step[1] == "seek":
                show = Fraction(step[2])
            else:
                playing = step[1] == "play"
        return out

    # What the planner's side gets to read: whole ticks.
    def ticks(self, seconds: Fraction) -> int:
        n = seconds * self.rate
        if n.denominator != 1:
            raise ValueError(f"{self.case['id']}: {seconds} s is not on a tick of the clock of {self.rate}")
        return int(n)

    def timeline(self) -> Timeline:
        t, frames = self.ticks, self.line["frameRate"]
        return Timeline(
            3, self.rate if self.known else None, self.line["origin"], t(self.end), tuple(Cue(i, t(s), self.rank[i][0]) for i, s in self.at.items()),
            tuple(Link(i, k["first"], k["then"], *(t(Fraction(k[n])) for n in ("least", "most", "jitter"))) for i, k in self.links.items()),
            {i: None if s is None else t(s) for i, s in self.events.items()}, Fraction(frames).as_integer_ratio() if frames else None,
            frozenset(self.line.get("muted", ())),
        )  # fmt: skip

    def changes(self) -> list[Change]:
        return [Change(c["cue"], c["kind"], c["amount"], c["unit"]) for c in self.case["changes"]]

    def commands(self) -> list[tuple[int, Any, int]]:
        return [(self.ticks(Fraction(s[0])), s[1], self.ticks(Fraction(s[2])) if len(s) > 2 else 0) for s in self.case.get("play", [])]


def problems(ref: Reference, report: Json, *, played: list[tuple[int, str]] | None = None) -> list[str]:
    """Where a report differs from the hand-written result or from the fractions."""
    case = {**ref.case, **ref.case.get("on", {}).get(str(ref.rate), {})}
    out = [] if report["status"] == case["status"] else [f"status is {report['status']}, not {case['status']}"]
    if report["automatic"] is not False:
        out.append("it says that something happens by itself")
    if [a["about"] for a in report["questions"]] != case.get("asks", []):
        out.append(f"questions: {report['questions']}")
    if [r["code"] for r in report["refused"]] != case.get("codes", []):
        out.append(f"refusals: {report['refused']}")
    if bool(case.get("withMove")) != bool(report["heldWith"]):
        out.append("the move in the room is not held")
    for a in report["questions"]:
        if a["about"] == "between-ticks":
            exact, part = ref.then[a["cue"]] * ref.rate, Fraction(*a["restOfTick"])
            if a["lowTick"] + part != exact or not 0 < part < 1 or a["highTick"] != a["lowTick"] + 1:
                out.append(f"{a['cue']}: the part of a tick is wrong")
    if case["status"] != "by-hand":
        if report["changes"] or report["after"] is not None:
            out.append("it shows a result that nobody may use")
        return out
    # Exact residuals: the report's ticks as seconds, less the fraction.
    got = {**{i: ref.ticks(s) for i, s in ref.at.items()}, **{m["cueId"]: m["toTick"] for m in report["changes"]}}
    out += [f"{i}: {Fraction(got[i], ref.rate) - s} s off" for i, s in ref.then.items() if Fraction(got[i], ref.rate) != s]
    out += [f"{i}: written by hand as {s} s" for i, s in case["at"].items() if ref.then[i] != Fraction(s)]
    if report["after"]["order"] != ref.order(ref.then) or report["before"]["order"] != ref.order(ref.at):
        out.append("another order")
    if "order" in case and case["order"] != ref.order(ref.then):
        out.append("another order than the one written by hand")
    for name, at in (("before", ref.at), ("after", ref.then)):
        if {k["link"]: k["state"] for k in report[name]["links"]} != ref.states(at):
            out.append(f"links {name}: {report[name]['links']}")
    state = ref.states(ref.then)
    if [i for i, s in state.items() if s == "broken"] != case["broken"] or [c["link"] for c in report["conflicts"]] != case["broken"]:
        out.append("other conflicts than those written by hand")
    if [i for i, s in state.items() if s == "not-measurable"] != case.get("unmeasured", []):
        out.append("what nobody measured is not said")
    if report["after"]["neverFires"] != case.get("never", []):
        out.append("a cue that never fires is not named")
    if played is not None and [(Fraction(w, ref.rate), i) for w, i in played] != ref.fires(ref.then):
        out.append("another replay")
    return out


#: Mistakes that somebody could make. Each has to be noticed.
def wrong_ways(ref: Reference, report: Json) -> dict[str, Json]:
    def moved(change: Callable[[Json], int]) -> Json:
        return {**report, "changes": [{**m, "toTick": change(m)} for m in report["changes"]]}

    other = 48_000 if ref.rate != 48_000 else 705_600_000
    return {
        "one tick late": moved(lambda m: m["toTick"] + 1), "one tick early": moved(lambda m: m["toTick"] - 1),
        "minutes for seconds": moved(lambda m: m["fromTick"] + m["byTicks"] * 60), 
        "seconds for minutes": moved(lambda m: m["fromTick"] + m["byTicks"] // 60),
        "the other clock": moved(lambda m: m["toTick"] * other // ref.rate), "a change left out": {**report, "changes": report["changes"][1:]},
        "done by itself": {**report, "automatic": True}, 
        "a conflict left out": {**report, "conflicts": report["conflicts"][1:]} if report["conflicts"] else {},
        "another order": {**report, "after": {**report["after"], "order": report["after"]["order"][::-1]}},
    }  # fmt: skip


def check(book: Json) -> tuple[Json, Json]:
    """The report, and what the other two witnesses have to answer."""
    rows, wrong, controls, missed, rounds = [], [], 0, [], 0
    witness: Json = {"about": "From exact fractions, by scripts/check-cue-proposals.py --write. "
                              "The Rust clock and the product's playback have to give the same.",
                     "replays": [], "frames": []}  # fmt: skip
    for case in book["cases"]:
        for rate in book["clocks"]:
            ref = Reference(book, case, rate)
            line, revision, commands, until = ref.timeline(), case.get("revision", 3), ref.commands(), ref.ticks(ref.until)
            report: Json = analyse(line, revision, ref.changes(), with_move=bool(case.get("withMove")))
            after = projected(line, report)
            found = problems(ref, report, played=fired(after, commands, until))
            if report != analyse(line, revision, ref.changes(), with_move=bool(case.get("withMove"))):
                found.append("another report the second time")
            if report["status"] == "by-hand":
                back = analyse(
                    after,
                    4,
                    [
                        Change(m["cueId"], "to", str(m["fromTick"]), "tick") if line.origin else Change(m["cueId"], "by", str(-m["byTicks"]), "tick")
                        for m in report["changes"]
                    ],
                )
                again = projected(
                    projected(after, back),
                    analyse(projected(after, back), 5, [Change(m["cueId"], "by", str(m["byTicks"]), "tick") for m in report["changes"]]),
                )
                rounds += 1
                if projected(after, back).cues != line.cues or again.cues != after.cues:
                    found.append("there and back is not the same")
                for name, bad in wrong_ways(ref, report).items():
                    if bad:
                        controls += 1
                        missed += [] if problems(ref, bad) else [f"{case['id']} on {rate}: {name}"]
                if commands:
                    cues = [[i, ref.ticks(s), ref.rank[i][0]] for i, s in ref.then.items()]
                    fires = [[ref.ticks(w), i] for w, i in ref.fires(ref.then)]
                    witness["replays"].append(
                        {
                            "case": case["id"],
                            "clock": rate,
                            "duration": ref.ticks(ref.end),
                            "cues": cues,
                            "commands": commands,
                            "until": until,
                            "fired": fires,
                        }
                    )
            for c in case["changes"]:
                if c["unit"] == "frame" and c["kind"] == "to" and (s := ref.length(c)) is not None:
                    n, d = Fraction(ref.line["frameRate"]).as_integer_ratio()
                    row = [rate, int(c["amount"]), n, d, int(s * rate) if (s * rate).denominator == 1 else None]
                    witness["frames"] += [] if row in witness["frames"] else [row]
            rows.append({"case": case["id"], "clock": rate, "status": report["status"], "sha256": report["sha256"]})
            wrong += [f"{case['id']} on {rate}: {f}" for f in found]
    if missed:
        wrong += [f"not noticed: {m}" for m in missed]
    return {
        "cases": len(book["cases"]),
        "runs": len(rows),
        "thereAndBack": rounds,
        "mistakesTried": controls,
        "mistakesMissed": len(missed),
        "wrong": wrong,
        "rows": rows,
    }, witness


def bench() -> list[Json]:
    """A small track, the most cues that the product keeps in one score, and ten times as many."""
    out = []
    for n in (5, 2_000, 20_000):
        cues = tuple(Cue(f"c{i:05}", i * 1000, i % 3) for i in range(n))
        links = tuple(Link(f"k{i:05}", f"c{i:05}", f"c{i + 1:05}", 0, 1000) for i in range(n - 1))
        line = Timeline(1, 705_600_000, "show start", n * 1000 + 1, cues, links)
        change = [Change(f"c{n // 2:05}", "by", "500", "tick")]
        spent = []
        for _ in range(7):
            start = time.perf_counter()
            analyse(line, 1, change)
            spent.append((time.perf_counter() - start) * 1000)
        tracemalloc.start()
        analyse(line, 1, change)
        peak = tracemalloc.get_traced_memory()[1]
        tracemalloc.stop()
        out.append(
            {"cues": n, "links": n - 1, "medianMs": round(sorted(spent)[3], 3), "mostMs": round(max(spent), 3), "peakMiB": round(peak / 2**20, 2)}
        )
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n", 1)[0])
    parser.add_argument("--offline", action="store_true", required=True, help="has to be said: this uses no network, no device and no live show")
    parser.add_argument("--write", action="store_true", help="write expected.v1.json")
    parser.add_argument("--bench", action="store_true", help="measure time and memory")
    asked = parser.parse_args()
    report, witness = check(json.loads((HOME / "cases.v1.json").read_text()))
    text = (
        "{\n"
        + ",\n".join(
            f" {json.dumps(k)}: " + (json.dumps(v) if isinstance(v, str) else "[\n  " + ",\n  ".join(map(json.dumps, v)) + "\n ]")
            for k, v in witness.items()
        )
        + "\n}\n"
    )
    if asked.write:
        (HOME / "expected.v1.json").write_text(text)
    elif (HOME / "expected.v1.json").read_text() != text:
        report["wrong"].append("expected.v1.json is not what the fractions give. Look why, then use --write")
    if asked.bench:
        report["bench"] = bench()
    print(json.dumps({**report, "passed": not report["wrong"], "qualifies": False}, indent=1))
    return 1 if report["wrong"] else 0


if __name__ == "__main__":
    sys.exit(main())
