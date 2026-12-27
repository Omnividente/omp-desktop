import assert from "node:assert/strict"
import {readFile,readdir,stat} from "node:fs/promises"
import {createHash} from "node:crypto"
import {join} from "node:path"
import {cleanTransport,trustedTyping} from "./history-perf-observe.mjs"
const H="c808078fe01b7d18ae79ca5b9733c0620acf5651",T="be9809fdd39b307ec7a6cbca216de3e945bfce9e",e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
const sha=b=>createHash("sha256").update(b).digest("hex"),digest=x=>assert.match(x,/^[a-f0-9]{64}$/),same=(a,b)=>assert.deepEqual(a,b)
const more="Showing the first eight matches. Refine the query or paste an exact history file path.",none="No matches in the discovered history of other projects."
const row=r=>{digest(r.path);digest(r.cwd);assert.ok(typeof r.id==="string"&&typeof r.title==="string"&&(r.model===null||typeof r.model==="string"))}
export function validateNative(r,win){
 same(r.stages,["fixture","startup","physical-fuzzy","close-reopen","identity","explicit-read","normal-exit","final","complete"])
 assert.equal(r.status,"passed");assert.equal(r.phase,"complete");assert.ok(!r.failure&&!r.cleanup&&!r.failureTransport)
 assert.equal(r.terminalProgram,"synthetic-offline-metadata-compat-19.8.14");assert.equal(r.pty,false);assert.equal(r.officialCliExecuted,false)
 assert.equal(r.engine,win?"WebView2":"WebKitGTK");assert.match(r.engineVersion,/^\d[0-9A-Za-z.+:~_-]{0,70}$/);assert.ok(Number.isSafeInteger(r.desktopPid)&&r.desktopPid>0)
 const f=r.fixture;assert.equal(f.journals,543);assert.equal(f.distractors,512);same(r.catalogueCounts,[1,271,269,1])
 for(const v of [f.target,f.neighbor,f.last])row(v);assert.notEqual(f.target.path,f.neighbor.path);assert.equal(f.target.cwd,f.neighbor.cwd);assert.equal(f.target.model,"provider/recorded-model");assert.equal(f.neighbor.model,f.target.model);assert.equal(f.target.title,"Repeated review");assert.equal(f.neighbor.title,f.target.title);assert.equal(f.last.title,"Synthetic catalogue record 511");assert.equal(f.target.id,"exact-old-session-id");assert.equal(f.neighbor.id,"unicode-neighbor");assert.equal(f.last.id,"archive-511")
 digest(f.digest);assert.equal(r.fixtureFinal,f.digest)
 assert.equal(trustedTyping(r.typing,"repeated review"),true)
 const s=r.snapshots;const plans=[["physical-fuzzy","repeated review",8,more],["reopen","repeated review",8,more],["exact-id","exact-old-session-id",8,more],["collision","shared-id",2,""],["old-distractor","archive-511",1,""],["literal-nfd","literal-nfd",1,""],["literal-case","literal-case",0,none],["literal-nfc","literal-nfc",1,""]]
 same(s.map(v=>[v.stage,v.queryClass,v.rows.length,v.status]),plans)
 for(const v of s){assert.equal(typeof v.focused,"boolean");v.rows.forEach(row);assert.equal(new Set(v.rows.map(x=>x.path)).size,v.rows.length)}
 assert.equal(s[0].focused,true);same(s[0].rows.map(x=>x.id),Array.from({length:8},(_,i)=>"newer-"+i));same(s[1].rows,s[0].rows);same(s[2].rows,[f.target,...s[0].rows.slice(0,7)]);same(s[3].rows.map(x=>x.id),["shared-id","shared-id"]);assert.notEqual(s[3].rows[0].cwd,s[3].rows[1].cwd)
 same(s[4].rows,[f.last]);same(s[5].rows,[f.neighbor]);same(s[7].rows,[f.target])
 assert.ok(r.foldCounts.before.length===2&&r.foldCounts.before.every(x=>Number.isSafeInteger(x)&&x>0));same(r.foldCounts.closed,r.foldCounts.before);same(r.foldCounts.reopened,r.foldCounts.before);same(r.reopenFocus,{input:true,clear:true,first:true})
 assert.equal(cleanTransport(r.beforeRead,0,1),true);assert.equal(cleanTransport(r.afterRead,1,2),true)
 for(const [k,n] of Object.entries(r.beforeRead.background))assert.ok(r.afterRead.background[k]>=n);assert.ok(r.afterRead.progressDenied.attempted>=r.beforeRead.progressDenied.attempted);assert.ok(r.afterRead.fold>=r.beforeRead.fold&&r.afterRead.lower>=r.beforeRead.lower)
 const c=r.closed;assert.equal(c.normal,true);assert.equal(c.remaining,0);assert.equal(c.preTransportActorZero,true);assert.equal(c.desktopExit,win?"exit-0":"observed-exited");assert.equal(c.otherDriverGroupMembers,win?null:0);assert.equal(c.driverOnlyDisposed,win?null:true);assert.ok(Number.isSafeInteger(c.actors)&&c.actors>=2&&c.actors<=128&&Number.isSafeInteger(c.engineActors)&&c.engineActors>=1&&c.engineActors<c.actors)
 assert.equal(r.ordinaryProtectedPathsAbsent,true)
 const kinds=["version","config-path","list","text","model-refresh","model-list","usage","update","agents-unpack"],required=kinds.filter(k=>!["model-list","update"].includes(k))
 for(const m of [r.metadataInitial,r.metadataFinal]){assert.ok(Object.keys(m).every(k=>kinds.includes(k)));for(const k of required)assert.ok(Number.isSafeInteger(m[k])&&m[k]>=1);assert.ok(Object.values(m).every(n=>Number.isSafeInteger(n)&&n>=1&&n<=100))}
 for(const k of kinds){const a=r.metadataInitial[k]??0,b=r.metadataFinal[k]??0;assert.ok(b>=a);if(k!=="version"&&k!=="update")assert.equal(b,a)}
 if(win){
  const k=r.knownFolders;for(const p of [k.compiler,k.resolver]){same(Object.keys(p).sort(),["exitCode","outcome","stderrBytes","stdoutBytes"]);assert.equal(p.outcome,"exited");assert.equal(p.exitCode,0);assert.equal(p.stderrBytes,0);assert.ok(Number.isSafeInteger(p.stdoutBytes)&&p.stdoutBytes>=0&&p.stdoutBytes<=4096)}assert.ok(k.resolver.stdoutBytes>0)
  const fixture={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false},ordinary={hresult:0,pathClass:"ordinary-host",exists:true,reparse:null}
  same(Object.keys(k.folders).sort(),["local","profile","roaming"]);for(const n of ["local","profile","roaming"]){const f=k.folders[n];same(f.verified,n==="profile"&&f.verified.pathClass==="ordinary-host"?ordinary:fixture);same(f.dontVerify,f.verified)}
 }else assert.equal(r.knownFolders,undefined)
}
if(process.argv[1]&&process.argv[1].endsWith("history-perf-receipt.mjs")){
 const r=JSON.parse(await readFile(join(dir,"history-perf-native.json"),"utf8"))
 assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.run,e.GITHUB_RUN_ID);assert.equal(r.os,e.RUNNER_OS);assert.equal(r.attempt,"1")
 for(const [name,path] of [["desktop",join("product","src-tauri","target","debug",win?"omp-desktop.exe":"omp-desktop")],["receiver",join(e.RUNNER_TEMP,win?"receiver.exe":"receiver")]])assert.equal(r[name],sha(await readFile(path)))
 for(const [name,path] of [["build","build.rs"],["capability","capabilities/default.json"]])assert.equal(r.buildRestriction[name],sha(await readFile(join("product","src-tauri",path))))
 validateNative(r,win)
 const s=r.screenshot;assert.equal(s.file,"explicit-history-read.png");assert.ok(Number.isSafeInteger(s.bytes)&&s.bytes>1024&&s.bytes<8*1024*1024)
 const png=await readFile(join(dir,s.file));assert.equal(s.bytes,png.length);assert.equal(s.digest,sha(png));assert.equal(png.subarray(0,8).toString("hex"),"89504e470d0a1a0a")
 same((await readdir(dir)).sort(),["explicit-history-read.png","history-perf-native.json"])
 console.log("Exact real native history route and bounded receipt verified; screenshot independent visual check still required.")
}
