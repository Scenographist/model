"""Independent geometry, rights, replay and decoded media controls for #471."""

import json
import shutil
import subprocess
from collections.abc import Mapping
from dataclasses import replace
from fractions import Fraction
from hashlib import sha256
from pathlib import Path
from struct import iter_unpack
from typing import Any, cast

import pytest
from scenographist_ml.evaluation.exhibition.media import render
from scenographist_ml.evaluation.exhibition.replay import (
    Job,
    Take,
    delivery,
    projection,
)

ROOT = Path(__file__).resolve().parents[4]
CASES = ROOT / "contracts/experience/evaluation/exhibition/held-out.v1.json"
FROZEN = "77232eb5931fb80a394c380464529dfaed4242d561496fb570c2e8bda5fee5d1"


def fixture() -> Mapping[str, Any]:
    raw = CASES.read_bytes()
    assert sha256(raw).hexdigest() == FROZEN
    return cast(Mapping[str, Any], json.loads(raw))


@pytest.mark.parametrize("index", range(4))
def test_counterbalanced_gallery_and_absolute_cue(index: int) -> None:
    data = fixture()
    case = data["cases"][index]
    assert data["ambiguous"] == ["partition axis", "cue clock"]
    assert data["resolved"] == {"axis": "sheet-x", "cue": "distance-from-entry"}
    before = Take(
        "gallery-fixture",
        1,
        case["partition"],
        tuple(case["opening"]),
        tuple(data["works"]),
        (),
    )
    assert len(set(before.works)) == 6
    observer, target = tuple(case["observer"]), tuple(case["target"])
    for arm in case["order"]:
        assert arm in {
            "manual",
            "assisted",
        }  # The assisted arm uses a deterministic synthetic proposal.
        assert before.move(case["shift"], approved=False).save() == before.save()
        accepted = before.move(case["shift"], approved=True)
        a = projection(before, quiet=False, observer=observer, target=target)
        b = projection(accepted, quiet=False, observer=observer, target=target)
        assert (
            Fraction(b["sheet_x_mm"]) - Fraction(a["sheet_x_mm"])
            == case["sheetDeltaMm"]
            == 10
        )  # type: ignore[arg-type]
        assert [a["visible"], b["visible"]] == [
            case["visibleBefore"],
            case["visibleAfter"],
        ]
        assert b["arrival_mm"] == case["newArrivalMm"]
        assert b["section_opening_mm"] == case["openingWidthMm"]
        assert b["route"] == ("blocked" if case["openingWidthMm"] < 1500 else "pass")
        assert a["station_cue_mm"] == b["station_cue_mm"] == 3000
        assert a["frame_seconds"] == b["frame_seconds"] == 12
        assert b["walls"] == "f4f4f4" and b["display_grade"] == "warm"
        quiet = projection(accepted, quiet=True, observer=observer, target=target)
        assert quiet == {**b, "speech": None}
        assert quiet["caption"] == a["caption"]
        saved = json.loads(json.dumps(accepted.save()))
        reopened = Take(
            saved["project"],
            saved["revision"],
            saved["partition_mm"],
            tuple(saved["opening_mm"]),
            tuple(saved["works"]),
            tuple(saved["history"]),
        )
        assert reopened == accepted and reopened.history == ("partition-x:500",)
        undo = replace(reopened, partition_mm=before.partition_mm)
        assert projection(undo, quiet=False, observer=observer, target=target) == a


def test_withdrawal_late_failure_duplicate_and_expiry() -> None:
    data = fixture()
    take = Take(
        "gallery-fixture",
        2,
        4500,
        (1500, 3300),
        tuple(data["works"]),
        ("partition-x:500",),
    )
    job = Job(take.project, 2, 7, take.works, 20, 21, "completed")

    def decide(
        candidate: Job, revoked: set[str] | None = None, retried: bool = False
    ) -> str:
        return delivery(
            candidate,
            take,
            generation=7,
            revoked=revoked or set(),
            already_delivered=retried,
        )

    assert decide(job) == "accepted"
    assert decide(job, retried=True) == "duplicate"
    assert decide(job, revoked={take.works[0]}) == "blocked"
    assert decide(replace(job, generation=6)) == "blocked"
    assert decide(replace(job, project="foreign")) == "blocked"
    assert decide(replace(job, revision=1)) == "blocked"
    assert decide(replace(job, finished_at=21)) == "blocked"
    assert decide(replace(job, state="failed")) == "failed"


def test_decode_original_fixture_media(tmp_path: Path) -> None:
    ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    if ffmpeg is None or ffprobe is None:
        pytest.skip("local FFmpeg or FFprobe is unavailable")
    still, clip = render(tmp_path, ffmpeg)

    def decode(path: Path) -> list[dict[str, Any]]:
        info = subprocess.check_output(
            [
                ffprobe,
                "-v",
                "error",
                "-count_frames",
                "-show_streams",
                "-of",
                "json",
                str(path),
            ],
            timeout=30,
        )
        return cast(list[dict[str, Any]], json.loads(info)["streams"])

    image = decode(still)[0]
    assert (image["width"], image["height"], image["nb_read_frames"]) == (
        3840,
        2160,
        "1",
    )
    video, audio, caption = decode(clip)
    assert (
        video["width"],
        video["height"],
        video["nb_read_frames"],
        video["r_frame_rate"],
    ) == (1080, 1920, "50", "25/1")
    assert audio["codec_type"] == "audio" and audio["sample_rate"] == "48000"
    assert caption["codec_type"] == "subtitle"
    pixels = subprocess.check_output(
        [
            ffmpeg,
            "-nostdin",
            "-v",
            "error",
            "-threads",
            "1",
            "-i",
            str(still),
            "-vf",
            "crop=1:1:100:100",
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-threads",
            "1",
            "-",
        ],
        timeout=30,
    )
    assert all(abs(channel - 244) <= 3 for channel in pixels) and len(pixels) == 3
    subtitles = subprocess.check_output(
        [
            ffmpeg,
            "-nostdin",
            "-v",
            "error",
            "-i",
            str(clip),
            "-map",
            "0:s:0",
            "-f",
            "srt",
            "-",
        ],
        timeout=30,
    ).decode()
    assert "00:00:01,000" in subtitles and "Look across the opening" in subtitles
    decoded_audio = subprocess.check_output(
        [
            ffmpeg,
            "-nostdin",
            "-v",
            "error",
            "-i",
            str(clip),
            "-map",
            "0:a:0",
            "-f",
            "s16le",
            "-ac",
            "1",
            "-ar",
            "48000",
            "-",
        ],
        timeout=30,
    )
    first_cue = next(
        index
        for index, (sample,) in enumerate(iter_unpack("<h", decoded_audio))
        if abs(sample) > 600
    )
    assert abs(first_cue - 48000) <= 48000 // 25
