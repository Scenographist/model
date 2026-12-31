"""Produce original, local software fixture media using the installed FFmpeg."""

import shutil
import subprocess
from pathlib import Path


def render(directory: Path) -> tuple[Path, Path]:
    """Draw a fixture plate and excerpt with a one-shot cue and an accessible caption."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise RuntimeError("local FFmpeg is unavailable")
    still, clip, caption = (directory / name for name in ("gallery.png", "gallery.mp4", "gallery.srt"))
    caption.write_text(
        "1\n00:00:01,000 --> 00:00:02,000\nLook across the opening\n",
        encoding="utf-8",
    )
    common = [
        ffmpeg,
        "-nostdin",
        "-v",
        "error",
        "-filter_threads",
        "1",
        "-threads",
        "1",
        "-y",
    ]
    # Fixed filters and locally generated paths, with no shell or user input.
    subprocess.run(  # noqa: S603
        [
            *common,
            "-f",
            "lavfi",
            "-i",
            "color=c=0xf4f4f4:s=3840x2160:r=1,format=rgb24",
            "-vf",
            "drawbox=x=1920:y=128:w=24:h=800:color=0xc79367:t=fill,drawbox=x=640:y=1440:w=440:h=70:color=0x613f25:t=fill",
            "-frames:v",
            "1",
            "-threads",
            "1",
            str(still),
        ],
        check=True,
        timeout=30,
    )
    # Fixed filters and locally generated paths, with no shell or user input.
    subprocess.run(  # noqa: S603
        [
            *common,
            "-f",
            "lavfi",
            "-i",
            "color=c=0xf4f4f4:s=1080x1920:r=25:d=2,drawbox=x=540:y=400:w=20:h=500:color=0xc79367:t=fill",
            "-f",
            "lavfi",
            "-i",
            r"aevalsrc=if(between(t\,1\,1.04)\,0.25*sin(2*PI*440*t)\,0):s=48000:d=2",
            "-i",
            str(caption),
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-map",
            "2:s",
            "-c:v",
            "libx264",
            "-threads",
            "1",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
            "-c:s",
            "mov_text",
            "-t",
            "2",
            str(clip),
        ],
        check=True,
        timeout=30,
    )
    return still, clip
