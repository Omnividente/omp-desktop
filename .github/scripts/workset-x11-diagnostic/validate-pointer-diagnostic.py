#!/usr/bin/env python3
"""Verify exact bounded diagnostic evidence, never claim product acceptance."""
import json,math,os
from pathlib import Path
H="ffb248f08cbca1f33e8ae181366bd24bae796665";T="6dccabdefbe4902268b4fdf27d7dc45eebe5ca4f"
def need(ok,code):
    if not ok: raise RuntimeError(code)
def ints(v,n,lo,hi):return type(v) is list and len(v)==n and all(type(x) is int and lo<=x<=hi for x in v)
def chain(v,root):return type(v) is list and 1<=len(v)<=16 and ints(v,len(v),1,0xffffffff) and len(set(v))==len(v) and v[-1]==root
def validate_new(n):
    owner,root=n["owner"],n["root"];need(type(owner) is int and type(root) is int and owner!=root and 0<owner<=0xffffffff and 0<root<=0xffffffff,"new-owner")
    need(chain(n["ownerChain"],root) and n["ownerChain"][0]==owner,"owner-chain")
    need(ints(n["size"],2,1,4096) and type(n["border"]) is int and 0<=n["border"]<=128,"owner-size")
    need(ints(n["origin"],2,-4096,4096) and ints(n["expectedRoot"],2,-4096,4096) and ints(n["actualRoot"],2,0,4096),"root-points")
    need(type(n["local"]) is list and len(n["local"])==2 and all(type(x) in (int,float) and math.isfinite(x) and -4096<=x<=4096 for x in n["local"]),"local-point")
    rounded=[math.floor(x+.5) for x in n["local"]];need(n["roundedLocal"]==rounded,"local-round")
    need(ints(n["xresVersion"],2,0,100) and tuple(n["xresVersion"])>=(1,2),"xres-version")
    need(set(n["predicates"])=={"ownerPid","localInside","translated","rootPointExact","pointerOwned","focusOwned"} and all(type(x) is bool for x in n["predicates"].values()),"new-predicates")
    p=n["predicates"];need(p["ownerPid"] is True,"actual-owner-pid")
    need(p["rootPointExact"]==(n["actualRoot"]==n["expectedRoot"]),"root-predicate")
    need(p["translated"]==(n["expectedRoot"]==[n["origin"][i]+rounded[i] for i in range(2)]),"translated-predicate")
    need(p["localInside"]==all(0<=n["local"][i]<n["size"][i] and 0<=rounded[i]<n["size"][i] for i in range(2)),"inside-predicate")
    for kind in ("pointer","focus"):
        q=n[kind];need(set(q)=={"relation","chain","sameClient","pidClass","owned"} and type(q["sameClient"]) is bool and type(q["owned"]) is bool,"relation-shape")
        if not q["chain"]:
            need(kind=="focus" and q=={"relation":"none","chain":[],"sameClient":False,"pidClass":"none","owned":False},"no-concrete-focus")
        else:
            need(chain(q["chain"],root),"actual-chain")
            tip=q["chain"][0];inside=owner in q["chain"];need(q["pidClass"] in ("root","owner","foreign","unknown"),"pid-class")
            if tip==root:expected="root";need(q["pidClass"]=="root" and not q["sameClient"],"root-class")
            elif tip==owner:expected="client"
            elif inside:expected="child"
            elif tip in n["ownerChain"]:expected="ancestor-frame"
            elif q["sameClient"] or q["pidClass"]=="owner":expected="same-client-outside"
            else:expected="foreign"
            need(q["relation"]==expected and q["owned"]==(inside and (q["sameClient"] or q["pidClass"]=="owner")),"ownership-predicate")
        need(p[kind+"Owned"]==q["owned"],"owned-flag")
    need(n["accepted"]==all(p.values()),"new-accepted")

def validate_old(o,n):
    need(o["parsed"] is True,"actual-old-parser")
    need(ints(o["origin"],2,-4096,4096) and ints(o["size"],2,1,4096) and ints(o["rootPoint"],2,0,4096) and type(o["window"]) is int and 0<=o["window"]<=0xffffffff and type(o["screen"]) is int,"old-shape")
    ox,oy=o["origin"];w,h=o["size"];px,py=o["rootPoint"];x,y=n["local"];ix,iy=n["roundedLocal"]
    expected={"screenZero":o["screen"]==0,"windowPositive":o["window"]>0,"windowExact":o["window"]==n["owner"],"localFinite":True,"sizePositive":w>0 and h>0,
              "insideLocal":0<=x<w and 0<=y<h,"rootInsideOuter":ox<=px<ox+w and oy<=py<oy+h,"rootXWithinOne":abs(px-(ox+ix))<=1,"rootYWithinOne":abs(py-(oy+iy))<=1}
    need(o["predicates"]==expected and o["accepted"]==all(expected.values()),"old-predicates")
    # Cross-check two actual independent pointer readbacks, not a cursor guess.
    need(o["rootPoint"]==n["actualRoot"],"pointer-sample-race")

def validate(r):
    need(r["source"]==H and r["tree"]==T and r["diagnosticOnly"] is True and r["productTest"] is False and r["status"]=="diagnostic-complete" and r["attempt"]=="1","identity")
    need(r["packages"]["libwebkit2gtk-4.1-0"]=="2.52.6-0ubuntu0.24.04.2" and r["packages"]["xdotool"]=="1:3.20160805.1-5build1","stock-package")
    need([v["variant"] for v in r["stock"]]==["decorated","undecorated"],"stock-variants")
    observations=[]
    for v in r["stock"]:
        need(v["owner"]["engine"]=="2.52.6" and v["owner"]["ephemeral"] is True and type(v["owner"]["pid"]) is int and v["owner"]["pid"]>0 and v["owner"]["variant"]==v["variant"] and v["viewport"]==[1400,880,1] and v["focus"] is True and v["normalClose"] is True,"native-stock")
        need([a["id"] for a in v["points"]]==[0,1,2],"stock-points")
        for a in v["points"]:
            n=a["new"];d=a["dom"];validate_new(n);validate_old(a["old"],n)
            need(n["accepted"] is True and n["owner"]==v["owner"]["xid"] and n["size"]==[1400,880] and d["disabled"] is True and d["opacity"]==.48 and d["hit"] is True and d["w"]>0 and d["h"]>0 and n["local"]==[d["x"]+d["w"]/2,d["y"]+d["h"]/2],"actual-stock-point")
            observations.append(a)
        validate_new(v["wrongPoint"]);need(v["wrongPoint"]["predicates"]["rootPointExact"] is False and v["wrongPoint"]["accepted"] is False,"wrong-point")
    topo=r["topology"];need(topo["orderedDecoyFirst"] is True and len(topo["positive"])==2,"heuristic-topology")
    for i,a in enumerate(topo["positive"]):
        validate_new(a["new"]);validate_old(a["old"],a["new"]);need(a["new"]["accepted"] is True and a["new"]["pointer"]["relation"]==["client","child"][i],"owned-topology-point")
        observations.append(a)
    for k,rel in {"sibling":"same-client-outside","foreign":"foreign","frame":"ancestor-frame","root":"root"}.items():
        n=topo["negative"][k];validate_new(n);need(n["predicates"]["rootPointExact"] is True and n["pointer"]["relation"]==rel and n["pointer"]["owned"] is False and n["accepted"] is False,"negative-owner")
    need(topo["negative"]["sibling"]["pointer"]["sameClient"] is True and topo["negative"]["foreign"]["pointer"]["pidClass"]=="foreign","negative-distinct")
    stock_failed=any(not a["old"]["accepted"] for a in observations[:6]);topo_failed=any(not a["old"]["accepted"] for a in observations[6:])
    need(r["oldFailureReproduced"]==(stock_failed or topo_failed) and r["stockOldFailureReproduced"]==stock_failed and r["topologyOldFailureReproduced"]==topo_failed,"old-failure-class")
if __name__=="__main__":
    p=Path(os.environ["RUNNER_TEMP"])/"workset-x11-evidence"/"pointer-diagnostic.json";need(p.is_file() and p.stat().st_size<=200000,"receipt-bound")
    r=json.loads(p.read_bytes());need(r["witness"]==os.environ["GITHUB_SHA"] and r["run"]==os.environ["GITHUB_RUN_ID"],"run")
    validate(r)
    print("Actual stock/owned X11 observations verified; old failure reproduced =",r["oldFailureReproduced"],"(stock =",r["stockOldFailureReproduced"],"topology =",r["topologyOldFailureReproduced"],"). Not Desktop acceptance.")
