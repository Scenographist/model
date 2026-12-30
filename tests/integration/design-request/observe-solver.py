"""Measure the fixture's real solver at reap time, including runs too short to sample."""

import os
import runpy
import sys

report, solver, module, *args = sys.argv[1:]
waitpid = os.waitpid
started: set[int] = set()


def observe_waitpid(pid: int, flags: int) -> tuple[int, int]:
    if pid not in started:
        return waitpid(pid, flags)
    waited, status, usage = os.wait4(pid, flags)
    if waited == pid:
        started.remove(pid)
        # Linux wait4 reports the child's high-water mark in KiB.
        with open(report, "a", encoding="ascii") as output:
            output.write(f"{usage.ru_maxrss * 1024}\n")
    return waited, status


# Install before subprocess captures waitpid. This process is only the test planner.
os.waitpid = observe_waitpid

import subprocess


class ObservedProcess(subprocess.Popen):
    def __init__(self, command, *args, **kwargs):
        super().__init__(command, *args, **kwargs)
        if command == [solver]:
            started.add(self.pid)


subprocess.Popen = ObservedProcess
sys.argv = [module, *args]
runpy.run_module(module, run_name="__main__", alter_sys=True)
