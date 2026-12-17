"""Bounded read scheduler for the owned Windows proof, with a lock-free observation phase."""
from dataclasses import dataclass, field
import time

@dataclass(frozen=True)
class NativeRead:
    status: str
    payload: bytes | None = field(default=None,repr=False)
    error: int | None = None
    close_error: int | None = None
    elapsed_ms: int = 0

def passive_exact(baseline, peek, read, *, clock=time.monotonic, delay=time.sleep):
    """peek: passive seq. read: True exact, False readable mismatch, None unavailable."""
    deadline=clock()+5
    reserve=.25
    final_at=deadline-reserve
    last=baseline
    final_check_seen=False
    attempted=set()
    definitely_read=set()
    while clock()<deadline:
        seq=peek()
        now=clock()
        if now>=deadline:
            break
        changed=bool(seq and last and seq!=last)
        if seq:
            last=seq  # A previous zero is not evidence that the sequence changed.
        trigger=None
        if changed and seq not in attempted:
            trigger=("sequence-transition" if now<final_at else
                     "late-sequence-transition" if final_check_seen else "terminal-transition")
        if now>=final_at and not final_check_seen:
            final_check_seen=True
            if trigger is None and seq not in definitely_read:
                trigger="terminal-fallback"  # One fallback also covers an earlier unavailable read.
        if trigger is not None:
            attempted.add(seq)
            budget=min(reserve,deadline-now)
            seen=read(trigger,budget)
            if seen is not None:
                definitely_read.add(seq)
            if seen is True:
                return clock()<=deadline
            continue  # First recheck metadata: a new sequence may have arrived during this read.
        until=final_at if now<final_at else deadline
        cadence=.10 if now<final_at else .025
        delay(min(cadence,until-now))  # Passive sampling only; no clipboard opens here.
    return False
