"""Regression controls for failed Win32 close and late notifications; local fake only."""
from contextlib import redirect_stdout
from ctypes import addressof, create_string_buffer
import io
import sys

from passive_clipboard import passive_exact
import win_clipboard as w

w.C.get_last_error=lambda:5
w.C.set_last_error=lambda _code:None

def raises(expected, fn):
    try:
        fn()
    except ValueError as exc:
        assert str(exc)==expected, str(exc)
    else:
        raise AssertionError("wanted-"+expected)

def synthetic_box():
    box=w.WinClipboard.__new__(w.WinClipboard)
    box.owner=42
    box.reader_abandoned=False
    box.last_seed_io=None
    buf=create_string_buffer(128)
    seen=[]
    def record(label,outcome):
        def fn(*_):
            seen.append(label)
            return outcome
        return fn
    box.open=record("open",True)
    box.close=record("close",False)
    box.empty=record("empty",True)
    box.destroy=record("destroy",True)
    box.alloc=record("alloc",34)
    box.lock=record("lock",addressof(buf))
    box.unlock=record("unlock",True)
    box.set=record("set",34)
    box.free=record("free",None)
    return box,seen,buf

def probe_paths_closed(box, seen):
    previous=list(seen)
    assert box.observe_read(.25).status=="read-abandoned"
    raises("clipboard-reader-abandoned",lambda:box.seed("Must not open or write after failed close"))
    def enter_again():
        with box.opened(): pass
    raises("clipboard-reader-abandoned",enter_again)
    raises("clipboard-reader-abandoned",box.diagnostic_state)
    box.__exit__(None)
    assert seen==previous

def read_payload_exception_and_close_failure():
    box,seen,_=synthetic_box()
    def blocked_payload():
        seen.append("payload")
        raise OSError("synthetic read exception")
    box._unicode_payload=blocked_payload
    result=box.observe_read(.25)
    assert result.status=="reader-exception" and result.close_error==5, result
    assert box.reader_abandoned and seen==["open","payload","close"]
    probe_paths_closed(box,seen)

def sentinel_close_failure():
    box,seen,_=synthetic_box()
    raises("clipboard-close-failed",lambda:box.seed("Synthetic sentinel"))
    assert box.last_seed_io=={"stage":"close","winError":5}
    assert box.reader_abandoned and seen==["alloc","lock","unlock","open","empty","set","close"],seen
    probe_paths_closed(box,seen)

def cleanup_close_failure():
    box,seen,_=synthetic_box()
    with redirect_stdout(io.StringIO()):
        raises("clipboard-close-failed",lambda:box.__exit__(None))
    assert box.last_seed_io=={"stage":"close","winError":5}
    assert box.reader_abandoned and seen==["open","empty","close"],seen
    probe_paths_closed(box,seen)

def late_fresh_transition():
    for states,triggers in (
        ([(0,99),(4.83,100)],["terminal-fallback","late-sequence-transition"]),
        ([(0,99),(.4,100),(4.83,101)],["sequence-transition","late-sequence-transition"]),
    ):
        t=[0.0]
        reads=[]
        signal=lambda:[seq for start,seq in states if t[0]>=start][-1]
        def delay(seconds): t[0]+=seconds
        def read(trigger,budget):
            assert 0<budget<=min(.25,5-t[0])
            reads.append((trigger,signal(),t[0],budget))
            return len(reads)==2
        ok=passive_exact(99,signal,read,clock=lambda:t[0],delay=delay)
        assert ok, reads
        assert [x[0] for x in reads]==triggers, reads
        assert len({x[1] for x in reads})==2 and 4.83<=reads[-1][2]<5,reads

    # A sequence can change while the early terminal read itself is in progress.
    # Preserve its short remaining budget; do not extend the five-second deadline.
    t=[0.0]
    reads=[]
    def delay(seconds): t[0]+=seconds
    def read(trigger,budget):
        reads.append((trigger,t[0],budget))
        if trigger=="terminal-fallback":
            t[0]+=.20
            return False
        return True
    assert passive_exact(99,lambda:99 if t[0]<4.90 else 100,read,clock=lambda:t[0],delay=delay)
    assert [r[0] for r in reads]==["terminal-fallback","late-sequence-transition"]
    assert .04 < reads[-1][2] <= .051

def early_unreadable_then_exact_same_sequence():
    t=[0.0]
    reads=[]
    signal=lambda:99 if t[0]<.4 else 100
    def delay(seconds): t[0]+=seconds
    def read(trigger,budget):
        assert 0<budget<=min(.25,5-t[0])
        reads.append((trigger,signal(),t[0],budget))
        return None if len(reads)==1 else True
    assert passive_exact(99,signal,read,clock=lambda:t[0],delay=delay), reads
    assert [r[:2] for r in reads]==[("sequence-transition",100),("terminal-fallback",100)], reads
    assert reads[-1][2]==4.75 and t[0]<=5, reads

tests={f.__name__:f for f in (read_payload_exception_and_close_failure,sentinel_close_failure,
                              cleanup_close_failure,late_fresh_transition,early_unreadable_then_exact_same_sequence)}
names=sys.argv[1:] or tests
failed=[]
for name in names:
    try:
        tests[name]()
        print("LOCAL_ONLY PASS "+name)
    except AssertionError as exc:
        print("LOCAL_ONLY FAIL "+name+": "+str(exc))
        failed.append(name)
assert not failed, failed
