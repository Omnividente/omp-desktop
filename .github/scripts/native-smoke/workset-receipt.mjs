import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {createReadStream} from "node:fs"
import {readFile,readdir,stat} from "node:fs/promises"
import {join} from "node:path"
import {validateX11Observation} from "./workset-host.mjs"
const H="ffb248f08cbca1f33e8ae181366bd24bae796665",T="6dccabdefbe4902268b4fdf27d7dc45eebe5ca4f",e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
assert.ok(win?process.platform==="win32":process.platform==="linux"&&e.RUNNER_OS==="Linux")
const hash=async p=>{const h=createHash("sha256");for await(const b of createReadStream(p))h.update(b);return h.digest("hex")}
const sha=b=>createHash("sha256").update(b).digest("hex"),digest=x=>assert.match(x,/^[a-f0-9]{64}$/),pid=x=>assert.ok(Number.isSafeInteger(x)&&x>0&&x<=0xffffffff)
const r=JSON.parse(await readFile(join(dir,"named-worksets-cold.json"),"utf8"))
assert.equal(r.status,"passed");assert.equal(r.phase,"complete");assert.ok(!r.failure&&!r.cleanup&&!r.denials&&!r.nativeFailure)
assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.run,e.GITHUB_RUN_ID);assert.equal(r.os,e.RUNNER_OS);assert.equal(r.attempt,"1")
assert.equal(r.desktop,await hash(join("product","src-tauri","target","debug",win?"omp-desktop.exe":"omp-desktop")))
assert.equal(r.receiver,await hash(join(e.RUNNER_TEMP,win?"receiver.exe":"receiver")))
assert.equal(r.terminalProgram,"synthetic-offline-pty-compat-19.8.13")
function validateEvidence(r,win){
 const stages=["fixture","startup","resume-a","resume-b","legacy-save","create-a","create-b","first-normal-exit","quarantine-b","cold-start","cold-unavailable-b","cold-selected-a","explicit-resume-a","second-normal-exit","restore-b","final-ledger","complete"]
 assert.deepEqual(r.stages,stages)
 assert.deepEqual(r.boots.map(b=>b.epoch),[1,2]);for(const b of r.boots){pid(b.desktopPid);assert.equal(b.engine,win?"WebView2":"WebKitGTK");assert.ok(typeof b.engineVersion==="string"&&b.engineVersion.length>0)}
 assert.notEqual(r.boots[0].desktopPid,r.boots[1].desktopPid)
 assert.deepEqual(r.closed.map(c=>[c.epoch,c.pid,c.normal,c.remaining,c.preTransportActorZero,c.desktopExit,c.otherDriverGroupMembers,c.driverOnlyDisposed]),r.boots.map(b=>[b.epoch,b.desktopPid,true,0,true,win?"exit-0":"observed-exited",win?null:0,win?null:true]));for(const c of r.closed)assert.ok(Number.isSafeInteger(c.actors)&&c.actors>=2&&c.actors<=128&&Number.isSafeInteger(c.engineActors)&&c.engineActors>=1&&c.engineActors<c.actors)
 const fixtures=r.fixture;assert.deepEqual(fixtures.map(x=>x.key),["A","B"]);const ft=win?/^windows:\d+:[1-9]\d*:[1-9]\d*$/:/^unix:\d+:[1-9]\d*:[1-9]\d*$/
 for(let i=0;i<2;i++){const f=fixtures[i];assert.equal(f.id,"019b2467-5e00-7000-8000-000000000627");assert.equal(f.createdAt, i===0?"2026-12-15T19:00:00.000Z":"2026-12-15T18:59:00.000Z");digest(f.pathDigest);digest(f.cwdDigest);digest(f.journalDigest);assert.match(f.stamp,ft);assert.ok(Number.isSafeInteger(f.journalBytes)&&f.journalBytes>0&&f.journalBytes<=65536)}
 for(const k of ["stamp","pathDigest","cwdDigest","journalDigest"])assert.notEqual(fixtures[0][k],fixtures[1][k])
 const instances=r.instances;assert.deepEqual(instances.map(i=>[i.epoch,i.key]),[[1,"A"],[1,"B"],[2,"A"]])
 assert.equal(new Set(instances.map(i=>i.terminalId)).size,3);assert.equal(new Set(instances.map(i=>i.receiverPid)).size,3)
 for(const i of instances){pid(i.receiverPid);assert.equal(i.desktopPid,r.boots[i.epoch-1].desktopPid);assert.notEqual(i.desktopPid,i.receiverPid);assert.match(i.terminalId,new RegExp("^terminal-"+i.desktopPid+"-\\d+$"));assert.deepEqual(i.calibrated,["z","enter"]);assert.ok(Array.isArray(i.lineage)&&i.lineage.length>=2&&i.lineage.length<=8);assert.equal(i.lineage[0].pid,i.receiverPid);assert.equal(i.lineage.at(-1).pid,i.desktopPid);assert.equal(new Set(i.lineage.map(x=>x.pid)).size,i.lineage.length);for(let n=0;n<i.lineage.length;n++){pid(i.lineage[n].pid);assert.ok(/^\d+$/.test(i.lineage[n].start));if(n+1<i.lineage.length)assert.equal(i.lineage[n].parent,i.lineage[n+1].pid)}}
 digest(r.legacy.digest);assert.ok(Number.isSafeInteger(r.legacy.bytes)&&r.legacy.bytes>0&&r.legacy.bytes<=128000)
 assert.deepEqual(r.legacy.members,fixtures.map(f=>({key:f.key,fileStamp:f.stamp,pathDigest:f.pathDigest,cwdDigest:f.cwdDigest})))
 assert.equal(r.chooserProbe,undefined)
 assert.deepEqual(r.chooserChecks,["create-a","create-b"].map(stage=>({stage,count:2,rows:["A","B"].map(key=>({title:key+"-expected",cwd:key+"-expected",path:key+"-expected",checked:false}))})))
 const plans=[
 ["prelaunch","A","absent","absent",[],null,false,false],
 ["resume-a","A","active","absent",[0],null,false,false],
 ["resume-b","B","active","active",[0,1],null,false,false],
 ["legacy-save","B","active","active",[0,1],0,true,false],
 ["create-a","B","active","active",[0,1],1,true,false],
 ["create-b","B","active","active",[0,1],2,true,false],
 ["first-normal-exit","A","released","released",[],2,false,false],
 ["quarantine-b","A","released","released",[],null,false,true],
 ["cold-start","A","released","released",[],2,true,true],
 ["cold-unavailable-b","A","released","released",[],2,true,true],
 ["cold-selected-a","A","released","released",[],2,true,true],
 ["explicit-resume-a","A","active","released",[2],2,false,true],
 ["second-normal-exit","A","released","released",[],2,false,true],
 ["restore-b","A","released","released",[],null,false,false]
 ]
 assert.deepEqual(r.states.map(s=>s.stage),plans.map(p=>p[0]))
 let other=null,shape=null,activeSizes={},leasesSeen=[false,false],namedDigests={},settingsB=null,settingsFinalA=null
 for(let ix=0;ix<plans.length;ix++){
  const [stage,w,mA,mB,owners,g,home,parked]=plans[ix],s=r.states[ix];assert.equal(s.workspace,w);assert.equal(s.home,home?true:null);digest(s.settingsDigest);digest(s.settingsShape)
  if(shape===null)shape=s.settingsShape;else assert.equal(s.settingsShape,shape)
  if(w==="B"){if(settingsB===null)settingsB=s.settingsDigest;else assert.equal(s.settingsDigest,settingsB)}
  if(ix>=6){if(settingsFinalA===null)settingsFinalA=s.settingsDigest;else assert.equal(s.settingsDigest,settingsFinalA)}
  assert.deepEqual(s.alive,owners.map(i=>instances[i].terminalId));assert.deepEqual(s.files.map(x=>x.key),["A","B"])
  for(let i=0;i<2;i++){
   const f=s.files[i],mode=[mA,mB][i],l=f.lease;assert.equal(f.location,parked&&i===1?"quarantine":"original");assert.equal(f.journalDigest,fixtures[i].journalDigest);assert.equal(f.journalBytes,fixtures[i].journalBytes);assert.equal(f.identitySame,true)
   if(mode==="absent"){assert.equal(l,null);assert.equal(leasesSeen[i],false);continue}
   assert.equal(l.mode,mode);assert.equal(l.sameFile,leasesSeen[i]);leasesSeen[i]=true
   if(mode==="released"){assert.deepEqual(l,{mode:"released",size:0,sameFile:true,metadataRead:"empty",ownerPid:null});continue}
   const owner=owners.map(x=>instances[x]).find(x=>x.key===fixtures[i].key);assert.ok(owner)
   assert.ok(Number.isSafeInteger(l.size)&&l.size>0&&l.size<=65536)
   if(activeSizes[owner.terminalId]===undefined)activeSizes[owner.terminalId]=l.size;else assert.equal(l.size,activeSizes[owner.terminalId])
   if(l.metadataRead==="verified"){assert.equal(l.ownerPid,owner.desktopPid);assert.equal(l.sessionPathMatches,true);assert.equal(l.purpose,"resume")}
   else{assert.ok(win&&["sharing-violation","lock-violation"].includes(l.metadataRead));assert.equal(l.ownerPid,null);assert.equal(l.sessionPathMatches,undefined)}
  }
  if(g===null){assert.equal(s.storage,null);continue}
  const a=s.storage;assert.equal(a.legacyDigest,r.legacy.digest);assert.equal(a.legacyBytes,r.legacy.bytes);digest(a.otherDigest);if(other===null)other=a.otherDigest;else assert.equal(a.otherDigest,other)
  assert.equal(a.generation,g)
  const names=g===0?[]:g===1?["charlie"]:["charlie","bravo"]
  assert.deepEqual(a.sets,names.map((name,i)=>({id:i+1,name,member:fixtures[i].key,fileStamp:fixtures[i].stamp})))
  if(g===0){assert.equal(a.namedDigest,null);assert.equal(a.namedBytes,0)}
  else{digest(a.namedDigest);assert.ok(Number.isSafeInteger(a.namedBytes)&&a.namedBytes>0&&a.namedBytes<=128000)
    if(namedDigests[g]===undefined)namedDigests[g]={digest:a.namedDigest,bytes:a.namedBytes};else assert.deepEqual({digest:a.namedDigest,bytes:a.namedBytes},namedDigests[g])}
 }
 assert.equal(new Set(Object.values(namedDigests).map(x=>x.digest)).size,2)
 const captions=[["cold-unavailable-b",2,"Set: bravo (1)",["B"],true],["cold-selected-a",1,"Set: charlie (1)",["A"],false]]
 assert.deepEqual(r.captions.map(c=>[c.stage,c.id,c.expected,c.keys,c.missing]),captions)
 for(const c of r.captions){const a=c.geometry,p=c.pixels;assert.ok(a&&[a.x,a.y,a.w,a.h,a.vw,a.vh].every(Number.isFinite)&&a.w>0&&a.h>0&&a.x>=0&&a.y>=0&&a.x+a.w<=a.vw+1&&a.y+a.h<=a.vh+1&&a.dpr===1)
 assert.ok(Number.isSafeInteger(p.width)&&Number.isSafeInteger(p.height)&&p.width>=a.vw-2&&p.width<=a.vw+128&&p.height>=a.vh-2&&p.height<=a.vh+128)
 assert.ok(Number.isFinite(c.textWidth)&&c.textWidth>0&&Number.isFinite(c.availableWidth)&&c.availableWidth>=c.textWidth);digest(c.digest);assert.ok(Number.isSafeInteger(c.bytes)&&c.bytes>1024&&c.bytes<8*1024*1024)}
 assert.deepEqual(r.screenshots,captions.map(c=>c[0]+".png"))
 const events=r.actions.filter(a=>a.event),clicks=events.filter(a=>a.event.event==="click"),keys=events.filter(a=>a.event.event==="keydown")
 for(const a of events)assert.equal(a.event.trusted,true)
 assert.deepEqual(clicks.map(a=>[a.stage,a.event.kind,a.event.row]),[["create-a","create",null],["create-a","choice",0],["create-a","save",null],["create-b","create",null],["create-b","choice",1],["create-b","save",null],["explicit-resume-a","resume",null]])
 assert.deepEqual(keys.map(a=>[a.stage,a.event.key,a.event.kind,a.event.row]),[["cold-unavailable-b","ArrowDown","select",null],["cold-unavailable-b","ArrowDown","select",null],["cold-selected-a","ArrowUp","select",null]])
 const tab=r.actions.filter(x=>x.tabFocus);assert.deepEqual(tab.map(x=>[x.stage,x.tabFocus]),[["cold-unavailable-b","select"],["cold-selected-a","select"]]);assert.ok(tab.every(x=>Number.isSafeInteger(x.steps)&&x.steps>=0&&x.steps<80))
 assert.equal(r.actions.length,events.length+tab.length)
 const unavailable=r.unavailable,geometry=unavailable.geometry
 assert.equal(r.pointerFailure,undefined)
 assert.deepEqual({...unavailable,geometry:null,pointer:null},{catalog:"absent",disabled:true,pathTitleAbsent:true,noLaunch:true,geometry:null,pointer:null})
 const pointer=unavailable.pointer
 if(win)assert.deepEqual(pointer,{transport:"webview2-cdp",ownedClient:true,rootMatch:null})
 else{
  assert.deepEqual({...pointer,observation:null},{transport:"x11-res-root-client",ownedClient:true,rootMatch:true,desktopPid:r.boots[1].desktopPid,clientWindow:pointer.clientWindow,observation:null})
  const n=validateX11Observation(pointer.observation,pointer.clientWindow,geometry.x+geometry.w/2,geometry.y+geometry.h/2)
  assert.equal(n.accepted,true)
  assert.ok(n.size[0]>=geometry.vw&&n.size[0]<=geometry.vw+128&&n.size[1]>=geometry.vh&&n.size[1]<=geometry.vh+128)
 }
 assert.ok(geometry&&[geometry.x,geometry.y,geometry.w,geometry.h,geometry.vw,geometry.vh].every(Number.isFinite)&&geometry.w>0&&geometry.h>0&&geometry.x>=0&&geometry.y>=0&&geometry.x+geometry.w<=geometry.vw+1&&geometry.y+geometry.h<=geometry.vh+1&&geometry.dpr===1)
 assert.equal(geometry.disabled,true);assert.equal(geometry.opacity,0.48);assert.equal(geometry.ownedRow,true);assert.equal(geometry.unclipped,true);assert.equal(geometry.centerHit,true);
 assert.deepEqual(r.verifiedInput,{calibrated:6,unexpected:0});assert.equal(r.restoredExact,true);assert.equal(r.ordinaryProtectedPathsAbsent,true)
}
validateEvidence(r,win)
if(win){
 const k=r.knownFolders;assert.deepEqual(Object.keys(k).sort(),["compiler","folders","resolver"])
 for(const p of [k.compiler,k.resolver]){assert.deepEqual(Object.keys(p).sort(),["exitCode","outcome","stderrBytes","stdoutBytes"]);assert.equal(p.outcome,"exited");assert.equal(p.exitCode,0);assert.equal(p.stderrBytes,0);assert.ok(Number.isSafeInteger(p.stdoutBytes)&&p.stdoutBytes>=0&&p.stdoutBytes<=4096)};assert.ok(k.resolver.stdoutBytes>0)
 const fixture={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false},ordinary={hresult:0,pathClass:"ordinary-host",exists:true,reparse:null}
 assert.deepEqual(Object.keys(k.folders).sort(),["local","profile","roaming"])
 for(const n of ["local","profile","roaming"]){const f=k.folders[n];assert.deepEqual(Object.keys(f).sort(),["dontVerify","verified"]);assert.deepEqual(f.verified,n==="profile"&&f.verified.pathClass==="ordinary-host"?ordinary:fixture);assert.deepEqual(f.dontVerify,f.verified)}
}else assert.equal(r.knownFolders,undefined)
const allowed=["version","config","config-path","config-text","model-refresh","models","usage","update","agents-unpack"],req=["version","config","config-path","config-text","model-refresh","usage","agents-unpack"]
assert.equal(r.metadata.length,2)
for(const [i,m] of [...r.metadata,r.metadataFinal].entries()){assert.ok(Object.keys(m).every(k=>allowed.includes(k)));assert.ok(req.every(k=>Number.isSafeInteger(m[k])&&m[k]>=Math.min(i+1,2)));assert.ok(Object.values(m).every(n=>Number.isSafeInteger(n)&&n>=1&&n<=100));if(i)for(const k of Object.keys(r.metadata[i-1]))assert.ok(m[k]>=r.metadata[i-1][k])}
assert.deepEqual((await readdir(dir)).sort(),["named-worksets-cold.json",...r.screenshots].sort())
for(const c of r.captions){const f=join(dir,c.stage+".png"),s=await stat(f);assert.equal(s.size,c.bytes);assert.equal(await hash(f),c.digest);const b=await readFile(f);assert.equal(b.subarray(0,8).toString("hex"),"89504e470d0a1a0a");assert.equal(b.readUInt32BE(16),c.pixels.width);assert.equal(b.readUInt32BE(20),c.pixels.height)}
console.log("Verified native named sets, exact cold storage/generation/PTY; actual caption PNGs require independent visual inspection for "+e.RUNNER_OS)
