"""One-shot reviewed non-UI native witness; no live profile, installed product or deployed changes."""
from pathlib import Path
import hashlib,json,os,platform,secrets,shutil,socket,subprocess as sp,sys,urllib.parse,urllib.request,zipfile
import contained_child
if not __debug__:
    raise RuntimeError("optimized Python refuses proof")
KIT=Path(__file__).resolve().parent
REPO=KIT.parents[2]
HEAD_BASE="aaf269f36e805185e2f7395a97c9a2d1b7e520a6"
PRODUCT_TREE="086da3cea90735dca3c5ab4924c9022eeb1ddcd1"
MAIN_BASE="38b82ccfebf24b6f0abd2a0a3359ba20cd956ab7"
BRANCH="refs/heads/dot/proof-runtime-content-once-r5"
EVIDENCE="omp-runtime-content-evidence"
LIB="src-tauri/src/lib.rs"
EXTENSIONS="src-tauri/src/extensions/mod.rs"
MCP="src-tauri/src/extensions/mcp.rs"
MCP_BLOB="4c54ccbb294cbcfde3b79a0ea02c4644720e1f75"
CONTRACT="src-tauri/src/extensions/runtime_contract.rs"
PINNED_SOURCE={
    LIB:"770b24604b006954e6d10bcde6ad3f3b57cc491cf98351e4481df780e16bf11c",
    EXTENSIONS:"cf2a234546bc9044c580c84b71100a1502be411c4ffb53ea14f8f62afafc43cd",
    MCP:"e09775c0e14f4541cf15fabd2123c2594ee17ceabc660bce2162c566b93a1502",
    CONTRACT:"61974e1d382829f1cb376d988dcaaa7623a3d2d8917f57bc6c049ab6f84a196c",
}
TAG="v19.8.15"
RELEASE_ID=499746911
ASSETS={"Linux":("omp-linux-x64",953179572,390085136,"22128f20eaf1b28b6970877548485120ce33061d40ef842622f4d532785d0b4e"),
        "Windows":("omp-windows-x64.exe",953179558,390257408,"4103503674124de00921c4c003d446497a62d29d1c918a4d4cdb55012ae43723")}
PROOF_FILES={str(KIT.relative_to(REPO)/f).replace("\\","/") for f in ("entry.rs","run.py","contained_child.py")}
PROOF_FILES.add(".github/workflows/native-runtime-content-once.yml")
WRAPPER=b"""
pub fn dot_runtime_content_witness(root: &std::path::Path, stock: &std::path::Path) -> serde_json::Value {
    extensions::dot_runtime_content_witness(root, stock)
}
"""
MCP_BRIDGE=b"""
// Proof archive only: forward to the real private probe from its owning module.
pub(super) fn dot_runtime_content_verify(
    ctx: &Context,
    key: &super::runtime_contract::ProbeKey,
) -> Result<super::runtime_contract::Receipt, String> {
    runtime_probe::verify(ctx, key)
}
"""
MAIN=b"""
fn main() {
    // OwnedChild re-executes the current image. Preserve main.rs's actual
    // private dispatch; do not mock the stock child, handshake or cleanup.
    #[cfg(any(windows, target_os = "linux"))]
    if let Some(code) = omp_desktop_lib::contract_child::run_private_cli() {
        std::process::exit(code);
    }
    let a: Vec<_> = std::env::args_os().collect();
    assert_eq!(a.len(), 3);
    let r = omp_desktop_lib::dot_runtime_content_witness(std::path::Path::new(&a[1]), std::path::Path::new(&a[2]));
    println!("{}",r);
}
"""
def sha(path):
    h=hashlib.sha256()
    with Path(path).open("rb") as f:
        while b:=f.read(1024*1024): h.update(b)
    return h.hexdigest()
def call(*args,cwd=REPO,timeout=60,**kwargs):
    return sp.run(args,cwd=cwd,check=True,timeout=timeout,**kwargs)
def git(*args):
    return call("git",*args,stdout=sp.PIPE,text=True).stdout.strip()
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
    assert platform.system()=="Linux", "R5 is the Linux-only isolation correction"
    assert os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted"
    assert os.environ["GITHUB_REF"]==BRANCH and os.environ["GITHUB_REPOSITORY"]=="Omnividente/omp-desktop"
    assert os.environ["GITHUB_EVENT_NAME"]=="push" and os.environ["GITHUB_RUN_ATTEMPT"]=="1"
    event=json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    head=os.environ["GITHUB_SHA"]
    assert event["before"]==HEAD_BASE and event["after"]==head and event["created"] is False and event["deleted"] is False and event["forced"] is False
    assert event["ref"]==BRANCH and git("rev-parse","HEAD")==head
    assert git("rev-list","--parents","-n","1",head).split()==[head,HEAD_BASE]
    assert git("rev-list","--parents","-n","1",HEAD_BASE).split()==[HEAD_BASE,MAIN_BASE]
    assert git("rev-parse",HEAD_BASE+"^{tree}")==PRODUCT_TREE
    assert git("rev-parse",HEAD_BASE+":"+MCP)==MCP_BLOB
    assert set(git("diff","--name-only",HEAD_BASE,head).splitlines())==PROOF_FILES
    assert all(x.startswith("A\t") for x in git("diff","--name-status",HEAD_BASE,head).splitlines())
    assert git("status","--porcelain","--untracked-files=no")==""
    for path in PROOF_FILES:
        assert git("hash-object",path)==git("rev-parse",head+":"+path)
    for path,want in PINNED_SOURCE.items():
        assert sha(REPO/path)==want
    return head
def build(work):
    source=work/"source";source.mkdir()
    archive=work/"product.zip"
    call("git","archive","--format=zip","-o",str(archive),HEAD_BASE,timeout=120)
    with zipfile.ZipFile(archive) as z:
        for i in z.infolist():
            assert not Path(i.filename).is_absolute() and ".." not in Path(i.filename).parts
        z.extractall(source)
    for path,want in PINNED_SOURCE.items():
        assert sha(source/path)==want
    for target,append in ((EXTENSIONS,(KIT/"entry.rs").read_bytes()),(LIB,WRAPPER),(MCP,MCP_BRIDGE)):
        with (source/target).open("ab") as f:f.write(b"\n"+append)
    example=source/"src-tauri/examples/runtime_content_witness.rs"
    example.parent.mkdir(exist_ok=True)
    with example.open("xb") as f:f.write(MAIN)
    npm=shutil.which("npm.cmd" if os.name=="nt" else "npm");assert npm
    call(npm,"ci","--no-audit","--no-fund",cwd=source,timeout=420)
    call(npm,"run","build",cwd=source,timeout=240)
    cargo=shutil.which("cargo");assert cargo
    locked=sha(source/"src-tauri/Cargo.lock")
    target=source/"src-tauri/target"
    assert not target.exists()
    env={**os.environ,"CARGO_TARGET_DIR":str(target),"CARGO_PROFILE_DEV_DEBUG":"0","CARGO_INCREMENTAL":"0"}
    call(cargo,"build","--locked","--example","runtime_content_witness","--features","tauri/custom-protocol",cwd=source/"src-tauri",env=env,timeout=1560)
    assert sha(source/"src-tauri/Cargo.lock")==locked and sha(source/CONTRACT)==PINNED_SOURCE[CONTRACT]
    exe=target/"debug/examples"/("runtime_content_witness.exe" if os.name=="nt" else "runtime_content_witness")
    exe=exe.resolve(strict=True);assert exe.is_relative_to(target)
    return exe,{"extensions":sha(source/EXTENSIONS),"lib":sha(source/LIB),"mcp":sha(source/MCP),"example":sha(example)}
def synthetic_env(root,nonce):
    # Explicit allowlist (no credential, proxy, registry, provider or inherited profiles).
    keys={"SYSTEMROOT","WINDIR","COMSPEC","SYSTEMDRIVE","PATHEXT","LANG","LC_ALL"}
    e={k:v for k,v in os.environ.items() if k.upper() in keys}
    win=os.name=="nt"
    e["PATH"]=(str(Path(e.get("SYSTEMROOT",r"C:\Windows"))/"System32") if win else "/usr/bin:/bin")
    home=root/"home";home.mkdir()
    temp=root/"temp";temp.mkdir()
    e.update(HOME=str(home),USERPROFILE=str(home),TEMP=str(temp),TMP=str(temp),TMPDIR=str(temp),
             PI_CODING_AGENT_DIR=str(root/"agent"),PI_CONFIG_DIR=".omp",OMP_DOT_CONTENT_NONCE=nonce)
    if win:
        e["HOMEDRIVE"]=home.drive
        e["HOMEPATH"]="\\"+str(home.relative_to(home.anchor))
    for k in ("APPDATA","LOCALAPPDATA","XDG_CONFIG_HOME","XDG_CACHE_HOME","XDG_DATA_HOME","XDG_STATE_HOME","XDG_RUNTIME_DIR","PI_NATIVES_DIR"):
        p=home/k.lower();p.mkdir();e[k]=str(p)
    return e
def firewall(stock,binpath,nonce):
    # Effective per-program external IPv4/IPv6 rules; only loopback remains.
    # Retain rules until this disposable hosted VM is destroyed on ALL outcomes.
    ps=shutil.which("powershell.exe");assert ps
    e={**os.environ,"WCONTENT_STOCK":str(stock),"WCONTENT_TESTBIN":str(binpath),"WCONTENT_NONCE":nonce}
    script=r"""$ErrorActionPreference='Stop'
$programs=@((Resolve-Path -LiteralPath $env:WCONTENT_STOCK).Path,(Resolve-Path -LiteralPath $env:WCONTENT_TESTBIN).Path)
if (@($programs | Sort-Object -Unique).Count -ne 2) { throw 'ambiguous executable scope' }
$remote=@('0.0.0.0-126.255.255.255','128.0.0.0-255.255.255.255','::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')
function Normalize-IpRange([string]$value) {
  $ends=@($value -split '-', 2)
  if ($ends.Count -ne 2) { throw 'non-range firewall address' }
  return (($ends | ForEach-Object { [IPAddress]::Parse($_).ToString() }) -join '-')
}
function Is-Any($value) { return @( $value ).Count -eq 1 -and [string]$value -eq 'Any' }
$profiles=@(Get-NetFirewallProfile -PolicyStore ActiveStore)
if ((($profiles.Name | Sort-Object) -join ',') -ne 'Domain,Private,Public' -or
    @($profiles | Where-Object {
      $_.Enabled -ne 'True' -or $_.AllowLocalFirewallRules -eq 'False' -or
      @($_.DisabledInterfaceAliases | Where-Object { $_ -and $_ -notin @('None','NotConfigured') }).Count
    }).Count) { throw 'unsuitable effective firewall profiles' }
$override=@(Get-NetFirewallRule -PolicyStore ActiveStore -Enabled True -Action Allow -Direction Outbound |
  Get-NetFirewallSecurityFilter | Where-Object OverrideBlockRules -eq 'True')
if ($override.Count) { throw 'active outbound policy can override a block' }
$created=[System.Collections.Generic.List[string]]::new()
# Deliberately retain case-scoped block rules until the hosted VM is destroyed,
# on success, failure and cancellation. An orphan may outlive taskkill/Node.
# Removing a rule based on a parent exit or a process snapshot would race it.
for ($i=0; $i -lt $programs.Count; $i++) {
  $id="OMPRuntimeContent-$env:GITHUB_RUN_ID-$env:WCONTENT_NONCE-$i"
  $created.Add($id)
  New-NetFirewallRule -Name $id -DisplayName $id -Direction Outbound -Program $programs[$i] `
    -Action Block -Profile Any -Enabled True -Protocol Any -LocalAddress Any -RemoteAddress $remote | Out-Null
}
for ($i=0; $i -lt $programs.Count; $i++) {
  $rules=@(Get-NetFirewallRule -PolicyStore ActiveStore -Name $created[$i])
  if ($rules.Count -ne 1) { throw 'ambiguous effective rule' }
  $rule=$rules[0]
  $app=$rule | Get-NetFirewallApplicationFilter
  $addr=$rule | Get-NetFirewallAddressFilter
  $port=$rule | Get-NetFirewallPortFilter
  $iface=$rule | Get-NetFirewallInterfaceFilter
  $net=$rule | Get-NetFirewallInterfaceTypeFilter
  $service=$rule | Get-NetFirewallServiceFilter
  $got=@($addr.RemoteAddress | ForEach-Object { Normalize-IpRange $_ } | Sort-Object)
  $want=@($remote | ForEach-Object { Normalize-IpRange $_ } | Sort-Object)
  if ($rule.Action -ne 'Block' -or $rule.Enabled -ne 'True' -or $rule.Direction -ne 'Outbound' -or
      $rule.Profile -ne 'Any' -or $app.Program -ine $programs[$i] -or !(Is-Any $addr.LocalAddress) -or
      $got.Count -ne $want.Count -or ($got -join '|') -cne ($want -join '|') -or
      !(Is-Any $port.Protocol) -or !(Is-Any $port.LocalPort) -or !(Is-Any $port.RemotePort) -or
      !(Is-Any $iface.InterfaceAlias) -or !(Is-Any $net.InterfaceType) -or !(Is-Any $service.Service)) {
    throw 'incorrect effective firewall scope'
  }
}
"""
    call(ps,"-NoLogo","-NoProfile","-NonInteractive","-Command",script,env=e,timeout=60)

def verify_linux_isolation(provenance):
    # sysfs can be mounted in the outer namespace. Consult the current
    # network namespace through the socket interface API and ip/netlink
    # after setpriv drops privileges, in addition to the pre-drop guard.
    assert os.readlink("/proc/self/ns/net")!=provenance["initialNetworkNamespace"]
    assert os.getuid()==os.geteuid()==provenance["runnerUid"]
    assert os.getgid()==os.getegid()==provenance["runnerGid"]
    assert os.getgroups()==[]
    interfaces=socket.if_nameindex()
    assert len(interfaces)==1 and interfaces[0][1]=="lo"
    ip=shutil.which("ip");assert ip and Path(ip).is_absolute()
    def ip_json(*args):
        return json.loads(call(ip,"-j",*args,stdout=sp.PIPE,text=True,timeout=10).stdout)
    links=ip_json("link","show")
    assert len(links)==1 and links[0]["ifname"]=="lo" and links[0]["ifindex"]==interfaces[0][0]
    assert {"LOOPBACK","UP"}.issubset(links[0]["flags"])
    for family in ("-4","-6"):
        assert not any(route.get("dst") in ("default","0.0.0.0/0","::/0")
                       for route in ip_json(family,"route","show","table","all"))
def exercise():
    # Separate invocation after host isolation is installed. No build/download here.
    head=verify_checkout()
    temp=Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    evidence=temp/EVIDENCE
    provenance=json.loads((evidence/"provenance.json").read_text(encoding="utf-8"))
    root=temp/("omp-content-"+provenance["nonce"])
    assert not root.exists()
    exe=Path(provenance["testBinary"]);stock=Path(provenance["stockBinary"])
    work=temp/"omp-runtime-content-work"
    assert exe.resolve(strict=True).is_relative_to(work) and stock.resolve(strict=True).is_relative_to(work)
    asset,assetid,size,want=ASSETS[platform.system()]
    assert stock.name==asset and stock.stat().st_size==size
    assert provenance["head"]==head and provenance["productHead"]==HEAD_BASE and provenance["productTree"]==PRODUCT_TREE
    assert provenance["runId"]==os.environ["GITHUB_RUN_ID"] and provenance["runAttempt"]==os.environ["GITHUB_RUN_ATTEMPT"]
    assert provenance["stockAssetId"]==assetid and provenance["stockSha256"]==want
    assert sha(exe)==provenance["testBinarySha256"] and sha(stock)==want
    assert os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted" and os.environ.get("GITHUB_ACTIONS")=="true"
    if os.name!="nt":
        verify_linux_isolation(provenance)
    root.mkdir(mode=0o700)
    env=synthetic_env(root,provenance["nonce"])
    for directory in ("agent","project/.omp","data","neutral"):
        (root/directory).mkdir(parents=True)
    for path in ("agent/mcp.json","agent/.mcp.json","project/.omp/mcp.json","project/.omp/.mcp.json","project/mcp.json","project/.mcp.json"):
        (root/path).write_text('{"mcpServers":{}}',encoding="utf-8")
    (root/"agent/config.yml").write_text("enabledModels: []\n",encoding="utf-8")
    (root/"project/.omp/config.yml").write_text("enabledModels: []\n",encoding="utf-8")
    contained_child.prepare()
    log=root/"witness.log"
    try:
        with contained_child.Child([str(exe),str(root),str(stock)],root/"neutral",env,log) as child:
            assert child.p.wait(timeout=310)==0, "native Rust witness failed"
        contained_child.verify_cleanup()
        assert log.stat().st_size<=65536
        lines=log.read_text(encoding="utf-8").splitlines()
        assert len(lines)==1, "unexpected diagnostics"
        report=json.loads(lines[0])
        assert report["status"]=="PASS" and report["nonce"]==provenance["nonce"]
        expected={"status","nonce","nonTestNativeAdapter","entryPoint","scope","actualStockProbes",
                  "ticketBefore","ticketAfter","probeTimesMs","strictDenied","strictCheckMs","actualMutationDenied",
                  "noProfileOrDataChangesWhileDenied","noAutomaticReplay","selectedUserConfigOnly","explicitRetry",
                  "sentinelContacts","nativeBytes","nativeOriginalSha256","nativeEditedSha256","nativeRestoredSha256",
                  "nativeBeforeStamp","nativeEditedStamp","nativeRestoredStamp"}
        assert set(report)==expected and report["entryPoint"]=="non-UI production perform" and report["scope"]=="user"
        for k in ("nativeOriginalSha256","nativeEditedSha256","nativeRestoredSha256"):
            assert isinstance(report[k],str) and len(report[k])==64 and all(c in "0123456789abcdef" for c in report[k])
        for k in ("nativeBeforeStamp","nativeEditedStamp","nativeRestoredStamp"):
            stamp=report[k]
            assert set(stamp)=={"fileIdentity","modifiedNs","bytes","readOnly"} and stamp["bytes"]==report["nativeBytes"]
            assert isinstance(stamp["fileIdentity"],str) and len(stamp["fileIdentity"])<=120
            assert isinstance(stamp["modifiedNs"],str) and len(stamp["modifiedNs"])<=30 and stamp["modifiedNs"].isdigit()
            assert isinstance(stamp["readOnly"],bool)
        assert report["nonTestNativeAdapter"] is True and report["actualStockProbes"]==2
        assert report["nativeRestoredSha256"]==report["nativeOriginalSha256"]!=report["nativeEditedSha256"]
        assert report["strictDenied"]==report["actualMutationDenied"]=="lockContract"
        assert all(report[k] is True for k in ("noProfileOrDataChangesWhileDenied","noAutomaticReplay","selectedUserConfigOnly","explicitRetry"))
        assert report["ticketAfter"]>report["ticketBefore"]
        assert report["sentinelContacts"]==0 and sha(stock)==provenance["stockSha256"]
        (evidence/"receipt.json").write_text(json.dumps({"result":report,"cleanupVerified":True},indent=2)+"\n",encoding="utf-8")
    except BaseException:
        # Keep raw child stdout/stderr only in the disposable fixture, never
        # upload it. Fail closed and publish no incidental log text or config.
        (evidence/"failure.json").write_text(json.dumps({"status":"FAIL","stage":"native-witness","nonce":provenance["nonce"]})+"\n",encoding="utf-8")
        raise
def main():
    head=verify_checkout()
    osname=platform.system();asset,assetid,size,want=ASSETS[osname]
    assert platform.machine().lower() in ("x86_64","amd64")
    temp=Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    evidence=temp/EVIDENCE;evidence.mkdir()
    work=temp/"omp-runtime-content-work";work.mkdir()
    nonce=secrets.token_hex(16)
    exe,overlay=build(work)
    stock=work/asset;download(stock,asset,size,want)
    provenance={"head":head,"headTree":git("rev-parse",head+"^{tree}"),"productHead":HEAD_BASE,"productTree":PRODUCT_TREE,
        "runId":os.environ["GITHUB_RUN_ID"],"runAttempt":os.environ["GITHUB_RUN_ATTEMPT"],"nonce":nonce,
        "testBinary":str(exe),"stockBinary":str(stock),"testBinarySha256":sha(exe),"overlaySha256":overlay,
        "proofHashes":{p:sha(REPO/p) for p in sorted(PROOF_FILES)},"productSourceSha256":PINNED_SOURCE,
        "stockReleaseId":RELEASE_ID,"stockAssetId":assetid,"stockBytes":size,"stockSha256":want,
        "egressPolicy":"Windows ActiveStore exact helper/stock external IPv4/IPv6 blocks retained until VM destruction; no blanket process-tree claim" if os.name=="nt" else "Linux private loopback-only network namespace"}
    if os.name!="nt":
        provenance.update(initialNetworkNamespace=os.readlink("/proc/self/ns/net"),runnerUid=os.getuid(),runnerGid=os.getgid())
    (evidence/"provenance.json").write_text(json.dumps(provenance,indent=2)+"\n",encoding="utf-8")
    args=[sys.executable,str(KIT/"run.py"),"--exercise"]
    if os.name=="nt":
        firewall(stock,exe,nonce)
        call(*args,timeout=335)
    else:
        keys="RUNNER_TEMP,RUNNER_ENVIRONMENT,GITHUB_ACTIONS,GITHUB_EVENT_NAME,GITHUB_EVENT_PATH,GITHUB_REPOSITORY,GITHUB_REF,GITHUB_SHA,GITHUB_RUN_ATTEMPT,GITHUB_RUN_ID"
        call("sudo","--preserve-env="+keys,"unshare","--net","--","/bin/sh","-eu","-c",
             'ip link set lo up; test "$(ip -o link show | wc -l)" -eq 1; test -z "$(ip route show default)"; test -z "$(ip -6 route show default)"; umask 077; uid="$1"; gid="$2"; shift 2; exec setpriv --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs -- "$@"',
             "sh",str(os.getuid()),str(os.getgid()),*args,timeout=340)
    receipt=json.loads((evidence/"receipt.json").read_text(encoding="utf-8"))
    assert receipt["result"]["status"]=="PASS" and receipt["cleanupVerified"] is True
    print(json.dumps({"status":"PASS","head":head,"productTree":PRODUCT_TREE,"stockAsset":assetid,"receiptSha256":sha(evidence/"receipt.json")}))
if __name__=="__main__":
    if sys.argv[1:]==["--exercise"]:exercise()
    else:
        assert not sys.argv[1:]
        main()
