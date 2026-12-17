"""Local and synthetic only; controls are not Windows clipboard evidence."""
from contextlib import redirect_stdout
import io
import json

import clipboard_diagnostic as d
import native_common as c

EXPECTED = c.BODIES[2]
SENTINEL = "fresh synthetic sentinel"
CODEC = "utf-16-le"
DOM = {"trustedIntendedClicks": 1, "untrustedIntendedClicks": 0, "otherTrustedClicks": 0,
       "trustedPointerDown": 1, "sawCopying": True, "sawCopied": True,
       "buttonDetached": False, "newErrorToast": False, "mentionsClipboardBusy":False}

class FakeClipboard:
    encoding = CODEC
    def __init__(self, data, change):
        self.data = data
        self.change = change
        self.polls = 0

    def read(self):
        self.polls += 1
        return None if self.data is None else self.data.encode(self.encoding)

    def diagnostic_state(self):
        return (8,"desktop","none",self.data is not None) if self.change and self.polls else (7,"probe","none",True)

class FakeUI:
    def __init__(self, dom):
        self.dom = dom
        self.actions = []

    def query(self, phase, *args):
        self.actions.append([phase,*args])
        return True if phase=="copy-diagnostic-arm" else self.dom

    def click(self, phase, index):
        self.actions.append(["click",phase,index])

def control(payload, change, accepted, expected_error=None, dom=DOM):
    clip, ui = FakeClipboard(payload,change), FakeUI(dom)
    saved=d.wait_for
    def once_original(tag,check,seconds):
        assert seconds == 5
        if not check(): raise ValueError(tag)
    d.wait_for=once_original
    out=io.StringIO()
    result=None
    try:
        with redirect_stdout(out):
            try:
                d.observe_once(ui,clip,"copy-block",2,EXPECTED,SENTINEL)
            except ValueError as exc:
                result=str(exc)
    finally:
        d.wait_for=saved
    assert result==expected_error and clip.polls==1
    assert ui.actions==[["copy-diagnostic-arm",2],["click","copy-block",2],["copy-diagnostic-finish"]]
    wire=out.getvalue()
    assert "left-paragraph" not in wire and "right-paragraph" not in wire and SENTINEL not in wire
    assert payload is None or "UNEXPECTED-CONTENTS" not in wire
    row=json.loads(wire)
    assert row["exactOracleMatched"] is accepted and row["seenSequenceChange"] is change
    return row

err="clipboard-exact-bytes-not-observed-copy-block-2"
good=control(EXPECTED,True,True)
assert good["dom"]==DOM and good["lastPayloadShape"]["keptSpacesAfterPS"] is True
stale=control(SENTINEL,False,False,err)
assert stale["lastPayloadShape"]["sentinel"] is True
spoof=control("UNEXPECTED-CONTENTS",True,False,err,{**DOM,"forbiddenText":"UNEXPECTED-CONTENTS"})
assert spoof["dom"] is None
crlf=control(EXPECTED.replace("\n","\r\n"),True,False,err)
assert crlf["lastPayloadShape"]["endsCRLF"] is True
changed=control(EXPECTED.replace("\u2029  ","\u2029"),True,False,err)
assert changed["lastPayloadShape"]["keptSpacesAfterPS"] is False
earlier=control(c.BODIES[1],True,False,err)
assert earlier["lastPayloadShape"]["otherBlock"] == 1
busy=control(None,False,False,err)
assert busy["missingReads"]==1 and busy["seenSequenceChange"] is False
print("LOCAL_ONLY supported diagnosis scenarios 7/7; one click; no raw output; original oracle preserved")
