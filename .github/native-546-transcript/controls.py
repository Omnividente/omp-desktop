"""Local controls: never launches Desktop or touches any clipboard."""
from copy import deepcopy
from pathlib import Path
import tempfile
import os
import signal
import subprocess
import sys

import check_result as verdict
import linux_identity
import native_common as c
import probe
import windows_native
import win_clipboard

def reject(fn, reason):
    try:
        fn()
    except ValueError as e:
        assert str(e)==reason, (str(e),reason)
    else:
        raise AssertionError("unexpected-positive: "+reason)

class FakeClipboard:
    encoding = "utf-16-le"
    def seed(self,s): self.contents=s.encode(self.encoding)
    def read(self): return self.contents

class FakeUI:
    def __init__(self,clipboard,out):
        self.clipboard, self.out = clipboard,out
    def click(self,_phase,_index):
        if self.out is not None:
            self.clipboard.contents=self.out.encode(self.clipboard.encoding)

with tempfile.TemporaryDirectory() as d:
    p=Path(d).resolve()
    root=p/"fixture"
    root.mkdir()
    f,digest=c.fixture(root)
    assert c.retained_file(f,digest)[2] == f.stat().st_size
    assert b"\\r\\n" in f.read_bytes() and "\u2028".encode() in f.read_bytes() and "\u2029".encode() in f.read_bytes()
    settings,anchors,sha=c.seed(root,False)
    c.verify_seed(settings,anchors,sha)
    assert "ompExecutable" not in settings.read_text("utf-8")
    app=root/"workspace"/"omp-desktop"
    env={"PATH":str(root/"tmp")}
    c.no_cli(root,app,env)
    key=root/"tmp"/"omp"
    key.touch()
    reject(lambda:c.no_cli(root,app,env),"unexpected-omp-cli-fallback")
    key.unlink()
    with f.open("ab") as out: out.write(b"\n")
    reject(lambda:c.retained_file(f,digest),"synthetic-file-digest-changed")
print("LOCAL_ONLY fixture-identity-crlf-unicode-no-cli-and-file-mutation")

for encoding in ("utf-8","utf-16-le"):
    assert c.clipboard_matches(c.SOURCE.encode(encoding),c.SOURCE,encoding)
    assert not c.clipboard_matches(c.SOURCE.replace("\r\n","\n").encode(encoding),c.SOURCE,encoding)
    assert not c.clipboard_matches(c.BODIES[1].replace("\u2028  ","\u2028").encode(encoding),c.BODIES[1],encoding)
    assert not c.clipboard_matches(c.BODIES[2].replace("\u2029  ","\u2029").encode(encoding),c.BODIES[2],encoding)
    assert not c.clipboard_matches(c.BODIES[0].rstrip("\n").encode(encoding),c.BODIES[0],encoding)
box = FakeClipboard()
assert c.clipboard_copy(FakeUI(box,c.SOURCE),box,"copy-markdown",0,c.SOURCE)==len(c.SOURCE.encode(box.encoding))
original=c.wait_for
def immediate(code,fn,seconds):
    if not fn(): raise ValueError(code)
c.wait_for=immediate
try:
    reject(lambda:c.clipboard_copy(FakeUI(box,None),box,"copy-markdown",0,c.SOURCE),
           "clipboard-exact-bytes-not-observed-copy-markdown-0")
    reject(lambda:c.clipboard_copy(FakeUI(box,c.SOURCE.replace("\r\n","\n")),box,"copy-markdown",0,c.SOURCE),
           "clipboard-exact-bytes-not-observed-copy-markdown-0")
finally:
    c.wait_for=original
print("LOCAL_ONLY sentinel-negative-stale-and-normalized-copy-for-both-byte-encodings")

for renderer,oswide,encoding in (("WebKitGTK",True,"utf-8"),("WebView2",False,"utf-16-le")):
    binary, archive = "1"*64, "2"*64
    rows=[
    dict(result="NATIVE_TRANSCRIPT_ORACLES",exactOSClipboardBytes=[len(t.encode(encoding)) for t in
         [*c.BODIES,c.RENDERED,c.SOURCE]],clipboardEncoding=encoding,differingSentinels=5,exactFormattedCopy=True,
         exactMarkdownCRLF=True,exactSourceCRLF=True,followingParagraphSearch=True,lineAndParagraphSeparatorCodeSearch=True,
         ompAvailable=False,resumeClicks=0),
    dict(result="NATIVE_SAVED_TRANSCRIPT_PASS",head=c.HEAD,tree=c.TREE,appSha256=binary,sourceArchiveSha256=archive,
         renderer=renderer,noCliFallback=True,cliInvoked=False,resumeClicks=0,historyUnchanged=True,
         ownedProcesses=True,productProof=True,manualInput=False,localRejectingProxy=True,
         osWideEgressProven=oswide,loopbackOnlyNamespace=oswide)]
    verdict.check(rows,renderer,binary,archive)
    for i,k,v in [(0,"ompAvailable",True),(0,"differingSentinels",4),(0,"followingParagraphSearch",False),
                  (0,"lineAndParagraphSeparatorCodeSearch",False),(1,"historyUnchanged",False),(1,"appSha256","3"*64),
                  (1,"resumeClicks",1),(1,"osWideEgressProven",not oswide)]:
        mutated=deepcopy(rows)
        mutated[i][k]=v
        error="incomplete-native-oracle" if i==0 else "incomplete-native-product-receipt"
        reject(lambda:verdict.check(mutated,renderer,binary,archive),error)
    reject(lambda:verdict.check(rows + [rows[-1]],renderer,binary,archive),"missing-native-product-receipt")
print("LOCAL_ONLY receipt-controls-both-platforms-no-native-run")

if sys.platform == "linux":
    with tempfile.TemporaryDirectory() as d:
        with c.process([sys.executable,"-c","import time;time.sleep(20)"], cwd=d,
                       env={"PATH":"/usr/bin:/bin"}, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL) as child:
            assert os.getpgid(child.pid) == child.pid
        assert child.returncode in (-signal.SIGTERM,-signal.SIGKILL)
    print("LOCAL_ONLY owned-process-group-cleanup")
