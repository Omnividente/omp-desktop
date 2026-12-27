"""Prototype-only controller: exact installed stock OMP + actual Desktop test binary.
No live profile, no provider credentials, no prompt. For native CI use a separately
reviewed isolated/offline runner; --offline does NOT enforce a network firewall.
The prototype refuses to run unless caller explicitly selects the witnessed runner.
Production must use Desktop's existing contained child runner, not this script.
"""
from pathlib import Path
import argparse, base64, ctypes, hashlib, json, os, platform, re, secrets, signal
import subprocess as sp, socket, threading, time
from contained_child import Child,prepare,verify_cleanup

if not __debug__:raise RuntimeError("optimized Python refuses proof")

SCHEMA=2
FILES=("agent/mcp.json","agent/.mcp.json","project/.omp/mcp.json","project/.omp/.mcp.json","project/mcp.json","project/.mcp.json")
ORDER=(2,3,0,1,4,5)
PREFIX="omp-desktop-cap-probe"
KIT=Path(__file__).resolve().parent

def sha(path):
    h=hashlib.sha256()
    with Path(path).open("rb") as f:
        while b:=f.read(1048576):h.update(b)
    return h.hexdigest()
def name(s):return PREFIX+"-"+s
def demo(key, enabled=True, origin="https://probe.invalid/"):return {"type":"http","url":origin+key,"enabled":enabled}
def fixture_docs(origin):
    def d(key,enabled=True):return demo(key,enabled,origin)
    out=[{"witness":{"source":i,"preserve":True},"mcpServers":{name("order"):d("order-"+str(i)),name("fallthrough"):d("fallthrough-"+str(i)),name("only-"+str(i)):d("only-"+str(i))}}for i in range(6)]
    out[2]["mcpServers"][name("shadow-disabled")]=d("shadow-disabled-project",False)
    out[0]["mcpServers"][name("shadow-disabled")]=d("shadow-disabled-user")
    out[2]["mcpServers"][name("forced")]=d("forced-project",False)
    out[2]["mcpServers"][name("denied")]=d("denied-project")
    out[0]["enabledServers"]=[name("forced"),name("denied")]
    out[0]["disabledServers"]=[name("denied")]
    for i in range(6):
        for j in range(i+1,6):
            suffix=f"pair-{i}-{j}"
            out[i]["mcpServers"][name(suffix)]=d(f"{suffix}-{i}")
            out[j]["mcpServers"][name(suffix)]=d(f"{suffix}-{j}")
    return out
def atomic_new(path, value):
    tmp=path.with_name("."+path.name+"."+secrets.token_hex(8))
    # Same-directory no-replace complete publication: never expose partial bytes.
    try:
        with tmp.open("x",encoding="utf-8") as f:json.dump(value,f,separators=(",",":"))
        os.link(tmp,path)
    finally:
        if tmp.exists():tmp.unlink()
def read_json(path):
    if path.stat().st_size>32768:raise ValueError("oversized reply")
    return json.loads(path.read_text(encoding="utf-8"))
def wait_json(path, deadline, alive=lambda:True, failed=None):
    while time.monotonic()<deadline:
        if failed and failed.exists():raise RuntimeError("runtime contract probe failed")
        if path.is_file():return read_json(path)
        if not alive():raise RuntimeError("contained proof child exited before receipt")
        time.sleep(0.015)
    raise TimeoutError("proof receipt timeout")
def clean_env(root):
    # No inherited provider, GITHUB, registry auth, proxy, profile or shell init variables.
    keys={"SYSTEMROOT","WINDIR","COMSPEC","SYSTEMDRIVE","PATHEXT","LANG","LC_ALL"}
    e={k:v for k,v in os.environ.items() if k.upper() in keys}
    win=os.name=="nt"
    # Exact executable path used; no lookup in user's PATH or project directory.
    e["PATH"]=(str(Path(e.get("SYSTEMROOT",r"C:\\Windows"))/"System32") if win else "/usr/bin:/bin")
    home=root/"home";home.mkdir()
    temp=root/"temp";temp.mkdir()
    e.update(HOME=str(home),USERPROFILE=str(home),TEMP=str(temp),TMP=str(temp),TMPDIR=str(temp),
             PI_CODING_AGENT_DIR=str(root/"agent"),PI_CONFIG_DIR=".omp")
    if win:
        e["HOMEDRIVE"]=home.drive
        e["HOMEPATH"]="\\"+str(home.relative_to(home.anchor))
    for k in ("APPDATA","LOCALAPPDATA","XDG_CONFIG_HOME","XDG_CACHE_HOME","XDG_DATA_HOME","XDG_STATE_HOME","XDG_RUNTIME_DIR","PI_NATIVES_DIR"):
        p=home/k.lower();p.mkdir();e[k]=str(p)
    return e

def live_modules(pid):
    """Own isolated child only. A matching native build label is not sufficient."""
    if os.name=="nt":
        from ctypes import wintypes
        k=ctypes.WinDLL("kernel32",use_last_error=True)
        ps=ctypes.WinDLL("psapi",use_last_error=True)
        k.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD];k.OpenProcess.restype=wintypes.HANDLE
        k.CloseHandle.argtypes=[wintypes.HANDLE]
        ps.EnumProcessModules.argtypes=[wintypes.HANDLE,ctypes.POINTER(wintypes.HMODULE),wintypes.DWORD,ctypes.POINTER(wintypes.DWORD)]
        ps.GetModuleFileNameExW.argtypes=[wintypes.HANDLE,wintypes.HMODULE,wintypes.LPWSTR,wintypes.DWORD]
        h=k.OpenProcess(0x0400|0x0010,False,pid)
        if not h:raise OSError(ctypes.get_last_error(),"cannot examine isolated module identity")
        try:
            n=2048;arr=(wintypes.HMODULE*n)();size=wintypes.DWORD(0)
            if not ps.EnumProcessModules(h,arr,ctypes.sizeof(arr),ctypes.byref(size)) or size.value>ctypes.sizeof(arr):
                raise OSError("ambiguous loaded module list")
            out=[]
            for mod in arr[:size.value//ctypes.sizeof(wintypes.HMODULE)]:
                buf=ctypes.create_unicode_buffer(32768)
                count=ps.GetModuleFileNameExW(h,mod,buf,len(buf))
                if count==0 or count>=len(buf):raise OSError("module path unavailable")
                out.append(Path(buf.value))
            return out
        finally:k.CloseHandle(h)
    out=[]
    for line in Path(f"/proc/{pid}/maps").read_text().splitlines():
        bits=line.split(maxsplit=5)
        if len(bits)<6:continue
        value=bits[5]
        if not value.startswith("/") or value.endswith(" (deleted)"):continue
        value=re.sub(r"\\([0-7]{3})",lambda m:chr(int(m.group(1),8)),value)
        out.append(Path(value))
    return out

def live_image(pid):
    if os.name!="nt":return Path(f"/proc/{pid}/exe").resolve(strict=True)
    from ctypes import wintypes as w
    k=ctypes.WinDLL("kernel32",use_last_error=True)
    k.OpenProcess.argtypes=[w.DWORD,w.BOOL,w.DWORD];k.OpenProcess.restype=w.HANDLE
    k.CloseHandle.argtypes=[w.HANDLE]
    k.QueryFullProcessImageNameW.argtypes=[w.HANDLE,w.DWORD,w.LPWSTR,ctypes.POINTER(w.DWORD)]
    h=k.OpenProcess(0x1000,False,pid)
    if not h:raise OSError(ctypes.get_last_error(),"cannot examine owned process image")
    try:
        buf=ctypes.create_unicode_buffer(32768);size=w.DWORD(len(buf))
        if not k.QueryFullProcessImageNameW(h,0,buf,ctypes.byref(size)):raise OSError("owned process image unavailable")
        return Path(buf.value).resolve(strict=True)
    finally:k.CloseHandle(h)

def loaded_native(pid, root, stock_binary):
    if live_image(pid)!=stock_binary.resolve(strict=True):raise RuntimeError("wrong live executable image")
    if os.name!="nt":
        mapped=Path(f"/proc/{pid}/exe")
        if not os.path.samestat(mapped.stat(),stock_binary.stat()) or sha(mapped)!=sha(stock_binary):
            raise RuntimeError("live executable image replaced")
    paths={p.resolve(strict=True) for p in live_modules(pid) if p.name.startswith("pi_natives.") and p.suffix==".node"}
    if len(paths)!=1:raise RuntimeError("actual loaded native leaf is missing or ambiguous")
    leaf=next(iter(paths))
    if not leaf.is_relative_to(root):raise RuntimeError("loaded native leaf is outside isolated fixture")
    if os.name!="nt":
        # Verify mapped device/inode, not just a replaced native pathname.
        st=leaf.stat();expected=(os.major(st.st_dev),os.minor(st.st_dev),st.st_ino)
        matches=[]
        for line in Path(f"/proc/{pid}/maps").read_text().splitlines():
            bits=line.split(maxsplit=5)
            if len(bits)<6:continue
            val=re.sub(r"\\([0-7]{3})",lambda m:chr(int(m.group(1),8)),bits[5])
            if val!=str(leaf):continue
            a,b=bits[3].split(":");matches.append((int(a,16),int(b,16),int(bits[4])))
        if not matches or any(x!=expected for x in matches):raise RuntimeError("native mapped file replaced")
    return {"nativeSha256":sha(leaf),"nativeFile":leaf.name,"executableSha256":sha(stock_binary)}

def expected_discovery(include):
    out={"order":"order-2" if include else "order-0","fallthrough":"fallthrough-2" if include else "fallthrough-0"}
    if include:out["forced"]="forced-project"
    else:out["shadow-disabled"]="shadow-disabled-user"
    for i in range(6):
        if include or i<2:out[f"only-{i}"]=f"only-{i}"
        for j in range(i+1,6):
            w=next((x for x in ORDER if x in (i,j) and (include or x<2)),None)
            if w is not None:out[f"pair-{i}-{j}"]=f"pair-{i}-{j}-{w}"
    return out

class Sentinel:
    def __init__(self):
        self.socket=socket.socket();self.socket.bind(("127.0.0.1",0));self.socket.listen(8)
        self.socket.settimeout(.1);self.contacts=0;self.stopped=False
        self.origin=f"http://127.0.0.1:{self.socket.getsockname()[1]}/"
        self.thread=threading.Thread(target=self.listen,daemon=True);self.thread.start()
    def listen(self):
        while not self.stopped:
            try:conn,_=self.socket.accept()
            except TimeoutError:continue
            except OSError:break
            self.contacts+=1;conn.close()
    def close(self):
        self.stopped=True;self.socket.close();self.thread.join(1)
        if self.thread.is_alive() or self.contacts!=0:raise RuntimeError("unexpected synthetic MCP connection")
    def __enter__(self):return self
    def __exit__(self,*_):self.close()

def hosted_guard(root, provenance):
    if os.environ.get("GITHUB_ACTIONS")!="true" or os.environ.get("RUNNER_ENVIRONMENT")!="github-hosted":
        raise RuntimeError("only disposable GitHub-hosted proof runners")
    temp=Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    candidate=root.parent.resolve(strict=True)/root.name
    if not candidate.is_relative_to(temp) or not root.name.startswith("omp-contract-"):
        raise RuntimeError("proof fixture must be new child of disposable runner temp")
    if root.exists():raise RuntimeError("proof fixture already exists")
    for key in ("HOME","USERPROFILE","APPDATA","LOCALAPPDATA"):
        if not os.environ.get(key):continue
        parent=Path(os.environ[key])
        for name in (".omp","omp",".pi",".claude",".codex",".cursor",".config/omp",".local/share/omp",".local/state/omp"):
            if (parent/name).exists():raise RuntimeError("ambient agent/provider profile present")
    if provenance["head"]!=os.environ.get("GITHUB_SHA") or provenance["runId"]!=os.environ.get("GITHUB_RUN_ID") or provenance["runAttempt"]!=os.environ.get("GITHUB_RUN_ATTEMPT"):
        raise RuntimeError("proof checkout/run identity mismatch")
    if os.name!="nt":
        if os.getuid()==0 or os.getuid()!=provenance["runnerUid"] or os.getgid()!=provenance["runnerGid"]:raise RuntimeError("proof must not elevate runtime privileges")
        if os.readlink("/proc/self/ns/net")==provenance["initialNetworkNamespace"] or set(socket.if_nameindex())!={(1,"lo")}:
            raise RuntimeError("Linux proof requires private loopback-only net namespace")
    prepare()

class Probe:
    def __init__(self,root,nonce,child,deadline):
        self.ctl=root/"exchange";self.nonce=nonce;self.child=child;self.seq=0;self.deadline=deadline
        ready=wait_json(self.ctl/"ready.json",min(deadline,time.monotonic()+10),child.alive,self.ctl/"failed.json")
        assert ready=={"schema":SCHEMA,"nonce":nonce,"pid":child.p.pid}
    def send(self,op,**kwargs):
        self.seq+=1;n=f"{self.seq:04}"
        atomic_new(self.ctl/f"request-{n}.json",{"schema":SCHEMA,"nonce":self.nonce,"seq":self.seq,"op":op,**kwargs})
        r=wait_json(self.ctl/f"reply-{n}.json",min(self.deadline,time.monotonic()+4),self.child.alive,self.ctl/"failed.json")
        assert (r.get("schema"),r.get("nonce"),r.get("seq"),r.get("op"))==(SCHEMA,self.nonce,self.seq,op)
        return r

def normalized_doc(p):
    d=read_json(p)
    # Stock writer adds the public $schema URL as metadata. Do not ignore
    # any other field or any server/flag change.
    schema=d.pop("$schema",None)
    if schema is not None:
        assert schema=="https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json"
    return d

def run(root,stock,test_bin,stock_sha,provenance,origin):
    hosted_guard(root,provenance)
    assert stock.is_file() and test_bin.is_file() and sha(stock)==stock_sha
    assert sha(test_bin)==provenance["testBinarySha256"]
    assert re.fullmatch(r"[a-f0-9]{32}",provenance["runNonce"])
    assert sorted(provenance["sourceHashes"])==["contained_child.py","controller.py","desktop-entry.rs","probe-core.mjs","stock-extension.mjs"]
    for filename,digest in provenance["sourceHashes"].items():
        assert Path(filename).name==filename and sha(KIT/filename)==digest
    root.mkdir(mode=0o700,exist_ok=False);root=root.resolve()
    nonce=provenance["runNonce"];(root/"marker").write_text(nonce)
    for rel,doc in zip(FILES,fixture_docs(origin)):
        p=root/rel;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(doc)+"\n",encoding="utf-8")
    (root/"data").mkdir();(root/"exchange").mkdir();(root/"neutral").mkdir()
    env=clean_env(root)
    env.update(OMP_DESKTOP_CONTRACT_ROOT=str(root),OMP_DESKTOP_CONTRACT_NONCE=nonce,
               OMP_DESKTOP_CONTRACT_ORIGIN=origin,W636_ROOT=str(root),W636_NONCE=nonce)
    (root/"agent/config.yml").write_text("enabledModels: []\n",encoding="utf-8")
    (root/"project/.omp/config.yml").write_text("enabledModels: []\n",encoding="utf-8")
    # No prompt, user profile, installed extension, or provider credential.
    # --offline is advisory auxiliary policy, not egress-blocking technology.
    args=[str(stock),"--mode","rpc","--offline","--no-session","--no-extensions","--no-skills",
          "--only-mcp",name("order"),"--trusted-extension",str(KIT/"stock-extension.mjs"),"--cwd",str(root/"project")]
    # Use one stock process and a series of short controlled Rust children.
    evidence=[]
    pths=[root/f for f in FILES]
    def hashes():return [sha(p) for p in pths]
    def desktop(mode,sequence):
        e={**env,"W636_MODE":mode,"W636_SEQUENCE":str(sequence)}
        argv=[str(test_bin),"extensions::mcp::native_636_runtime_contract_probe","--ignored","--exact","--nocapture","--test-threads=1"]
        return Child(argv,root,e,root/f"desktop-{sequence}.log")
    serial=0
    def nextserial():
        nonlocal serial
        serial+=1;return serial
    def finish_desktop(c,n):
        c.p.wait(timeout=8)
        if c.p.returncode!=0:raise RuntimeError("Desktop proof failed")
        result=read_json(root/f"desktop-result-{n}.json")
        assert result=={"nonce":nonce,"sequence":n,"pid":c.p.pid,"pass":True}
        log=(root/f"desktop-{n}.log").read_text(encoding="utf-8",errors="replace")
        assert "test result: ok. 1 passed; 0 failed;" in log
    with Child(args,root/"neutral",env,root/"stock.log") as child:
        q=Probe(root,nonce,child,time.monotonic()+85)
        hello=q.send("hello")
        assert hello["pid"]==child.p.pid and Path(hello["executable"]).resolve()==stock.resolve()
        assert tuple(hello["files"])==FILES
        identity=loaded_native(child.p.pid,root,stock)
        assert identity["executableSha256"]==stock_sha
        original=hashes()
        assert q.send("fingerprint")["hashes"]==original
        for include in (True,False):
            r=q.send("discovery",includeProject=include)
            assert r["effective"]==expected_discovery(include)
            assert hashes()==original
            evidence.append({"discovery":include,"effective":r["effective"]})
        flavors=("ordinary","verbatim") if os.name=="nt" else ("direct",)
        # Stock holds each individual scope/path spelling, actual Rust lock must refuse.
        for i in range(6):
            for flavor in flavors:
                assert q.send("hold",index=i,flavor=flavor)["held"]
                n=nextserial()
                with desktop("try-project",n) as d:finish_desktop(d,n)
                assert hashes()==original
                assert q.send("release",index=i,flavor=flavor)["released"]
                evidence.append({"stockHolds":i,"flavor":flavor})
        def hold(scope,fn):
            n=nextserial()
            with desktop("hold-"+scope,n) as d:
                held=wait_json(root/f"desktop-held-{n}.json",time.monotonic()+5,d.alive)
                assert held=={"nonce":nonce,"sequence":n,"pid":d.p.pid,"held":True}
                result=fn()
                atomic_new(root/f"desktop-release-{n}.json",{"nonce":nonce,"sequence":n})
                finish_desktop(d,n)
                return result
        for scope in ("user","project"):
            probes=[]
            def controls():
                for i in range(6):
                    for flavor in flavors:
                        row=q.send("probe",index=i,flavor=flavor)
                        busy=scope=="project" or i<2
                        assert row["held"]==busy and row["acquired"]==(not busy)
                        probes.append({"index":i,"flavor":flavor,"busy":busy})
                assert hashes()==original
            hold(scope,controls)
            for i in range(6):
                for flavor in flavors:
                    row=q.send("probe",index=i,flavor=flavor);assert row["acquired"] and not row["held"]
            evidence.append({"desktopHolds":scope,"probes":probes})
        # Test actual stock config writer through the same module contract. No
        # generic timeout-as-success: writer MUST complete exact expected change
        # after the actual Desktop lock is released, never before.
        for op,index in (("add",2),("update",2),("remove",2),("disable",0)):
            before=hashes();docs=[normalized_doc(p) for p in pths]
            flavor=flavors[0]
            def contested():
                assert q.send("writer-start",index=index,flavor=flavor,writer=op)["started"]
                # While held, success or changed bytes is a contract failure.
                # Either bounded waiting or an observed refusal is acceptable;
                # a refusal only counts with a separate exact positive control.
                limit=time.monotonic()+(8 if op=="add" else .18)
                while True:
                    row=q.send("writer-poll")
                    assert row["writer"]==op and row["index"]==index
                    assert row["writerState"] in ("pending","busy") and row["hashes"]==before
                    state=row["writerState"]
                    if state=="busy":break
                    if time.monotonic()>=limit:
                        assert op!="add","expected actual native busy response while held"
                        break
                    time.sleep(.09)
                return state
            observed=hold("user" if index==0 else "project",contested)
            if op=="add":assert observed=="busy"
            if observed=="busy":
                # Separate fixture positive control, not a live action retry.
                assert hashes()==before
                assert q.send("writer-start",index=index,flavor=flavor,writer=op)["started"]
            limit=time.monotonic()+4
            while True:
                row=q.send("writer-poll")
                assert row["writer"]==op and row["index"]==index
                if row["writerState"]=="ok":break
                assert row["writerState"]=="pending" and time.monotonic()<limit
                time.sleep(.025)
            for i,p in enumerate(pths):
                if i!=index:assert sha(p)==before[i]
            target=docs[index];writer_name=name("writer")
            if op=="add":target["mcpServers"][writer_name]=demo("writer-add",origin=origin)
            elif op=="update":target["mcpServers"][writer_name]=demo("writer-update",origin=origin)
            elif op=="remove":del target["mcpServers"][writer_name]
            else:target["disabledServers"]=sorted(set(target.get("disabledServers",[])+[writer_name]))
            assert normalized_doc(pths[index])==target
            evidence.append({"realWriter":op,"scope":"user" if index==0 else "project","whileHeld":observed})
        before=hashes();target=normalized_doc(pths[2])
        n=nextserial()
        with desktop("commit-project",n) as d:finish_desktop(d,n)
        target["mcpServers"][name("order")]["enabled"]=False
        assert normalized_doc(pths[2])==target and all(sha(pths[i])==before[i] for i in range(6) if i!=2)
        evidence.append({"desktopCommit":"project"})
        assert q.send("finish")["finished"]
        # Parent destroys the fixture child while extension factory remains
        # pending, before any real prompt/session. No exit-guard bypass.
        assert loaded_native(child.p.pid,root,stock)==identity
    verify_cleanup()
    assert sha(stock)==stock_sha and sha(test_bin)==provenance["testBinarySha256"]
    assert all(sha(KIT/f)==digest for f,digest in provenance["sourceHashes"].items())
    # Actual standalone bundle was verified before execution. No nullable
    # inference; split launcher proof is deliberately not established here.
    identity={"executableSha256":stock_sha,"bundleSha256":stock_sha,"bundleKind":"standalone",
              "nativeSha256":identity["nativeSha256"],"desktopContractSha256":provenance["desktopContractSha256"],
              "testBinarySha256":provenance["testBinarySha256"],"platform":"win32" if os.name=="nt" else "linux",
              "schema":SCHEMA}
    return {"status":"PASS","schema":SCHEMA,"platform":platform.system(),"identity":identity,
            "runNonce":nonce,"cleanupVerified":True,"provenance":provenance,
            "stockBuildLabel":hello["nativeBuildLabel"],"evidence":evidence}
def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--root",type=Path,required=True)
    ap.add_argument("--stock",type=Path,required=True)
    ap.add_argument("--test-binary",type=Path,required=True)
    ap.add_argument("--stock-sha256",required=True)
    ap.add_argument("--provenance",type=Path,required=True)
    a=ap.parse_args()
    provenance=read_json(a.provenance.resolve(strict=True))
    with Sentinel() as sentinel:
        receipt=run(a.root,a.stock.resolve(strict=True),a.test_binary.resolve(strict=True),a.stock_sha256,provenance,sentinel.origin)
    receipt["sentinelContacts"]=sentinel.contacts
    atomic_new(a.root/"receipt.json",receipt)
    print(json.dumps(receipt,indent=2))
if __name__=="__main__":main()
