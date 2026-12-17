"""Local and synthetic only; controls are not Windows clipboard evidence."""
from contextlib import redirect_stdout
import io
import json

import clipboard_diagnostic as d
import native_common as c
from passive_clipboard import NativeRead, passive_exact

CODEC = "utf-16-le"
COPS = [("copy-block",i,body) for i,body in enumerate(c.BODIES)] + [
    ("copy-rendered",0,c.RENDERED),("copy-markdown",0,c.SOURCE)]
DOM = dict.fromkeys(d.DOM_FLAGS,True) | {
    "trustedIntendedClicks":1, "untrustedIntendedClicks":0, "otherTrustedClicks":0, "trustedPointerDown":1,
}

class FakeClipboard:
    encoding = CODEC
    def __init__(self, fail_mode):
        self.data = None
        self.fail_mode = fail_mode
        self.reads = 0
        self.copies = 0
        self.seeds = 0

    def seed(self,s):
        self.seeds += 1
        if self.fail_mode=="seed-write":
            raise ValueError("clipboard-sentinel-write")
        self.sentinel = s
        self.data = None if self.fail_mode=="seed-verify" else s

    def observe_read(self, budget):
        assert 0<budget<=.25
        self.reads += 1
        return NativeRead("get-null",error=0) if self.data is None else NativeRead("bytes",self.data.encode(self.encoding))

    def diagnostic_state(self):
        wrote = self.data is not None and self.data!=self.sentinel
        return (8,"desktop","none",self.data is not None) if wrote else (7,"probe","none",self.data is not None)

class FakeUI:
    def __init__(self, clip, ordinal, mode, dom):
        self.clip,self.ordinal,self.mode,self.dom = clip,ordinal,mode,dom
        self.clicks, self.arms, self.finishes = [], [], 0
        self.search = None

    def query(self, phase, *args):
        if phase=="copy-diagnostic-arm":
            self.arms.append(args)
            return True
        if phase=="copy-diagnostic-finish":
            self.finishes += 1
            return self.dom
        if phase=="layout": return {"body":c.BODIES,"tail":c.TAILS}
        if phase=="search":
            self.search=args[0]
            return True
        if phase=="search-result":
            return [self.search,"P" if self.search==c.TAILS[0] else "CODE","1 / 1"]
        if phase=="source-value": return c.SOURCE
        if phase=="runtime": return True
        raise AssertionError(phase)

    def click(self, phase, *args):
        if phase in ("history-button","source-button"): return
        i = len(self.clicks)
        expected = COPS[i]
        self.clicks.append((phase,*args))
        assert (phase,args[0])==expected[:2]
        if i!=self.ordinal:
            self.clip.data=expected[2]
        elif self.mode=="w3c":
            raise ValueError("webdriver-http-status")
        elif self.mode=="wrong-block":
            self.clip.data=c.BODIES[0]
        elif self.mode=="normalized":
            self.clip.data=c.SOURCE.replace("\r\n","\n")
        elif self.mode=="nonfixture":
            self.clip.data="UNEXPECTED-CONTENTS"

def control(ordinal=None, mode=None, dom=DOM):
    clip=FakeClipboard(mode)
    ui=FakeUI(clip,ordinal,mode,dom)
    saved=(c.wait_for,d.wait_for,d.passive_exact)
    fake_time=[0.0]
    def delay(dt): fake_time[0]+=dt
    d.passive_exact=lambda baseline,peek,read:passive_exact(baseline,peek,read,clock=lambda:fake_time[0],delay=delay)
    def once_original(tag,check,seconds):
        if tag=="clipboard-sentinel-not-readable": assert seconds==3
        if tag.startswith("clipboard-exact-bytes-not-observed-"): assert seconds==5
        if not check(): raise ValueError(tag)
    c.wait_for=d.wait_for=once_original
    out=io.StringIO()
    result=None
    try:
        with redirect_stdout(out):
            try:
                c.accept_transcript(ui,clip)
            except ValueError as exc:
                result=str(exc)
    finally:
        c.wait_for,d.wait_for,d.passive_exact=saved
    wire=out.getvalue()
    assert "left-paragraph" not in wire and "right-paragraph" not in wire and "UNEXPECTED-CONTENTS" not in wire
    rows=[json.loads(line) for line in wire.splitlines()]
    assert len(rows)==1
    row=rows[0]
    if ordinal is None:
        assert result is None and row["result"]=="NATIVE_TRANSCRIPT_ORACLES" and row["differingSentinels"]==5
        assert ui.clicks==ui.arms==[entry[:2] for entry in COPS] and ui.finishes==5
        assert clip.seeds==5 and clip.reads==10
        return row
    if mode in ("seed-write","seed-verify"):
        assert not ui.clicks and not ui.arms and not ui.finishes
        assert clip.seeds==1 and clip.reads==int(mode=="seed-verify")
        assert result==("clipboard-sentinel-write" if mode=="seed-write" else "clipboard-sentinel-not-readable")
    else:
        phase,index,_=COPS[ordinal]
        assert ui.clicks==ui.arms==[entry[:2] for entry in COPS[:ordinal+1]]
        assert ui.finishes==ordinal+1 and clip.seeds==ordinal+1
        assert result==("webdriver-http-status" if mode=="w3c" else f"clipboard-exact-bytes-not-observed-{phase}-{index}")
        assert row["action"]==phase and row["index"]==index and row["priorExactCopies"]==ordinal
        assert clip.reads==2*(ordinal+1)-int(mode=="w3c")
    assert row["result"]=="WIN546_FIRST_COPY_FAILURE"
    return row

control()
for ordinal in range(5):
    row=control(ordinal,"stale")
    assert row["dom"]==DOM and row["failedStage"]=="exact-byte-poll"
    assert row["lastPayloadShape"]["sentinel"] is True and row["sequenceChanges"]==0 and row["exactReads"]==1
for mode,stage in [("seed-write","sentinel-write"),("seed-verify","sentinel-verify"),("w3c","w3c-click")]:
    row=control(0,mode)
    assert row["failedStage"]==stage and not row["w3cClickReturned"]
assert control(2,"wrong-block")["lastPayloadShape"]["differentKnownCopy"]=="block-0"
assert control(4,"normalized")["lastPayloadShape"]["hasCRLF"] is False
assert control(1,"nonfixture",{**DOM,"forbiddenText":"UNEXPECTED-CONTENTS"})["dom"] is None
print("LOCAL_ONLY all 5 actions and their first-failure boundaries; 7 additional success, fault and privacy controls; no retries")
