"""Fail closed unless exactly one product oracle and the final native receipt match the pins."""
import json
from pathlib import Path
import sys
from native_common import BODIES, HEAD, RENDERED, SOURCE, TREE, require

def check(rows, renderer, app, archive):
    require(renderer in ("WebKitGTK","WebView2"),"unknown-renderer")
    expected_os = renderer == "WebKitGTK"
    codec = "utf-8" if expected_os else "utf-16-le"
    lengths = [len(text.encode(codec)) for text in [*BODIES, RENDERED, SOURCE]]
    oracle = [x for x in rows if x.get("result")=="NATIVE_TRANSCRIPT_ORACLES"]
    pass_rows = [x for x in rows if x.get("result")=="NATIVE_SAVED_TRANSCRIPT_PASS"]
    require(len(oracle)==1 and len(pass_rows)==1 and pass_rows[0]==rows[-1]
            and not any(x.get("result")=="NATIVE_SAVED_TRANSCRIPT_NOT_ESTABLISHED" for x in rows),"missing-native-product-receipt")
    match = dict(exactOSClipboardBytes=lengths,clipboardEncoding=codec,differingSentinels=5,
                 exactFormattedCopy=True,exactMarkdownCRLF=True,exactSourceCRLF=True,
                 followingParagraphSearch=True,lineAndParagraphSeparatorCodeSearch=True,ompAvailable=False,resumeClicks=0)
    require(all(type(oracle[0].get(k)) is type(v) and oracle[0][k]==v for k,v in match.items()),"incomplete-native-oracle")
    expected = dict(head=HEAD,tree=TREE,appSha256=app,sourceArchiveSha256=archive,renderer=renderer,
                    noCliFallback=True,cliInvoked=False,resumeClicks=0,historyUnchanged=True,
                    ownedProcesses=True,productProof=True,manualInput=False,localRejectingProxy=True,
                    osWideEgressProven=expected_os,loopbackOnlyNamespace=expected_os)
    require(all(type(rows[-1].get(k)) is type(v) and rows[-1][k]==v for k,v in expected.items()),"incomplete-native-product-receipt")

if __name__ == "__main__":
    path, renderer, app, archive = sys.argv[1:]
    payload = Path(path).read_bytes()
    require(len(payload)<=16384,"receipt-too-large")
    check([json.loads(line) for line in payload.decode("utf-8-sig").splitlines()], renderer, app, archive)
    print("PR546_NATIVE_RECEIPT_VERIFIED")
