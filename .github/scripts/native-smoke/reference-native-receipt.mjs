import assert from "node:assert/strict"
import {readFile,readdir,lstat} from "node:fs/promises"
import {createReadStream} from "node:fs"
import {createHash} from "node:crypto"
import {join} from "node:path"
import {ID,CREATED,TARGET,ENTRY_COUNT,PIN_KEY,geometryVisible,geometryPart} from "./reference-native-fixture.mjs"
const H="4db73714bde4c36450974f46cac2b237ffd894c8",T="3c8398ad55cd2aee22a41957998bc1febe51d22f",e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
const hex=x=>assert.match(x,/^[a-f0-9]{64}$/),pid=n=>assert.ok(Number.isSafeInteger(n)&&n>0),finite=n=>assert.ok(Number.isFinite(n)&&n>=0)
const hash=async p=>{const h=createHash("sha256");for await(const b of createReadStream(p))h.update(b);return h.digest("hex")}
assert.match(H,/^[a-f0-9]{40}$/);assert.match(T,/^[a-f0-9]{40}$/)
const r=JSON.parse(await readFile(join(dir,"reference-native.json"),"utf8"))
assert.equal(r.status,"passed");assert.equal(r.phase,"complete");assert.ok(!r.failure&&!r.cleanup)
assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.run,e.GITHUB_RUN_ID);assert.equal(r.attempt,"1");assert.equal(r.os,e.RUNNER_OS);assert.equal(r.terminalProgram,"configured-missing")
assert.equal(r.desktop,await hash(join("product","src-tauri","target","debug",win?"omp-desktop.exe":"omp-desktop")))
assert.deepEqual(r.stages,["fixture","visible","external-switch","restore","close-visible","offline-hidden-fixture","hidden","close-hidden","complete"])
const f=r.fixture;assert.equal(f.id,ID);assert.equal(f.createdAt,CREATED);assert.equal(f.target,TARGET);for(const k of ["sessionInventory","workspaceInventory","pinDigest"])hex(f[k]);assert.ok(f.pinBytes>0&&f.pinBytes<65536)
for(const a of [f.pathDigests,f.cwdDigests]){assert.equal(a.length,2);assert.notEqual(a[0],a[1]);for(const x of a)hex(x)}
for(const p of [r.visible,r.hidden]){
 pid(p.pid);assert.equal(p.engine,win?"WebView2":"WebKitGTK");assert.ok(typeof p.version==="string"&&p.version.length>0)
 const v=p.viewport;assert.equal(v.font,"20px");assert.ok(Math.abs(v.width-1040)<=60&&Math.abs(v.height-650)<=95)
 assert.deepEqual(p.closed,win?{preTransportProfileSafe:true,desktopExit:"exit-0",otherDriverGroupMembers:null,driverOnlyDisposed:null}:{preTransportProfileSafe:true,desktopExit:"observed-exited",otherDriverGroupMembers:0,driverOnlyDisposed:true})
}
assert.notEqual(r.visible.pid,r.hidden.pid)
if(win){
 assert.equal(r.profileSafetyChecks.length,2)
 for(let i=0;i<2;i++){
  const p=r.profileSafetyChecks[i],primary=i===0?r.visible.pid:r.hidden.pid
  assert.deepEqual(Object.keys(p).sort(),["owners","postClose","primaryPid","primaryStart"])
  assert.equal(p.primaryPid,primary);assert.match(p.primaryStart,/^[1-9]\d{0,18}$/)
  assert.ok(Array.isArray(p.owners)&&p.owners.length>0&&p.owners.length<=256)
  const ids=new Set()
  for(const owner of p.owners){assert.deepEqual(Object.keys(owner).sort(),["pid","start"]);pid(owner.pid);assert.ok(!ids.has(owner.pid));ids.add(owner.pid);assert.match(owner.start,/^[1-9]\d{0,18}$/);assert.ok(BigInt(owner.start)>=BigInt(p.primaryStart))}
  const verdict=p.postClose;assert.deepEqual(Object.keys(verdict).sort(),["active","exactGone","owners","reused","safe"])
  assert.equal(verdict.safe,true);assert.equal(verdict.owners,p.owners.length);assert.equal(verdict.exactGone,p.owners.length);assert.equal(verdict.active,0);assert.ok(Number.isSafeInteger(verdict.reused)&&verdict.reused>=0&&verdict.reused<=p.owners.length)
 }
}else assert.deepEqual(r.profileSafetyChecks,[])
const s=r.secondary;assert.equal(s.primary,r.visible.pid);pid(s.secondary);assert.notEqual(s.secondary,s.primary);assert.equal(s.exitCode,0);assert.equal(s.samePrimary,true);assert.equal(s.oneAddWorkspace,true);assert.equal(s.exactExecutable,true);assert.equal(s.selected,f.cwdDigests[0])
assert.deepEqual(r.visible.shelf,{rows:[1,0].map(i=>({paths:[f.cwdDigests[i],f.pathDigests[i]],titleSame:true,onePin:true})),noTranscriptPreview:true})
const j=r.jump;assert.equal(j.target,TARGET);finite(j.before);finite(j.after);assert.ok(j.before<=25&&j.after-j.before>100);assert.ok(geometryPart(j.visible)&&j.visible.hit===true&&j.visible.focused===true)
for(const k of ["selectionExact","focusedExactArticle","expectedText"])assert.equal(j[k],true)
const v=r.visible;finite(v.homeBeforeSwitch);finite(v.homeReset);finite(v.listReset);assert.ok(v.homeReset<=1);const restore=v.restore;assert.equal(restore.sameNode,true);assert.equal(restore.focused,true);assert.ok(geometryVisible(restore.geometry)&&restore.geometry.hit===true&&restore.geometry.focused===true);finite(restore.homeAfter);finite(restore.listAfter)
assert.equal(v.scrollRestorationExercised,!v.originVisibleAtReset);if(v.scrollRestorationExercised)assert.ok(restore.homeAfter>v.homeReset+1||Math.abs(restore.listAfter-v.listReset)>1)
const vr=v.receipt;assert.equal(vr.noAutomaticReadOnDisclosure,true);assert.equal(vr.unchangedAfterSwitchClose,true)
assert.equal(vr.reads.length,3);for(let n=0;n<3;n++){const x=vr.reads[n],i=n===1?1:0;assert.equal(x.restricted,n===2);assert.equal(x.path,f.pathDigests[i]);assert.equal(x.cwd,f.cwdDigests[i]);assert.equal(x.entryCount,ENTRY_COUNT);assert.equal(x.verified,true);hex(x.entries)}
assert.equal(vr.reads[0].entries,vr.reads[2].entries);assert.notEqual(vr.reads[0].entries,vr.reads[1].entries)
assert.equal(vr.writes.length,2);for(const w of vr.writes){assert.equal(w.key,PIN_KEY);hex(w.digest)}assert.notEqual(vr.writes[0].digest,vr.writes[1].digest);assert.equal(vr.writes[1].digest,f.pinDigest)
assert.deepEqual(vr.gestures,{ordinary:2,pin:2,close:3,project:1,disclosure:1,shelfRead:1,choose:1,jump:1})
const o=r.offlineFixtureSettings;assert.equal(o.ownedOnly,true);assert.equal(o.hiddenPathDigests.length,2);if(o.beforeLast!==null)hex(o.beforeLast);for(const x of o.hiddenPathDigests)hex(x);hex(o.digest)
assert.deepEqual(r.hidden.receipt,{count:2,expanded:true,rows:0,readButtons:0,neutralOnly:true,noHiddenMetadata:true,observedReadCount:0,observedWrites:0,transportRefresh:true,gestures:["refresh","disclosure"],pinsDigest:f.pinDigest})
assert.deepEqual(r.final,{sessionInventory:f.sessionInventory,workspaceInventory:f.workspaceInventory,ordinaryProtectedPathsAbsent:true})
assert.equal(r.ordinaryProtectedPathsAbsent,true)
if(win){const k=r.knownFolders;assert.deepEqual(Object.keys(k).sort(),["compiler","folders","resolver"]);for(const c of [k.compiler,k.resolver]){assert.equal(c.outcome,"exited");assert.equal(c.exitCode,0);assert.equal(c.stderrBytes,0);assert.ok(Number.isSafeInteger(c.stdoutBytes)&&c.stdoutBytes>=0&&c.stdoutBytes<=4096)}assert.ok(k.resolver.stdoutBytes>0)
 const fixture={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false},ordinary={hresult:0,pathClass:"ordinary-host",exists:true,reparse:null}
 assert.deepEqual(Object.keys(k.folders).sort(),["local","profile","roaming"]);for(const n of ["local","profile","roaming"]){const x=k.folders[n];assert.deepEqual(x.verified,n==="profile"&&x.verified.pathClass==="ordinary-host"?ordinary:fixture);assert.deepEqual(x.dontVerify,x.verified)}
}else assert.equal(r.knownFolders,undefined)
assert.deepEqual(r.screenshots,["jump.png","restore.png","neutral.png"]);assert.deepEqual((await readdir(dir)).sort(),["reference-native.json",...r.screenshots].sort())
for(const name of r.screenshots){const p=join(dir,name),s=await lstat(p);assert.ok(s.isFile()&&!s.isSymbolicLink()&&s.size>1024&&s.size<8*1024*1024);assert.equal((await readFile(p)).subarray(0,8).toString("hex"),"89504e470d0a1a0a")}
console.log("Verified real exact cross-project pin read/jump, single-instance focus restoration and neutral empty Home on "+e.RUNNER_OS)
