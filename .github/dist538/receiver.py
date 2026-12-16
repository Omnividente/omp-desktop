#!/usr/bin/python3
"""Synthetic CLI, real Unix PTY. No provider, subprocesses or arbitrary commands."""
import os
import re
import sys
import time
from pathlib import Path


def main():
    root = Path(__file__).resolve().parent
    mode = os.environ.get("SMOKE538_MODE")
    if mode == "hosted":
        if (os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted"
                or Path(os.environ["RUNNER_TEMP"]).resolve(strict=True) not in root.parents):
            return 31
    elif mode != "openpty-control":
        return 32
    if sys.argv[1:] in (["--version"], ["-v"]):
        print("19.7.0-fixture")
        return 0
    tid = os.getenv("TERM_SESSION_ID", "")
    if not tid:
        print("[]")
        return 0
    log = root / "log"
    if not log.is_dir() or log.is_symlink():
        return 33
    pid = os.getpid()
    with (log / str(pid)).open("x", encoding="ascii", buffering=1) as journal:
        if (os.getenv("TERM_PROGRAM") != "OMP Desktop"
                or not re.fullmatch(r"terminal-\d+-\d+", tid)
                or tid.split("-")[1] != str(os.getppid())
                or Path.cwd() != root / "project"
                or not all(os.isatty(fd) for fd in range(3))):
            return 34
        previous = None
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            if (root / "end").exists():
                return 0
            cols, rows = os.get_terminal_size(0)
            if (cols, rows) != previous and cols > 0 and rows > 0:
                previous = cols, rows
                marker = f"Привет, Ёж {pid} {cols}x{rows}"
                sys.stdout.buffer.write(marker.encode("utf-8") + b"\r\n")
                sys.stdout.buffer.flush()
                journal.write(f"{tid} {cols} {rows}\n")
            time.sleep(.025)
    return 35


if __name__ == "__main__":
    sys.exit(main())
