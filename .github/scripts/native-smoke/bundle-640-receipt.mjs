import assert from "node:assert/strict"
import {readFile,readdir,lstat} from "node:fs/promises"
import {createReadStream} from "node:fs"
import {createHash} from "node:crypto"
import {join} from "node:path"
import {sha,CODE,NOTE,ID,CREATED,readIndexAssets,validateAssets} from "./bundle-640-fixture.mjs"
const H="dc20b35531f35fb090be19383355e4b1f5009fe8",T="c722ef2b64621336c178c090719b7961bed23464",e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
const PACKAGE_SHA="7650e16e4984754c414fa3f48503afe7124b0e92e4886d5214cbf0f3747addb7",LOCK_SHA="d851efcb91388f997b3864f6a8395ff1c29110e51ea002328f7d4796b2b98738"
const hex=x=>assert.match(x,/^[a-f0-9]{64}$/)
const hash=async p=>{const h=createHash("sha256");for await(const b of createReadStream(p))h.update(b);return h.digest("hex")}
assert.match(H,/^[a-f0-9]{40}$/);assert.match(T,/^[a-f0-9]{40}$/)
const r=JSON.parse(await readFile(join(dir,"bundle-640-native.json"),"utf8"))
assert.equal(r.status,"passed");assert.equal(r.phase,"complete");assert.ok(!r.failure&&!r.cleanup)
assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.run,e.GITHUB_RUN_ID);assert.equal(r.attempt,"1");assert.equal(r.os,e.RUNNER_OS)
assert.equal(r.packageSha,PACKAGE_SHA);assert.equal(r.lockSha,LOCK_SHA);assert.equal(r.packageSha,await hash("product/package.json"));assert.equal(r.lockSha,await hash("product/package-lock.json"))
assert.equal(r.engine,win?"WebView2":"WebKitGTK");assert.ok(typeof r.engineVersion==="string"&&r.engineVersion.length>0&&Number.isSafeInteger(r.desktopPid)&&r.desktopPid>0);assert.equal(r.desktop,await hash(join("product","src-tauri","target","debug",win?"omp-desktop.exe":"omp-desktop")))
assert.equal(r.terminalProgram,"configured-missing");assert.equal(r.terminalTabs,0)
assert.deepEqual(r.stages,["fixture","startup","reader","markdown","note","final","complete"])
const index=await readFile("product/dist/index.html","utf8"),entries=readIndexAssets(index)
assert.equal(r.bundle.index,sha(index));assert.deepEqual(r.bundle.browserEntries,entries);assert.deepEqual(validateAssets(r.bundle.browserEntries),entries)
assert.equal(r.bundle.assets.length,entries.length)
for(let i=0;i<entries.length;i++){
 const x=r.bundle.assets[i],path=join("product","dist",entries[i].path.slice(1)),s=await lstat(path)
 assert.deepEqual({kind:x.kind,path:x.path},entries[i]);assert.ok(s.isFile()&&!s.isSymbolicLink()&&s.size>0&&s.size<=8*1024*1024);assert.equal(x.bytes,s.size);assert.equal(x.digest,await hash(path))
}
const {clipboard,...markdown}=r.markdown;assert.deepEqual(markdown,{heading:true,formattedStrong:true,exactCode:true,balancedHref:true,imageCaptionOnly:true,hostileInert:true,exampleInvalidResourceEntries:0,links:2,trustedCopyClicks:1})
const raw=clipboard.format==="LF"?CODE:clipboard.format==="CRLF"&&win?CODE.replaceAll("\n","\r\n"):null;assert.ok(raw!==null)
assert.equal(clipboard.digest,sha(CODE));assert.equal(clipboard.actualDigest,sha(raw));assert.equal(clipboard.bytes,Buffer.byteLength(CODE));assert.equal(clipboard.actualBytes,Buffer.byteLength(raw))
const n=r.note;assert.equal(n.generation,1);assert.equal(n.count,1);assert.equal(n.identityAndTextExact,true);assert.equal(n.expectedHomePaths,true);assert.equal(n.noteDigest,sha(NOTE));hex(n.expectedRawDigest)
for(const k of ["savedRawDigest","closedRawDigest","readBackRawDigest"])assert.equal(n[k],n.expectedRawDigest)
assert.ok(Number.isSafeInteger(n.rawBytes)&&n.rawBytes>0&&n.rawBytes<65536)
assert.deepEqual(n.clicks,{initialRead:[true],copy:[true],trigger:[true],save:[true],close:[true],disclosure:[true],readback:[true]});assert.ok(Number.isSafeInteger(n.inputEvents)&&n.inputEvents>0&&n.inputEvents<=256)
const f=r.fixture;assert.equal(f.id,ID);assert.equal(f.createdAt,CREATED);for(const k of ["journal","workspace","path","cwd"])hex(f[k]);assert.equal(r.journalFinal,f.journal);assert.equal(r.workspaceFinal,f.workspace);hex(r.settingsBaseline);assert.equal(r.settingsFinal,r.settingsBaseline);assert.equal(r.ordinaryProtectedPathsAbsent,true)
if(win){
 const k=r.knownFolders;assert.deepEqual(Object.keys(k).sort(),["compiler","folders","resolver"]);for(const c of [k.compiler,k.resolver]){assert.equal(c.outcome,"exited");assert.equal(c.exitCode,0);assert.equal(c.stderrBytes,0);assert.ok(Number.isSafeInteger(c.stdoutBytes)&&c.stdoutBytes>=0&&c.stdoutBytes<=4096)}assert.ok(k.resolver.stdoutBytes>0)
 const fixture={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false},ordinary={hresult:0,pathClass:"ordinary-host",exists:true,reparse:null}
 assert.deepEqual(Object.keys(k.folders).sort(),["local","profile","roaming"]);for(const name of ["local","profile","roaming"]){const x=k.folders[name];assert.deepEqual(x.verified,name==="profile"&&x.verified.pathClass==="ordinary-host"?ordinary:fixture);assert.deepEqual(x.dontVerify,x.verified)}
}else assert.equal(r.knownFolders,undefined)
assert.deepEqual(r.screenshots,["markdown.png","note.png"]);assert.deepEqual((await readdir(dir)).sort(),["bundle-640-native.json",...r.screenshots].sort())
for(const name of r.screenshots){const p=join(dir,name),s=await lstat(p);assert.ok(s.isFile()&&!s.isSymbolicLink()&&s.size>1024&&s.size<8*1024*1024);assert.equal((await readFile(p)).subarray(0,8).toString("hex"),"89504e470d0a1a0a")}
console.log("Verified exact native bundle paths, one Markdown clipboard, and one saved/reopened note on "+e.RUNNER_OS)
