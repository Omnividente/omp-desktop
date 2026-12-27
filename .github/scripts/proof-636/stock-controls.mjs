import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const e=process.env, root=e.W636_ROOT;
const native=await import(pathToFileURL(path.join(e.W636_STOCK,'node_modules','@oh-my-pi','pi-utils','src','file-lock.ts')).href);
const files=['agent/mcp.json','agent/.mcp.json','project/.omp/mcp.json','project/.omp/.mcp.json','project/mcp.json','project/.mcp.json'].map(p=>path.join(root,...p.split('/')));
for(const p of files){fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,'{}\n',{flag:'wx'});}
const all=files.flatMap(p=>process.platform==='win32'?[p,path.toNamespacedPath(p)]:[p]);
const receipts=[];
for(const scope of ['user','project']){
 const leases=[];
 try{
  for(const p of (scope==='user'?all.slice(0,process.platform==='win32'?4:2):all)){
   const h=native.tryAcquireFileLock(p);assert.ok(h);leases.push(h);
  }
  const r=spawnSync(process.execPath,['--no-install',e.W636_DRIVER,'probe',scope],{cwd:root,env:e,encoding:'utf8',timeout:30000});
  if(r.error)throw r.error;
  assert.equal(r.status,0,r.stderr);
  const c=JSON.parse(r.stdout);
  assert.equal(c.receipt,'stock-probe-complete');assert.equal(c.scope,scope);
  assert.equal(c.n,all.length);assert.equal(c.natives,'19.8.14');
  assert.ok(c.pid>0 && c.pid!==process.pid);
  receipts.push({scope,states:c.states,pid:c.pid});
 }finally{for(const h of leases.reverse())h.release();}
 for(const p of all){assert.equal(native.isFileLockHeld(p),false);const h=native.tryAcquireFileLock(p);assert.ok(h);h.release();}
}
console.log(JSON.stringify({os:process.platform,arch:process.arch,stockPid:process.pid,stockControls:receipts}));
