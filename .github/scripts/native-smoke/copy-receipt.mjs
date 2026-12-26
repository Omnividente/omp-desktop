import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {createReadStream} from "node:fs"
import {readFile,readdir,stat} from "node:fs/promises"
import {join} from "node:path"
const H="4ea97617febced12e8d39ef2913cb1059c9e76a6",T="3728ca77427fc6a2bcdd02287a9bd6144c5bd38f",e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
const hash=async p=>{const h=createHash("sha256");for await(const b of createReadStream(p))h.update(b);return h.digest("hex")}
const sha=b=>createHash("sha256").update(b).digest("hex")
const r=JSON.parse(await readFile(join(dir,"terminal-copy.json"),"utf8"))
assert.match(H,/^[a-f0-9]{40}$/);assert.match(T,/^[a-f0-9]{40}$/)
assert.equal(r.status,"passed");assert.equal(r.phase,"complete");assert.ok(!r.failure&&!r.cleanup&&!r.denials)
assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.run,e.GITHUB_RUN_ID);assert.equal(r.os,e.RUNNER_OS);assert.equal(r.attempt,"1")
assert.equal(r.engine,win?"WebView2":"WebKitGTK");assert.ok(typeof r.engineVersion==="string"&&r.engineVersion.length>0)
assert.equal(r.desktop,await hash(join("product","src-tauri","target","debug",win?"omp-desktop.exe":"omp-desktop")))
assert.equal(r.receiver,await hash(join(e.RUNNER_TEMP,win?"receiver.exe":"receiver")))
assert.equal(r.terminalProgram,"synthetic-offline-pty-compat-19.8.13");assert.ok(Number.isSafeInteger(r.desktopPid)&&r.desktopPid>0&&Number.isSafeInteger(r.receiverPid)&&r.receiverPid>0&&r.receiverPid!==r.desktopPid);assert.match(r.terminalId,new RegExp("^terminal-"+r.desktopPid+"-\\d+$"))
assert.deepEqual(r.stages,["fixture","startup","resume","calibrate","positive-a","stale-concealed","source-focus","recovery-b","final","complete"])
assert.deepEqual(r.calibrated,["z","enter"]);assert.deepEqual(r.verifiedInput,{calibrated:2,unexpected:0})
assert.deepEqual(r.paint.map(x=>x.stage),["alpha","hidden","again","beta"]);assert.ok(r.paint.every(x=>Number.isSafeInteger(x.cols)&&x.cols>=60&&x.cols<=240&&Number.isSafeInteger(x.rows)&&x.rows>=15&&x.rows<=100))
assert.deepEqual(r.clipboard.map(x=>x.stage),["A","B"]);assert.deepEqual(r.preactivation,["A","stale","B"].map(stage=>({stage,hoverUnchanged:true,pressedUnchanged:true})))
const bodies=["  Привет 世界 λ\n\nline two\n","new body\nстрока β\n"]
for(let i=0;i<2;i++){const a=r.clipboard[i];assert.ok(a.format==="LF"||win&&a.format==="CRLF");assert.equal(a.digest,sha(a.format==="LF"?bodies[i]:bodies[i].replaceAll("\n","\r\n")))}
assert.equal(r.staleOutputRefused,true);assert.equal(r.sourceFocus.handoff,true);assert.ok(Number.isSafeInteger(r.sourceFocus.repeats)&&r.sourceFocus.repeats>=1&&r.sourceFocus.repeats<=100)
assert.equal(r.ordinaryProtectedPathsAbsent,true)
if(win){
 const k=r.knownFolders;assert.deepEqual(Object.keys(k).sort(),["compiler","folders","resolver"])
 for(const p of [k.compiler,k.resolver]){assert.deepEqual(Object.keys(p).sort(),["exitCode","outcome","stderrBytes","stdoutBytes"]);assert.equal(p.outcome,"exited");assert.equal(p.exitCode,0);assert.equal(p.stderrBytes,0);assert.ok(Number.isSafeInteger(p.stdoutBytes)&&p.stdoutBytes>=0&&p.stdoutBytes<=4096)};assert.ok(k.resolver.stdoutBytes>0)
 const fixture={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false},ordinary={hresult:0,pathClass:"ordinary-host",exists:true,reparse:null}
 assert.deepEqual(Object.keys(k.folders).sort(),["local","profile","roaming"])
 for(const n of ["local","profile","roaming"]){const f=k.folders[n];assert.deepEqual(Object.keys(f).sort(),["dontVerify","verified"]);assert.deepEqual(f.verified,n==="profile"&&f.verified.pathClass==="ordinary-host"?ordinary:fixture);assert.deepEqual(f.dontVerify,f.verified)}
}else assert.equal(r.knownFolders,undefined)
assert.equal(r.successfulExit,true);assert.equal(r.journalExact,true);assert.equal(r.noUnrelatedSettings,true);assert.match(r.settingsBaseline,/^[a-f0-9]{64}$/);assert.equal(r.settingsFinal,r.settingsBaseline)
const allowed=["version","config","config-path","config-text","model-refresh","models","usage","update","agents-unpack"],req=["version","config","config-path","config-text","model-refresh","usage","agents-unpack"]
for(const m of [r.metadataStartup,r.metadataFinal]){assert.ok(Object.keys(m).every(k=>allowed.includes(k)));assert.ok(req.every(k=>Number.isSafeInteger(m[k])&&m[k]>=1));assert.ok(Object.values(m).every(n=>Number.isSafeInteger(n)&&n>=1&&n<=100))}
for(const k of Object.keys(r.metadataStartup))assert.ok(r.metadataFinal[k]>=r.metadataStartup[k])
assert.deepEqual(r.screenshots,["positive-a.png","concealed.png","source-focus.png","recovery-b.png"])
assert.deepEqual((await readdir(dir)).sort(),["terminal-copy.json",...r.screenshots].sort())
for(const n of r.screenshots){const path=join(dir,n),s=await stat(path);assert.ok(s.size>1024&&s.size<8*1024*1024);const b=await readFile(path);assert.equal(b.subarray(0,8).toString("hex"),"89504e470d0a1a0a")}
console.log("Verified native direct terminal block copy and exact isolated clipboard/PTy evidence for "+e.RUNNER_OS)
