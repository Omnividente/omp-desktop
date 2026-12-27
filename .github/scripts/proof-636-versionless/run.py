"""One-shot CI-only witness; no production files changed or runtime installed."""
from pathlib import Path
import hashlib,json,os,platform,secrets,shutil,subprocess as sp,sys,urllib.parse,urllib.request,zipfile
from controller import sha,SCHEMA

if not __debug__:raise RuntimeError("optimized Python refuses proof")
KIT=Path(__file__).resolve().parent
REPO=KIT.parents[2]
BASE="2e6be4bebe89e50848d58d0690bb51e457123fac"
BASE_TREE="254a93a9b9fd46decfce18f44f246d84623f2e02"
PRODUCT_TREE="3919fb2138c9b467499b5d9e1261ba3c7250d55c"
MCP="src-tauri/src/extensions/mcp.rs"
MCP_BLOB="32a1d78ca2a8ccd01713e7d5b4a2c21232d608de"
MCP_SHA="09d5f5f10c16928fc5bdd8538692e4dc952d516ec08ce43a2f127758d2015bdf"
PACKAGES="src-tauri/src/extensions/packages.rs"
PACKAGES_BLOB="2c0bce3b3f2cfd97cd715b1483e226c6539f3459"
TAG="v19.8.15"
RELEASE_ID=499746911
ASSETS={"Linux":("omp-linux-x64",953179572,390085136,"22128f20eaf1b28b6970877548485120ce33061d40ef842622f4d532785d0b4e"),
        "Windows":("omp-windows-x64.exe",953179558,390257408,"4103503674124de00921c4c003d446497a62d29d1c918a4d4cdb55012ae43723")}
PROBE_FILES=("contained_child.py","controller.py","desktop-entry.rs","probe-core.mjs","stock-extension.mjs")
PROOF_FILES={str(KIT.relative_to(REPO)/x).replace("\\","/") for x in (*PROBE_FILES,"run.py")}
PROOF_FILES.add(".github/workflows/native-636-versionless-mcp-once.yml")
def call(*args,cwd=REPO,timeout=60,**kwargs):
    return sp.run(args,cwd=cwd,check=True,timeout=timeout,**kwargs)
def git(*args):
    return call("git",*args,stdout=sp.PIPE,text=True).stdout.strip()
def digest(s):return hashlib.sha256(s).hexdigest()
def download(path,asset,size,want):
    url=f"https://github.com/can1357/oh-my-pi/releases/download/{TAG}/{asset}"
    req=urllib.request.Request(url,headers={"User-Agent":"OMP-Desktop-native-contract-witness"})
    count=0;h=hashlib.sha256()
    with urllib.request.urlopen(req,timeout=60) as response,path.open("xb") as f:
        assert urllib.parse.urlsplit(response.geturl()).hostname in ("github.com","release-assets.githubusercontent.com","objects.githubusercontent.com")
        while chunk:=response.read(1048576):
            count+=len(chunk)
            if count>size:raise RuntimeError("stock asset exceeds exact length")
            h.update(chunk);f.write(chunk)
    assert count==size and h.hexdigest()==want and sha(path)==want
    if os.name!="nt":path.chmod(0o700)

def verify_checkout():
    assert os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted"
    assert os.environ["GITHUB_REF"]=="refs/heads/dot/proof-636-versionless-mcp-once"
    assert os.environ["GITHUB_REPOSITORY"]=="Omnividente/omp-desktop"
    head=os.environ["GITHUB_SHA"]
    assert git("rev-parse","HEAD")==head
    row=git("rev-list","--parents","-n","1",head).split()
    assert len(row)==2 and row[0]==head
    parent=row[1]
    assert git("rev-list","--parents","-n","1",parent).split()==[parent,BASE]
    assert git("rev-parse",BASE+"^{tree}")==BASE_TREE
    assert git("rev-parse",parent+"^{tree}")==PRODUCT_TREE
    assert git("diff","--name-only",BASE,parent)==PACKAGES
    assert git("rev-parse",parent+":"+PACKAGES)==PACKAGES_BLOB
    assert git("rev-parse",parent+":"+MCP)==MCP_BLOB
    assert set(git("diff","--name-only",parent,head).splitlines())==PROOF_FILES
    assert git("status","--porcelain","--untracked-files=no")==""
    return head,parent

def build(parent,work,evidence):
    source=work/"source";source.mkdir()
    archive=work/"product.zip"
    call("git","archive","--format=zip","-o",str(archive),parent,timeout=120)
    with zipfile.ZipFile(archive) as z:
        for i in z.infolist():
            assert not Path(i.filename).is_absolute() and ".." not in Path(i.filename).parts
        z.extractall(source)
    entry=source/MCP
    assert sha(entry)==MCP_SHA
    with entry.open("ab") as f:f.write(b"\n"+(KIT/"desktop-entry.rs").read_bytes())
    # npm runs project-pinned scripts, never a user project or live profile.
    npm=shutil.which("npm.cmd" if os.name=="nt" else "npm");assert npm
    call(npm,"ci","--no-audit","--no-fund",cwd=source,timeout=420)
    call(npm,"run","build",cwd=source,timeout=240)
    cargo=shutil.which("cargo");assert cargo
    locked=sha(source/"src-tauri/Cargo.lock")
    with (evidence/"build.jsonl").open("xb") as log:
        call(cargo,"test","--locked","--lib","--no-run","--message-format=json",cwd=source/"src-tauri",stdout=log,timeout=1500)
    assert sha(source/"src-tauri/Cargo.lock")==locked
    candidates=[]
    for line in (evidence/"build.jsonl").read_text(encoding="utf-8").splitlines():
        try:r=json.loads(line)
        except ValueError:continue
        if r.get("reason")=="compiler-artifact" and r.get("target",{}).get("name")=="omp_desktop_lib" and r.get("profile",{}).get("test") is True and r.get("executable"):
            candidates.append(Path(r["executable"]).resolve(strict=True))
    assert len(candidates)==1 and candidates[0].is_relative_to(source)
    return candidates[0],sha(entry)

def firewall(stock,binpath,nonce,remove=False):
    # Disposable Windows GitHub VM only. Explicit program-specific egress deny
    # is not a blanket process-tree firewall or proof of no other network effects.
    ps=shutil.which("powershell.exe");assert ps
    e={**os.environ,"W636_STOCK":str(stock),"W636_TESTBIN":str(binpath),"W636_RULE":"OMP636-"+nonce}
    if remove:
        script="$ErrorActionPreference='Stop'; Get-NetFirewallRule -Name ($env:W636_RULE+'-*') -ErrorAction SilentlyContinue | Remove-NetFirewallRule"
    else:
        script="""$ErrorActionPreference='Stop'
        if ((Get-NetFirewallProfile | Where-Object { !$_.Enabled }).Count -ne 0) { throw 'host firewall not enabled' }
        foreach ($kind in @('STOCK','TESTBIN')) {
          $exe=[Environment]::GetEnvironmentVariable('W636_'+$kind)
          $rule=New-NetFirewallRule -Name ($env:W636_RULE+'-'+$kind) -DisplayName ($env:W636_RULE+'-'+$kind) -Direction Outbound -Action Block -Program $exe -Profile Any -Enabled True
          if ($rule.Action -ne 'Block' -or $rule.Enabled -ne 'True' -or $rule.Direction -ne 'Outbound') { throw 'missing outbound block' }
          $app=$rule | Get-NetFirewallApplicationFilter
          if ($app.Program -ne $exe) { throw 'wrong outbound block program' }
        }"""
    call(ps,"-NoLogo","-NoProfile","-NonInteractive","-Command",script,env=e,timeout=60)

def main():
    head,parent=verify_checkout()
    osname=platform.system();asset,assetid,size,want=ASSETS[osname]
    assert platform.machine().lower() in ("x86_64","amd64")
    temp=Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    evidence=temp/"omp636-proof-evidence";evidence.mkdir()
    work=temp/"omp636-proof-work";work.mkdir()
    nonce=secrets.token_hex(16);fixture=temp/("omp-contract-"+nonce)
    test_bin,overlay=build(parent,work,evidence)
    stock=work/asset;download(stock,asset,size,want)
    hashes={f:sha(KIT/f) for f in PROBE_FILES}
    contract=digest(json.dumps({"productTree":PRODUCT_TREE,"mcpSha256":MCP_SHA,"overlaySha256":overlay,"sourceHashes":hashes},sort_keys=True,separators=(",",":")).encode())
    provenance={"head":head,"headTree":git("rev-parse",head+"^{tree}"),"productHead":parent,
                "productTree":PRODUCT_TREE,"baseHead":BASE,"runId":os.environ["GITHUB_RUN_ID"],
                "runAttempt":os.environ["GITHUB_RUN_ATTEMPT"],"runNonce":nonce,
                "testBinarySha256":sha(test_bin),"desktopContractSha256":contract,"overlaySha256":overlay,
                "sourceHashes":hashes,"stockReleaseId":RELEASE_ID,"stockAssetId":assetid,"stockBytes":size,
                "stockSha256":want,"egressPolicy":"windows exact stock/test executable outbound firewall blocks; no blanket process-tree denial" if os.name=="nt" else "Linux private loopback-only network namespace"}
    if os.name!="nt":provenance.update(initialNetworkNamespace=os.readlink("/proc/self/ns/net"),runnerUid=os.getuid(),runnerGid=os.getgid())
    p=evidence/"provenance.json";p.write_text(json.dumps(provenance,indent=2)+"\n",encoding="utf-8")
    args=[sys.executable,str(KIT/"controller.py"),"--root",str(fixture),"--stock",str(stock),
          "--test-binary",str(test_bin),"--stock-sha256",want,"--provenance",str(p)]
    try:
        if os.name=="nt":
            try:
                firewall(stock,test_bin,nonce)
                call(*args,timeout=110)
            finally:firewall(stock,test_bin,nonce,remove=True)
        else:
            # Namespace contains both Rust and actual stock, preserving lock
            # interoperability. Privileged setup only on disposable hosted VM.
            keys="HOME,RUNNER_TEMP,RUNNER_ENVIRONMENT,GITHUB_ACTIONS,GITHUB_SHA,GITHUB_RUN_ID,GITHUB_RUN_ATTEMPT"
            call("sudo","--preserve-env="+keys,"unshare","--net","--","/bin/sh","-eu","-c",
                 'ip link set lo up; uid="$1"; gid="$2"; shift 2; exec setpriv --reuid "$uid" --regid "$gid" --init-groups --no-new-privs -- "$@"',
                 "sh",str(os.getuid()),str(os.getgid()),*args,timeout=120)
    finally:
        if fixture.exists():
            # Upload bounded synthetic logs/receipts only, not auth DBs/config
            # or downloaded runtime/source/credentials.
            for f in fixture.glob("*.log"):
                if f.name=="stock.log" or f.name.startswith("desktop-"):
                    with f.open("rb") as src,(evidence/f.name).open("wb") as dst:dst.write(src.read(262144))
            if (fixture/"receipt.json").is_file():shutil.copyfile(fixture/"receipt.json",evidence/"receipt.json")
    receipt=json.loads((evidence/"receipt.json").read_text(encoding="utf-8"))
    assert receipt["status"]=="PASS" and receipt["runNonce"]==nonce and receipt["provenance"]==provenance
    assert receipt["cleanupVerified"] is True and receipt["sentinelContacts"]==0
    assert receipt["identity"]["testBinarySha256"]==sha(test_bin) and sha(stock)==want
    print(json.dumps({"status":"PASS","head":head,"tree":provenance["headTree"],"productTree":PRODUCT_TREE,"asset":assetid,"receiptSha256":sha(evidence/"receipt.json")}))

if __name__=="__main__":main()
