#!/usr/bin/python3
"""Synthetic OMP command shim with a *real* raw Unix PTY. Never invokes a provider."""

import json
import os
from pathlib import Path
import re
import select
import sys
import termios
import time
import tty

ROWS = 410
PROMPT = b"DRAFT> "


def main():
    root = Path(os.environ["OMP_PROOF_ROOT"]).resolve(strict=True)
    mode = os.environ.get("OMP_PROOF_MODE")
    # 'counter-control' is only the private openpty exerciser, not an app run.
    if mode == "hosted":
        if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
            raise ValueError("Only a disposable hosted runner can drive the app")
        if Path(os.environ["RUNNER_TEMP"]).resolve(strict=True) not in root.parents:
            raise ValueError("Fixture escaped its owned root")
    elif mode != "counter-control":
        raise ValueError("No disposable proof context")
    if len(sys.argv) == 2 and sys.argv[1] in ("--version", "-v"):
        print("19.6.0")
        return
    tid = os.environ.get("TERM_SESSION_ID", "")
    if not tid:
        # Noninteractive metadata calls cannot create PTY rows, write journals or network.
        print("[]")
        return
    if not (
        os.environ.get("TERM_PROGRAM") == "OMP Desktop"
        and re.fullmatch(r"terminal-\d+-\d+", tid)
        and all(os.isatty(fd) for fd in (0, 1, 2))
    ):
        raise ValueError("Not the expected real application PTY")
    cwd = Path.cwd().resolve(strict=True)
    journal = root / "receiver"
    if journal.resolve(strict=True).parent != root or journal.is_symlink():
        raise ValueError("Only the owned receiver directory is writable")
    pid = os.getpid()
    target = cwd == (root / "B" / "Twin").resolve(strict=True)
    with (journal / f"attempt-{pid}").open("x", encoding="ascii") as f:
        f.write("B" if target else "not-B")
    if not target:
        raise ValueError("Target synthetic project did not own this PTY")
    ledger = journal / f"{pid}.bin"
    identity = journal / f"{pid}.json"
    sizes = journal / f"{pid}.sizes"
    tty.setraw(0)
    with ledger.open("xb", buffering=0) as dump, sizes.open("x", encoding="ascii", buffering=1) as size_file:
        with identity.open("x", encoding="ascii") as f:
            json.dump({"pid": pid, "parent": os.getppid(), "terminalId": tid, "project": "B"}, f)
        screen = b"".join(f"R{i:06d}. anchor\r\n".encode("ascii") for i in range(1, ROWS + 1))
        sys.stdout.buffer.write(screen + PROMPT)
        sys.stdout.buffer.flush()
        run_until = time.monotonic() + 180
        grid = None
        while time.monotonic() < run_until and not (journal / "stop").exists():
            seen = os.get_terminal_size(0)
            if seen != grid:
                grid = seen
                size_file.write(f"{grid.columns} {grid.lines}\n")
            if not select.select([0], [], [], 0.02)[0]:
                continue
            data = os.read(0, 4096)
            if not data:
                break
            dump.write(data)
            # Echo only the known inert draft characters; record but do not execute CR.
            safe = bytes(ch for ch in data if 32 <= ch <= 126)
            if safe:
                sys.stdout.buffer.write(safe)
                sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
