"""Reject preflight-only/partial runs; require exactly one oracle and final native receipt."""
import json
from pathlib import Path
import re
import sys
from native_common import ARCHIVE_SHA, HEAD, ORACLES, TREE, require

def check(rows, renderer, app, archive):
    require(renderer in ("WebKitGTK","WebView2"),"unknown-renderer")
    require(archive == ARCHIVE_SHA and re.fullmatch(r"[a-f0-9]{64}", app),"wrong-product-digest")
    linux = renderer == "WebKitGTK"
    oracle = [x for x in rows if x.get("result")=="NATIVE_AUDIO_TRANSCRIPT_ORACLES"]
    passed = [x for x in rows if x.get("result")=="NATIVE_AUDIO_TRANSCRIPT_PASS"]
    require(len(oracle)==1 and len(passed)==1 and passed[0] is rows[-1]
            and not any(x.get("result")=="NATIVE_AUDIO_TRANSCRIPT_NOT_ESTABLISHED" for x in rows),
            "missing-native-product-receipt")
    def matches(row, expected):
        return all(type(row.get(k)) is type(v) and row[k]==v for k,v in expected.items())
    require(matches(oracle[0],ORACLES),"incomplete-native-oracle")
    expected = dict(head=HEAD,tree=TREE,appSha256=app,sourceArchiveSha256=archive,renderer=renderer,
                    noCliFallback=True,cliInvoked=False,resumeClicks=0,historyUnchanged=True,
                    ownedProcesses=True,productProof=True,manualInput=False,localRejectingProxy=True,
                    osWideEgressProven=linux,loopbackOnlyNamespace=linux)
    receipt = passed[0]
    require(matches(receipt,expected) and type(receipt.get("historyBytes")) is int
            and 0 < receipt["historyBytes"] <= 8192
            and re.fullmatch(r"[a-f0-9]{64}",receipt.get("historySha256","")),
            "incomplete-native-product-receipt")

if __name__ == "__main__":
    path, renderer, app, archive = sys.argv[1:]
    payload = Path(path).read_bytes()
    require(len(payload)<=16384,"receipt-too-large")
    check([json.loads(line) for line in payload.decode("utf-8-sig").splitlines()], renderer, app, archive)
    print("PR547_NATIVE_RECEIPT_VERIFIED")
