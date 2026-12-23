import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createContext, runInContext } from 'node:vm'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { seedSessions591, seedBaseline591, baselineUnchanged591, stale591, expectedSnapshot591, validateTrace591, observe591, visibleText591 } from './transcript-591.mjs'

test('60 real MiB: known rows at boundaries; only the planned single byte may change',async()=>{
 const root=await mkdtemp(join(tmpdir(),'omp-jump-591-'))
 try{
  const dir=join(root,'sessions'),workspace=join(root,'workspace'),settings=join(root,'settings.json')
  await mkdir(dir);await mkdir(workspace);await writeFile(settings,'{"lang":"en"}')
  const f=await seedSessions591(workspace,dir),b=await seedBaseline591(settings,dir,f),h=await open(f.path)
  try {
   for(const [index,text] of [[4,f.marker5],[44,f.marker45]]){
    const buf=Buffer.alloc(500);await h.read(buf,0,500,index*1024*1024-1)
    const [before,line]=buf.toString().split('\n');assert.equal(before,'');assert.equal(JSON.parse(line).message.content[0].text,text)
   }
  }finally{await h.close()}
  await baselineUnchanged591(settings,dir,b,f)
  const after=await stale591(f);assert.equal(after.size-f.original.size,1n);assert.equal(after.mtimeNs,f.original.mtimeNs)
  assert.notEqual(expectedSnapshot591(f.path,after,process.platform==='win32'),expectedSnapshot591(f.path,f.original,process.platform==='win32'))
  await baselineUnchanged591(settings,dir,b,f,after)
  await assert.rejects(baselineUnchanged591(settings,dir,b,f),/history-changed/)
  await writeFile(f.other,'altered');await assert.rejects(baselineUnchanged591(settings,dir,b,f,after),/history-changed/)
  await writeFile(settings,'{}');await assert.rejects(baselineUnchanged591(settings,dir,b,f,after),/settings-changed/)
  await writeFile(join(dir,'extra.jsonl'),'{}');await assert.rejects(baselineUnchanged591(settings,dir,b,f,after),/history-entries/)
 }finally{await rm(root,{recursive:true,force:true})}
})
const vector={dev:42n,ino:4294967303n,ctimeNs:1710000000987654321n,
 mtimeNs:1700000000000000000n,birthtimeNs:1700000000000000000n,size:62914560n}
test('snapshot matches independently calculated Rust input bytes on Unix and Windows',()=>{
 assert.equal(expectedSnapshot591('/tmp/test',vector,false),'1e829fd58a006a8b0536d044c506bf4d62434c0ea199cc21775a3d8c6169d770')
 assert.equal(expectedSnapshot591('/tmp/test',vector,true),'35f765a7856d1fd442829f4974a90d37d1ab325d36cc8245adef53cef801b719')
})
test('trace must bind a single accepted direct page to exact file, identity, timestamp, index and snapshot',()=>{
 const f={path:'/tmp/test',workspace:'/fixture',createdAt:'stamp',id:'id',ms:123,original:vector}
 const changed={...vector,size:vector.size+1n},old=expectedSnapshot591(f.path,vector,false),fresh=expectedSnapshot591(f.path,changed,false)
 const page=(index,snapshot=old)=>({kind:'page',args:{request:{
  path:f.path,overviewUpdatedAt:f.ms,expectedIdentity:{id:f.id,cwd:f.workspace,createdAt:f.createdAt},
  continuation:index===null?null:{index,snapshot}}}})
 const sub=(value,disabled)=>({kind:'submit',value,disabled})
 const events=[{kind:'overview'},{kind:'read',args:{path:f.path}},{kind:'parts'},page(null),
  sub('61','true'),sub('5','true'),sub('45','false'),page(44),sub('5','false'),page(4),sub('45','false'),page(44),
  {kind:'refresh'},{kind:'read',args:{path:f.path}},{kind:'parts'},page(null),sub('45','false'),page(44,fresh)]
 const r={events,bad:0,fulfilled:8,rejected:0,fallback:0,installed:true}
 validateTrace591(r,f,18,false,changed)
 for(const [change,code] of [
  [r=>r.events.splice(5,0,page(4)),'event-order'],[r=>r.events[6].disabled='true','submission'],
  [r=>r.events[7].args.request.continuation.index=43,'cursor'],[r=>r.events[9].args.request.continuation.snapshot='0'.repeat(64),'cursor'],
  [r=>r.events[11].args.request.continuation.index=0,'cursor'],[r=>r.events[17].args.request.continuation.snapshot=old,'cursor'],
  [r=>r.events[17].args.request.continuation.index=0,'cursor'],[r=>r.events.splice(12,2),'event-order'],
  [r=>r.events[7].args.request.path=f.path+'x','identity'],[r=>r.events[7].args.request.overviewUpdatedAt++,'identity'],
  [r=>r.events[7].args.request.expectedIdentity.id='near-id','identity'],[r=>r.fulfilled--,'event-order'],
  [r=>r.bad++,'transport'],[r=>r.fallback++,'transport']]){
   const wrong=structuredClone(r);change(wrong);assert.throws(()=>validateTrace591(wrong,f,18,false,changed),new RegExp(code))
 }
})

test('non-hosted entry refuses before reading profile or starting any executable',()=>{
 const r=spawnSync(process.execPath,['.github/scripts/native-smoke/run.mjs','--jump-591'],
  {env:{...process.env,GITHUB_ACTIONS:'false'},encoding:'utf8'})
 assert.equal(r.status,1);assert.match(r.stderr,/Error: jump-591-admission/)
})

test('ink oracle fails closed for hidden, occluded or offscreen target/status',()=>{
  function visible(change){
    const text='Page evidence', style={color:'rgb(12, 21, 13)',backgroundColor:'rgb(173, 246, 122)',
      filter:'none',opacity:'1',display:'inline',visibility:'visible',getPropertyValue:()=>''}
    const el={innerText:text,matches:()=>true,parentElement:null}
    const child={parentElement:el,contains:x=>x===child}
    const rc={left:10,top:10,right:100,bottom:25,width:90,height:15}
    const doc={hasFocus:()=>true,fonts:{status:'loaded'},querySelectorAll:()=>[el],
      createTreeWalker:()=>{let used=false;return {nextNode(){if(used)return null;used=true;return {parentElement:child,textContent:text}}}},
      createRange:()=>({setStart(){},setEnd(){},getClientRects:()=>[change==='viewport'?{...rc,top:-900,bottom:-885}:rc]}),
      elementFromPoint:()=>change==='covered'?{}:child}
    const css=n=>({...style,...(change==='opacity'&&n===el?{opacity:'0'}:{}),
      ...(change==='ink'&&n===child?{color:'rgba(0, 0, 0, 0)'}:{}),
      ...(change==='fill'&&n===child?{getPropertyValue:()=> 'rgba(0, 0, 0, 0)'}:{})})
    return Function('document','NodeFilter','getComputedStyle','innerWidth','innerHeight',
      'return ('+visibleText591+')(".e","Page evidence")')(doc,{SHOW_TEXT:4},css,1040,710)
  }
  assert.equal(visible(''),true)
  for(const c of ['viewport','covered','opacity','ink','fill']) assert.equal(visible(c),false,c)
})

// The native job runs this after Cargo has fetched the locked crate. Test the
// actual runtime's JS fallback branch, not a reconstruction of its warning.
if (process.env.JUMP591_TAURI_SOURCE) test('pinned real Tauri IPC protocol detects rejected fetch and post-fulfillment JSON fallback',async()=>{
  let source
  if(process.env.JUMP591_TAURI_SOURCE==='registry'){
    const dir=join(process.env.CARGO_HOME || join(homedir(),'.cargo'),'registry','src')
    for(const sub of await readdir(dir,{withFileTypes:true})){
      if(!sub.isDirectory())continue
      const path=join(dir,sub.name,'tauri-2.13.1','scripts','ipc-protocol.js')
      try{source=await readFile(path);break}catch(e){if(e.code!=='ENOENT')throw e}
    }
  }else source=await readFile(process.env.JUMP591_TAURI_SOURCE)
  assert.ok(source)
  assert.equal(createHash('sha256').update(source).digest('hex'),'68ae690606006f733bde75dd8bb6748464954a22c7e83914a93b1abc221d7072')
  const template=source.toString().replace('__TEMPLATE_invoke_key__','"synthetic-local-test"')
    .replace('__TEMPLATE_os_name__','"linux"').replace('__TEMPLATE_fetch_channel_data_command__','"fetch_test_channel"')
    .replace('__RAW_process_ipc_message_fn__','(p)=>({contentType:"application/json", data:JSON.stringify(p)})')
  for(const mode of ['ok','network-error','parse-error']){
    let calls=0,fallbacks=0,nativeCallback=0,warnings=0
    const host={Headers,console:{warn(){warnings++}},document:{addEventListener(){}},
      fetch:async()=>{calls++;if(mode==='network-error')throw Error('network');
        return new Response(mode==='parse-error'?'bad':'{}',{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})},
      ipc:{postMessage(){fallbacks++}},__TAURI_INTERNALS__:{convertFileSrc:s=>'ipc://localhost/'+s,runCallback(){nativeCallback++}}}
    host.window=host
    const ctx=createContext(host)
    runInContext(template,ctx)
    assert.equal(runInContext('('+observe591+')()',ctx),true)
    const send=()=>runInContext('__TAURI_INTERNALS__.postMessage({cmd:"read_session_transcript",callback:1,error:2,payload:{}})',ctx)
    send();await new Promise(r=>setImmediate(r))
    const result=host.__proof591Read()
    assert.equal(calls,1);assert.equal(result.events.length,1)
    if(mode==='ok'){
      assert.equal(nativeCallback,1);assert.equal(result.fulfilled,1);assert.equal(result.rejected,0)
      assert.equal(result.fallback,0);assert.equal(warnings,0);assert.equal(fallbacks,0)
    }else{
      // Even if the old transport successfully delivers this and later opens, the lane is inadmissible.
      send();await new Promise(r=>setImmediate(r))
      assert.equal(calls,1);assert.equal(fallbacks,2);assert.equal(warnings,1);assert.equal(nativeCallback,0)
      assert.equal(result.fallback,1);assert.equal(result.fulfilled,mode==='parse-error'?1:0)
      assert.equal(result.rejected,mode==='network-error'?1:0)
      assert.throws(()=>validateTrace591(result,{},10,false),/jump-591-transport/)
    }
    host.console.warn=()=>{};assert.equal(host.__proof591Read().installed,false)
  }
})
