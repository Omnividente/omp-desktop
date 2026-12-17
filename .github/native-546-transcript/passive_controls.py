"""Simulate benign Win32 and prove when the controller may acquire its read lock."""
from ctypes import create_string_buffer, addressof
from threading import Event, get_ident

import win_clipboard as w
from passive_clipboard import passive_exact

def timeline(states, choices, baseline=99):
    t=[0.0]
    reads=[]
    meta=[]
    def delay(amount):
        assert 0<amount<=.10
        t[0]+=amount
    def peek():
        item=[seq for start,seq in states if t[0]>=start]
        value=item[-1] if item else 0
        meta.append((t[0],value))
        return value
    def read(trigger,budget):
        assert 0<budget<=.25
        reads.append((trigger,t[0]))
        return choices[len(reads)-1]
    result=passive_exact(baseline,peek,read,clock=lambda:t[0],delay=delay)
    assert t[0]<=5
    return result,reads,meta

result,reads,peeks=timeline([(0,99),(.311,100)],[True])
assert result and [i[0] for i in reads]==["sequence-transition"] and reads[0][1]>=.311
assert len([i for i in peeks if i[1]==99])>=4
result,reads,_=timeline([(0,99)],[False])
assert not result and reads==[("terminal-fallback",4.75)]
result,reads,_=timeline([(0,0),(.30,99)],[True],baseline=0)
assert result and reads==[("terminal-fallback",4.75)]  # exact fallback still mandatory
result,reads,_=timeline([(0,99),(.4,100)],[None,None])
assert not result and [i[0] for i in reads]==["sequence-transition","terminal-fallback"]  # Busy is not a definitive read.
assert reads[-1][1]==4.75
result,reads,_=timeline([(0,99),(.4,100),(4.75,101)],[False,True])
assert result and [i[0] for i in reads]==["sequence-transition","terminal-transition"]
assert reads[-1][1]==4.75
result,reads,_=timeline([(0,99),(.4,100)],[False])
assert not result and [i[0] for i in reads]==["sequence-transition"]  # Definitive mismatch is not probed twice.
print("LOCAL_ONLY passive observer six scenarios: no reader opens without transition until one terminal attempt")

# Construct only a Python probe with benign substitutes; never load user32 or set any clipboard.
w.C.set_last_error=lambda _:None
w.C.get_last_error=lambda:5
def simulated(payload, opened=True, closed=True, unicode_available=True):
    box=w.WinClipboard.__new__(w.WinClipboard)
    box.owner=42
    box.reader_abandoned=False
    calls=[]
    buf=create_string_buffer(payload,len(payload))
    def mark(name, value):
        def fn(*_):
            calls.append((name,get_ident()))
            return value
        return fn
    box.open=mark("Open",opened)
    box.close=mark("Close",closed)
    box.get=mark("Get",int(unicode_available))
    box.size=mark("Size",len(payload))
    box.lock=mark("Lock",addressof(buf))
    box.unlock=mark("Unlock",True)
    result=box.observe_read(.25)
    assert calls and len({who for _,who in calls})==1 and calls[0][1]!=get_ident()
    return box,result,[code for code,_ in calls]

box,data,ops=simulated("alpha\n".encode("utf-16-le")+b"\x00\x00")
assert data.payload=="alpha\n".encode("utf-16-le") and data.status=="bytes" and data.close_error is None
assert ops==["Open","Get","Size","Lock","Unlock","Close"]
_,data,ops=simulated(b"1234",opened=False)
assert data.status=="open-failed" and data.error==5 and ops==["Open"]
_,data,ops=simulated(b"1234",unicode_available=False)
assert data.status=="get-null" and data.error==5 and ops==["Open","Get","Close"]
_,data,_=simulated(b"1234")
assert data.status=="terminator-missing" and data.payload is None
box,data,_=simulated(b"a\x00\x00\x00",closed=False)
assert data.status=="bytes" and data.close_error==5 and box.reader_abandoned
assert box.observe_read(.25).status=="read-abandoned"
started=Event()
release=Event()
box._read_single=lambda: (_ for _ in ()).throw(AssertionError("quarantine started a second reader"))
assert box.observe_read(.05).status=="read-abandoned"
box.reader_abandoned=False
def blocked():
    started.set()
    release.wait(1)
box._read_single=blocked
try:
    assert box.observe_read(.03).status=="read-timeout" and started.is_set()
    assert box.observe_read(.25).status=="read-abandoned"
finally:
    release.set()
print("LOCAL_ONLY simulated Win32: exact bytes, same-thread lock pairing, separate Open/Get/NUL/Close and timeout isolation")
