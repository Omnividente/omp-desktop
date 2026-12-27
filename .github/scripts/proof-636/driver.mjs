import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
const E=process.env, sha=(b)=>createHash('sha256').update(b).digest('hex');
const V='19.8.14', test='extensions::mcp::native_636_cross_process_contract';
const mode=process.argv[2], root=E.W636_ROOT, wm=process.platform==='win32';
assert.ok(wm || process.platform==='linux'); assert.ok(path.isAbsolute(root));
assert.match(path.basename(root),/^omp-lock636-/);
const stock=path.resolve(E.W636_STOCK);
const util=path.join(stock,'node_modules','@oh-my-pi','pi-utils');
const fp=path.join(util,'src','file-lock.ts'), blob=fs.readFileSync(fp);
assert.equal(JSON.parse(fs.readFileSync(path.join(util,'package.json'))).version,V);
const fileLockBlob=createHash('sha1').update('blob '+blob.length+'\0').update(blob).digest('hex');
assert.equal(fileLockBlob,'1a0b7f68b6fae34f92448b6f2e6b0484cb711048');
const requireFromWrapper=createRequire(fp);
const nativeEntry=requireFromWrapper.resolve('@oh-my-pi/pi-natives');
const nRoot=path.resolve(path.dirname(nativeEntry),'..');
assert.equal(JSON.parse(fs.readFileSync(path.join(nRoot,'package.json'))).version,V);
const {__piNativesBuildVersion}=await import(pathToFileURL(nativeEntry).href);
assert.equal(__piNativesBuildVersion(),V);
const {tryAcquireFileLock,isFileLockHeld}=await import(pathToFileURL(fp).href);
const files=['agent/mcp.json','agent/.mcp.json','project/.omp/mcp.json',
    'project/.omp/.mcp.json','project/mcp.json','project/.mcp.json'].map(p=>path.join(root,...p.split('/')));
const paths=files.flatMap((p,index)=> wm ? [{p,index,flavor:'drive'},{p:path.toNamespacedPath(p),index,flavor:'verbatim'}] : [{p,index,flavor:'posix'}]);
assert.equal(new Set(paths.map(({p})=>path.resolve(p))).size,paths.length);
const fingerprint=()=>files.map(f=>sha(fs.readFileSync(f)));
const take=(p)=>{const l=tryAcquireFileLock(p);assert.ok(l,'stock expected free: '+p);return l;};
assert.equal(fs.readFileSync(path.join(root,'w636.marker'),'utf8'),E.W636_NONCE);
if(mode==='preflight'){
    const p=path.join(root,'preflight'); const l=take(p);assert.equal(isFileLockHeld(p),true);l.release();assert.equal(isFileLockHeld(p),false);
    console.log(JSON.stringify({os:process.platform,arch:process.arch,natives:__piNativesBuildVersion(),fileLockBlob,bun:Bun.version,preflight:'PASS'}));
} else if(mode==='probe'){
    const scope=process.argv[3];assert.ok(['project','user'].includes(scope));
    const states=[];
    for(const {p,index} of paths){
        const busy=scope==='project'||index<2;
        assert.equal(isFileLockHeld(p),busy);
        const l=tryAcquireFileLock(p);
        try{assert.equal(l===null,busy);}finally{l?.release();}
        states.push(busy?'busy':'free');
    }
    console.log(JSON.stringify({receipt:'stock-probe-complete',pid:process.pid,scope,n:states.length,states,natives:__piNativesBuildVersion()}));
} else {
    assert.equal(mode,'run');
    const exe=E.W636_EXE;
    const run=(op)=>{
        const child=spawnSync(exe,[test,'--ignored','--exact','--nocapture','--test-threads=1'],
            {cwd:root,env:{...E,W636_MODE:op},encoding:'utf8',timeout:45000,killSignal:'SIGKILL',maxBuffer:1048576});
        if(child.error)throw child.error;
        assert.equal(child.status,0,child.stdout+'\n'+child.stderr);
        assert.match(child.stdout,/test result: ok\. 1 passed; 0 failed;/);
        const prefix='W636-RUST '+E.W636_NONCE+' '+op+' ';
        const logs=child.stdout.split(/\r?\n/);const found=logs.filter(l=>l.includes(prefix));assert.equal(found.length,1);
        const rustPid=Number(found[0].split(prefix)[1]);assert.ok(Number.isInteger(rustPid)&&rustPid>0);
        if(Number.isInteger(child.pid)&&child.pid>0)assert.equal(rustPid,child.pid);
        assert.notEqual(rustPid,process.pid);
        const line=child.stdout.split(/\r?\n/).find(x=>x.includes('W636-PROBE '));
        return {rustPid,...(line?{reverse:JSON.parse(line.split('W636-PROBE ')[1])}:{})};
    };
    const server={type:'http',url:'https://witness.invalid/mcp'};
    const docs=files.map((_,i)=>({witness:{source:i,note:'untouched'},enabledServers:['non-demo'],disabledServers:['other'],
        mcpServers:{['keep'+i]:{...server}}}));
    docs[2].mcpServers.demo={...server}; docs[1].mcpServers.demo={command:'never-execute-w636'};
    for(let i=0;i<files.length;i++){ fs.mkdirSync(path.dirname(files[i]),{recursive:true});fs.writeFileSync(files[i],JSON.stringify(docs[i])+'\n',{flag:'wx'}); }
    fs.mkdirSync(path.join(root,'data'));
    const before=fingerprint(), evidence=[];
    for(const {p,index,flavor} of paths){
        const l=take(p);
        try{ assert.equal(isFileLockHeld(p),true); evidence.push({role:'stock-holds',index,flavor,...run('busy')}); assert.deepEqual(fingerprint(),before); }
        finally{l.release();}
        assert.equal(isFileLockHeld(p),false);
    }
    for(const scope of ['user','project']){
        evidence.push({role:'desktop-holds',scope,...run('hold-'+scope)});
        for(const {p} of paths){assert.equal(isFileLockHeld(p),false);const l=take(p);l.release();}
        assert.deepEqual(fingerprint(),before);
    }
    evidence.push({role:'scope-shadow',...run('shadow')});
    assert.deepEqual(fingerprint(),before);
    assert.deepEqual(fs.readdirSync(path.join(root,'data')),[]);
    evidence.push({role:'actual-commit',...run('ok')}); // unrelated files remain byte-exact
    const after=fingerprint();
    for(let i=0;i<files.length;i++) if(i!==2) assert.equal(after[i],before[i]);
    assert.notEqual(after[2],before[2]);
    const expected=structuredClone(docs[2]);expected.mcpServers.demo.enabled=false;
    assert.deepEqual(JSON.parse(fs.readFileSync(files[2])),expected);
    console.log(JSON.stringify({schema:1,head:E.W636_HEAD,mcpBlob:'ff2c852e2a51b178d870c7c4145d8dc0b0b194b3',os:process.platform,
        arch:process.arch,stockPid:process.pid,natives:__piNativesBuildVersion(),fileLockBlob,bun:Bun.version,
        before,after,evidence,verdict:'PASS'}));
}
