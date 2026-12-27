// Fast fixture-only tests. Does not launch Desktop, real OMP or a WebView.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,readdir,readFile,realpath,writeFile,open,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {CAP,cappedState,templates,scanCliReceipts} from './witness.mjs';
const binary=await realpath(resolve(process.argv[2]??''));
const root=await realpath(await mkdtemp(join(tmpdir(),'proof-636-selftest-')));
const agent=join(root,'custom space Ж','agent'),log=join(root,'logs'),data=join(root,'data');
const unpack=join(root,'tmp','omp-desktop-agents-1-2'),wrong=join(root,'other','omp-desktop-agents-1-2');
for(const p of [agent,log,data,unpack,wrong])await mkdir(p,{recursive:true});
const env={WITNESS636_ROOT:root,WITNESS636_LOG:log,WITNESS636_DATA:data,PI_CODING_AGENT_DIR:agent,WITNESS636_MODE:'windows-offline'};
if(process.platform==='win32')for(const k of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[k])env[k]=process.env[k];
const run=(args,extra={},cwd=root)=>spawnSync(binary,args,{cwd,env:{...env,...extra},encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:5000,windowsHide:true});
let checked=0;
function ok(args,response,extra={},cwd=root){
 const r=run(args,extra,cwd);assert.equal(r.status,0);assert.equal(r.stdout.replace(/\r?\n$/,''),response);checked++;
}
function denied(args,extra={},cwd=root){
 const r=run(args,extra,cwd);assert.equal(r.status,77);assert.equal(r.stdout,'');checked++;
}
ok(['--version'],'19.8.14');
ok(['config','path'],agent);
ok(['plugin','list','--json'],'{"npm":[],"marketplace":[]}',{},data);
ok(['config','list','--json'],'{}');
ok(['config','list'],'');
ok(['models','--json','--kind','all'],'{"models":[]}');
ok(['models','refresh','--json','--kind','all'],'{"models":[]}');
ok(['usage','--json'],'{"reports":[],"accountsWithoutUsage":[],"disabledCredentials":[]}');
{
 const r=run(['update','--check']);
 assert.equal(r.status,1);assert.equal(r.stdout,'');
 assert.equal(r.stderr.replace(/\r?\n$/,''),'Failed to check for updates: synthetic offline witness');
 checked++;
}
ok(['agents','unpack','--dir',unpack,'--json'],'{}');
ok(['config','get','skills.registryUrl'],'https://unsupported.example.invalid');
denied(['skill','info','@abc/paper','--json']);
const permit=join(root,'allow-skill-check-636');
await writeFile(permit,'0',{flag:'wx'});
denied(['config','get','skills.registryUrl']);
denied(['skill','info','@abc/paper','--json']);
await writeFile(permit,'1');
ok(['config','get','skills.registryUrl'],'https://skills.omp.sh');
ok(['skill','info','@abc/paper','--json'],'{"distTags":{"latest":"1.1.0"}}');
denied(['config','set','foo','bar','--json']);
denied(['update']);denied(['update','--check','--force']);
denied(['plugin','install','foo']);
denied(['skill','info','@xyz/paper','--json']);
denied(['skill','info','@abc/paper','--json','extra']);
denied(['plugin','list','--json','extra']);
denied(['agents','unpack','--dir',wrong,'--json']);
denied(['--version'],{TERM_SESSION_ID:'synthetic'});
denied(['--version'],{},tmpdir());
denied(['skill','info','@abc/paper','--json'],{WITNESS636_MODE:'A'});
denied([]);
denied(['--version'],{WITNESS636_REAL_CLI:process.execPath}); // a real path cannot enable delegation
const names=await readdir(log);assert.equal(names.length,checked);
const kinds=await Promise.all(names.map(async n=>(await readFile(join(log,n),'utf8')).trim()));
assert.equal(kinds.filter(x=>x==='deny').length,16);
assert.equal(kinds.filter(x=>x==='version').length,1);
assert.equal(kinds.filter(x=>x==='update-check-controlled-offline').length,1);
assert.equal(kinds.filter(x=>x==='check-registry-blocked').length,1);assert.equal(kinds.filter(x=>x==='check-registry-allowed').length,1);assert.equal(kinds.filter(x=>x==='check-skill').length,1);
assert.deepEqual((await scanCliReceipts(log)).counts,Object.fromEntries([...new Set(kinds)].sort().map(k=>[k,kinds.filter(x=>x===k).length])));
let receiptCases=0;
const nd=async n=>{const d=join(root,n);await mkdir(d);return d;};
// RED: recreate the former writer's actual observable ordering, final filename
// already visible while its exclusive descriptor is still empty. A strict
// reader rightly refuses. Writing later would have been too late.
const old=await nd("old-visible-final"),oldPath=join(old,"receipt-11-22");
const oldFd=await open(oldPath,"wx");
try{await assert.rejects(scanCliReceipts(old,{allowPending:true}),/invalid-cli-receipt/);receiptCases++;
    await oldFd.writeFile("version\n");}finally{await oldFd.close();}
assert.deepEqual((await scanCliReceipts(old)).counts,{version:1});

// GREEN: actual compiled gate pauses *after* exclusively opening the temp,
// before writing. The ordinary reader sees one pending temp, never a partial
// final. Hold it until the exact observation is made; no timing guess.
const delayed=await nd("atomic-delayed"),release=join(root,"release-receipt-636");
const child=spawn(binary,["--version"],{cwd:root,env:{...env,WITNESS636_LOG:delayed,WITNESS636_RECEIPT_SELFTEST:"delay"},stdio:["ignore","pipe","pipe"],windowsHide:true});
let stdout="",stderr="";
child.stdout.on("data",b=>{stdout+=b.toString("utf8");});
child.stderr.on("data",b=>{stderr+=b.toString("utf8");});
const done=new Promise((res,rej)=>{child.once("error",rej);child.once("close",(status,signal)=>res({status,signal}));});
done.catch(()=>{});
try{
  let seen=false;
  for(let i=0;i<200;i++){
    const scan=await scanCliReceipts(delayed,{allowPending:true});
    if(scan.pending===1){assert.deepEqual(scan.counts,{});seen=true;break;}
    assert.equal(scan.pending,0);assert.deepEqual(scan.counts,{});
    await new Promise(r=>setTimeout(r,20));
  }
  assert(seen,"delayed temp not observed");
  await assert.rejects(scanCliReceipts(delayed),/pending-cli-receipt/);
  const names=await readdir(delayed);assert.equal(names.length,1);assert.match(names[0],/^\.receipt-tmp-/);
  assert.equal((await lstat(join(delayed,names[0]))).size,0);
  await writeFile(release,"1",{flag:"wx"});
  const result=await done;assert.deepEqual(result,{status:0,signal:null});
  assert.equal(stdout.replace(/\r?\n$/,''),"19.8.14");assert.equal(stderr,"");
  assert.deepEqual(await scanCliReceipts(delayed),{counts:{version:1},pending:0});receiptCases++;
}finally{
  if(child.exitCode===null&&child.signalCode===null)child.kill();
  await done.catch(()=>{});
}
// An empty or truncated final is never "pending"; exact single LF is mandatory.
for(const [name,bytes,code] of [["empty-final","",/invalid-cli-receipt/],["truncated-final","version",/invalid-cli-type/],["extra-newline","version\n\n",/invalid-cli-type/]]){
  const d=await nd(name);await writeFile(join(d,"receipt-33-44"),bytes,{flag:"wx"});
  await assert.rejects(scanCliReceipts(d,{allowPending:true}),code);receiptCases++;
}
const abandoned=await nd("abandoned-temp");await writeFile(join(abandoned,".receipt-tmp-33-44"),"",{flag:"wx"});
assert.deepEqual(await scanCliReceipts(abandoned,{allowPending:true}),{counts:{},pending:1});
await assert.rejects(scanCliReceipts(abandoned),/pending-cli-receipt/);receiptCases++;
// Duplicate publication: actual gate has written/closed its own temp, but
// destination exists. No replacement, no second receipt, own temp cleaned.
const collision=await nd("duplicate-final"),oldDest=join(collision,"receipt-999-999");
await writeFile(oldDest,"path\n",{flag:"wx"});
const duplicate=run(["--version"],{WITNESS636_LOG:collision,WITNESS636_RECEIPT_SELFTEST:"collision"});
assert.equal(duplicate.status,78);assert.equal(duplicate.stdout,"");
assert.equal(await readFile(oldDest,"utf8"),"path\n");
assert.deepEqual(await scanCliReceipts(collision),{counts:{path:1},pending:0});assert.equal((await readdir(collision)).length,1);receiptCases++;
// Failed exclusive temp open must not remove someone else's temp.
const existing=await nd("preexisting-temp"),existingTemp=join(existing,".receipt-tmp-999-999");
await writeFile(existingTemp,"untouched",{flag:"wx"});
const collisionTemp=run(["--version"],{WITNESS636_LOG:existing,WITNESS636_RECEIPT_SELFTEST:"collision"});
assert.equal(collisionTemp.status,78);assert.equal(collisionTemp.stdout,"");
assert.equal(await readFile(existingTemp,"utf8"),"untouched");
assert.deepEqual(await readdir(existing),[".receipt-tmp-999-999"]);
await assert.rejects(scanCliReceipts(existing),/pending-cli-receipt/);receiptCases++;

const cap=cappedState();assert.equal(cap.length,CAP);const state=JSON.parse(cap);
state.history.push({time:1,op:'check',name:'@abc/paper',scope:'user',status:'ok'});
assert(Buffer.byteLength(JSON.stringify(state))>CAP);
assert.equal(Object.keys(templates({rightPluginPath:'/fixture/r',wrongPluginPath:'/fixture/w',decoyPluginPath:'/fixture/d'})).length,11);
console.log(JSON.stringify({cliCases:checked,denied:16,offlineUpdateChecks:1,receiptCases,oldVisibleFinalRed:true,atomicDelayedGreen:true,noDelegation:true,exactStateBytes:cap.length,afterOneEvent:Buffer.byteLength(JSON.stringify(state)),native:false}));
