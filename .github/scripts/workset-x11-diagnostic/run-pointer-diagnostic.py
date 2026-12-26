#!/usr/bin/env python3
"""Actual owned X11/stock WebKitGTK diagnostic, not native Desktop acceptance."""
import importlib.util
import json
import math
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import time

base=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("x11_owner",base/"x11-owner.py")
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
X11=mod.X11;need=mod.need;old_predicates=mod.old_predicates
H="ffb248f08cbca1f33e8ae181366bd24bae796665"
T="6dccabdefbe4902268b4fdf27d7dc45eebe5ca4f"
REF="refs/heads/dot/proof-named-worksets-x11-diagnostic-once"

def command(file,*args):
    v=subprocess.run([file,*map(str,args)],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10,check=True)
    need(len(v.stdout)<=16384,"command-size")
    return v.stdout.decode("utf-8","strict").strip()

def x(*args):return command("/usr/bin/xdotool",*args)
def wininfo(owner):return command("/usr/bin/xwininfo","-id",owner)
def pkg(name):return command("/usr/bin/dpkg-query","-W","-f=${Version}",name)

class Reader:
    def __init__(self,proc):self.proc=proc;self.pending=b""
    def take(self,check,timeout=8):
        end=time.monotonic()+timeout
        while time.monotonic()<end:
            if b"\n" in self.pending:
                raw,self.pending=self.pending.split(b"\n",1)
                need(0<len(raw)<=4096,"app-frame-bound")
                r=json.loads(raw.decode("utf-8","strict"));need(r.get("kind")!="error","app-frame-error")
                if check(r):return r
                continue
            if select.select([self.proc.stdout],[],[],.1)[0]:
                v=os.read(self.proc.stdout.fileno(),8192);need(v,"app-exited");self.pending+=v;need(len(self.pending)<=32768,"app-pending-bound")
        raise RuntimeError("app-frame-timeout")

def exact_move(observer,owner,pid,cx,cy,twice=True):
    # Same actual R3 movement and observation commands (no press).
    need(x("getwindowfocus")==str(owner) and x("getwindowpid",owner)==str(pid),"owned-focus")
    ix,iy=math.floor(cx+.5),math.floor(cy+.5)
    x("mousemove","--window",owner,ix,iy)
    if twice:x("mousemove","--window",owner,ix,iy)
    info=wininfo(owner);loc=x("getmouselocation","--shell")
    old=old_predicates(info,loc,cx,cy,owner);new=observer.observe(owner,pid,cx,cy)
    return {"old":old,"new":new}

def close_proc(proc,owner=None):
    if proc.poll() is not None:return
    if owner is not None:
        try:
            need(x("getwindowpid",owner)==str(proc.pid),"close-owner")
            x("windowactivate","--sync",owner);need(x("getwindowfocus")==str(owner),"close-focus")
            x("key","alt+F4");need(proc.wait(timeout=8)==0,"normal-close")
            return
        except Exception:
            # A diagnostic failure may still dispose only the exact owned
            # process group. Never turn this into a normal-close receipt.
            if proc.poll() is None:os.killpg(proc.pid,signal.SIGTERM)
            try:proc.wait(timeout=4)
            except subprocess.TimeoutExpired:os.killpg(proc.pid,signal.SIGKILL);proc.wait()
            raise
    # Failure before verified owner window was known: only the owned
    # diagnostic subprocess group is disposed, no normal-close claim.
    os.killpg(proc.pid,signal.SIGTERM)
    try:proc.wait(timeout=5)
    except subprocess.TimeoutExpired:os.killpg(proc.pid,signal.SIGKILL);proc.wait()

def stock_variant(observer,variant):
    p=subprocess.Popen([sys.executable,str(base/"stock-pointer-app.py"),variant],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,start_new_session=True)
    owner=None
    try:
        frames=Reader(p)
        r=frames.take(lambda r:r.get("kind")=="owner")
        need(r["pid"]==p.pid and r["engine"]=="2.52.6" and r["ephemeral"] is True and r["variant"]==variant,"stock-engine")
        owner=r["xid"];deadline=time.monotonic()+8
        while True:
            try:found=x("search","--all","--onlyvisible","--pid",p.pid,"--name","^OMP X11 Pointer "+variant+"$")
            except subprocess.CalledProcessError as err:
                need(err.returncode==1,"stock-window-search");found=""
            if found:
                need(found==str(owner) and x("getwindowpid",owner)==str(p.pid),"stock-window");break
            need(time.monotonic()<deadline and p.poll() is None,"stock-window-timeout");time.sleep(.1)
        x("windowactivate","--sync",owner)
        def ready(r):
            return r.get("kind")=="geometry" and r["frame"]["viewport"]==[1400,880,1] and r["frame"]["focus"] is True
        try:g=frames.take(ready,4)["frame"]
        except RuntimeError as err:
            need(str(err)=="app-frame-timeout","stock-frame")
            # A single owned blank-page focus click if stock GTK did not
            # initially transfer document focus on WM activation. No disabled
            # control or arbitrary window is clicked.
            a=exact_move(observer,owner,p.pid,12,12,False)
            need(a["new"]["accepted"],"blank-focus-owner")
            x("click",1);g=frames.take(ready,5)["frame"]
        need(all(a["hit"] is True and a["disabled"] is True and a["opacity"]==.48 for a in g["rects"]),"stock-dom")
        rows=[]
        for i,rect in enumerate(g["rects"]):
            cx=rect["x"]+rect["w"]/2;cy=rect["y"]+rect["h"]/2
            a=exact_move(observer,owner,p.pid,cx,cy)
            need(a["new"]["accepted"],"stock-new-pointer")
            rows.append({"id":i,"dom":rect,**a})
        last=rows[-1]["new"];wrong=observer.observe(owner,p.pid,last["local"][0]-10,last["local"][1])
        need(wrong["predicates"]["rootPointExact"] is False and wrong["accepted"] is False,"wrong-point-accepted")
        close_proc(p,owner);owner=None
        return {"variant":variant,"owner":r,"viewport":g["viewport"],"focus":g["focus"],"points":rows,"wrongPoint":wrong,"normalClose":True}
    finally:
        if p.poll() is None:
            try:close_proc(p,owner)
            except Exception:
                if p.poll() is None:os.killpg(p.pid,signal.SIGKILL);p.wait()

def topology(observer):
    root=observer.root
    wrapper=observer.owned_window(root,150,160,780,560,True)
    decoy=observer.owned_window(wrapper,20,20,100,100)
    leaf=observer.owned_window(decoy,5,5,20,20)
    target=observer.owned_window(wrapper,240,200,300,200)
    child=observer.owned_window(target,130,100,80,70)
    sibling=observer.owned_window(wrapper,240,200,300,200)
    foreign=None
    try:
        observer.mark_client(target)
        for w in [leaf,decoy,child,target]:observer.map(observer.d,w)
        observer.raise_map(observer.d,wrapper);observer.set_owner_focus(target)
        order=observer.parent_children(wrapper)[1]
        need(order.index(decoy)<order.index(target) and observer.parent_children(decoy)[1]==[leaf],"heuristic-test-topology")
        # No _NET_WM_PID required in this controlled unmanaged Xlib topology.
        # XRes proves the exact actual local PID and concrete descendant.
        def move(cx,cy):
            x("mousemove","--window",target,math.floor(cx+.5),math.floor(cy+.5))
            info=wininfo(target);loc=x("getmouselocation","--shell")
            return {"old":old_predicates(info,loc,cx,cy,target),"new":observer.observe(target,os.getpid(),cx,cy)}
        a=move(60,60);b=move(165,135)
        need(a["new"]["accepted"] and a["new"]["pointer"]["relation"]=="client","topology-client")
        need(b["new"]["accepted"] and b["new"]["pointer"]["relation"]=="child","topology-child")
        cx=60;cy=60;pos=move(cx,cy)["new"]["actualRoot"]
        # Same XRes client and local PID, but target is not an ancestor: reject.
        observer.raise_map(observer.d,sibling);observer.ensure()
        neg_sibling=observer.observe(target,os.getpid(),cx,cy)
        need(neg_sibling["predicates"]["rootPointExact"] and neg_sibling["pointer"]["relation"]=="same-client-outside" and neg_sibling["pointer"]["sameClient"] and not neg_sibling["accepted"],"sibling-accepted")
        observer.unmap(observer.d,sibling);observer.ensure()
        # Separate owned synthetic process only, mapped above the exact expected
        # root point. No click. Same coordinates, foreign XRes PID must refuse.
        foreign=subprocess.Popen([sys.executable,__file__,"--foreign",str(pos[0]-15),str(pos[1]-15)],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,stdin=subprocess.PIPE)
        fr=Reader(foreign).take(lambda r:r.get("kind")=="foreign")
        need(fr["pid"]==foreign.pid,"foreign-owner")
        neg_foreign=observer.observe(target,os.getpid(),cx,cy)
        need(neg_foreign["predicates"]["rootPointExact"] and neg_foreign["pointer"]["relation"]=="foreign" and neg_foreign["pointer"]["pidClass"]=="foreign" and not neg_foreign["accepted"],"foreign-accepted")
        foreign.stdin.close();need(foreign.wait(timeout=5)==0,"foreign-close");foreign=None
        # Unmap only the owned target at same point. Owning frame/ancestor (even
        # same client/PID) must not authorize. Then unmap wrapper: root rejects.
        observer.unmap(observer.d,target);observer.ensure()
        neg_frame=observer.observe(target,os.getpid(),cx,cy)
        need(neg_frame["predicates"]["rootPointExact"] and neg_frame["pointer"]["relation"]=="ancestor-frame" and not neg_frame["accepted"],"frame-accepted")
        observer.unmap(observer.d,wrapper);observer.ensure()
        neg_root=observer.observe(target,os.getpid(),cx,cy)
        need(neg_root["predicates"]["rootPointExact"] and neg_root["pointer"]["relation"]=="root" and not neg_root["accepted"],"root-accepted")
        return {"orderedDecoyFirst":True,"positive":[a,b],"negative":{"sibling":neg_sibling,"foreign":neg_foreign,"frame":neg_frame,"root":neg_root}}
    finally:
        if foreign and foreign.poll() is None:
            foreign.stdin.close();foreign.wait(timeout=5)
        observer.destroy(observer.d,wrapper);observer.ensure()

def foreign():
    need(len(sys.argv)==4,"foreign-args")
    x0,y0=map(int,sys.argv[2:]);need(0<=x0<1680-30 and 0<=y0<1050-30,"foreign-point")
    o=X11();w=o.owned_window(o.root,x0,y0,30,30,True);o.raise_map(o.d,w);o.ensure()
    print(json.dumps({"kind":"foreign","pid":os.getpid(),"xid":w}),flush=True)
    need(sys.stdin.buffer.read(1)==b"","foreign-stop");o.destroy(o.d,w);o.ensure();o.close()

if sys.argv[1:2]==["--foreign"]:foreign();raise SystemExit(0)

def main():
    e=os.environ
    need(e.get("GITHUB_ACTIONS")=="true" and e.get("RUNNER_ENVIRONMENT")=="github-hosted" and e.get("RUNNER_OS")=="Linux" and e.get("RUNNER_ARCH")=="X64" and e.get("GITHUB_REPOSITORY")=="Omnividente/omp-desktop" and e.get("GITHUB_REF")==REF and e.get("GITHUB_EVENT_NAME")=="push" and e.get("GITHUB_RUN_ATTEMPT")=="1" and e.get("SOURCE_SHA")==H and e.get("SOURCE_TREE")==T,"hosted-identity")
    need(e.get("DISPLAY","").startswith(":") and e.get("HOME") and Path(e["HOME"]).is_relative_to(Path(e["RUNNER_TEMP"])),"isolated-display-profile")
    r={"diagnosticOnly":True,"productTest":False,"source":H,"tree":T,"witness":e["GITHUB_SHA"],"run":e["GITHUB_RUN_ID"],"attempt":"1","status":"running","stock":[]}
    out=Path(e["RUNNER_TEMP"])/"workset-x11-evidence"/"pointer-diagnostic.json"
    def save():out.write_text(json.dumps(r,indent=2,ensure_ascii=True,allow_nan=False))
    save();o=None;phase="packages"
    try:
        r["packages"]={k:pkg(k) for k in ["libwebkit2gtk-4.1-0","xdotool","libgtk-3-0t64","libxres1","xvfb","x11-utils","openbox"]}
        need(r["packages"]["libwebkit2gtk-4.1-0"]=="2.52.6-0ubuntu0.24.04.2" and r["packages"]["xdotool"]=="1:3.20160805.1-5build1","stock-package")
        phase="display";o=X11()
        for v in ["decorated","undecorated"]:phase=v;r["stock"].append(stock_variant(o,v));save()
        phase="owned-topology";r["topology"]=topology(o);save()
        r["oldFailureReproduced"]=any(not a["old"]["accepted"] and a["new"]["accepted"] for a in [*(p for v in r["stock"] for p in v["points"]),*r["topology"]["positive"]])
        r["stockOldFailureReproduced"]=any(not a["old"]["accepted"] for v in r["stock"] for a in v["points"])
        r["topologyOldFailureReproduced"]=any(not a["old"]["accepted"] for a in r["topology"]["positive"])
        r["status"]="diagnostic-complete";save()
    except Exception as err:
        code=str(err);r["status"]="failed";r["phase"]=phase;r["code"]=code if len(code)<64 and all(c.isascii() and (c.islower() or c.isdigit() or c=="-") for c in code) else "diagnostic-error";save();raise SystemExit(1)
    finally:
        if o:o.close()
if __name__=="__main__":main()
