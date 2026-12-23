import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createContext, runInContext } from 'node:vm'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { verifyHistory596, ready592, seedRefresh592, files592, mutate592, observe592, visibleText592, check592 } from './waiting-filter.mjs'

test('home predicate returns only booleans, even for a non-serializable React-owned button',()=>{
 const node={};node.reactOwner=node
 const rows=new Map([['button[title="Refresh list"]',{disabled:false}],['.project-item[aria-label^="workbench,"]',node],['.session-select[aria-label="A1"]',node]])
 let focused=true
 const probe=()=>Function('document','return ('+ready592+')()')({hasFocus:()=>focused,querySelector:selector=>rows.get(selector)??null})
 assert.equal(probe(),true)
 for(const [key,value] of [...rows]){rows.delete(key);assert.equal(probe(),false);rows.set(key,value)}
 focused=false;assert.equal(probe(),false);focused=true
 rows.set('.terminal-tab',node);assert.equal(probe(),false);rows.delete('.terminal-tab')
 rows.get('button[title="Refresh list"]').disabled=true;assert.equal(probe(),false)
})
test('non-hosted entry refuses before reading profile or starting any executable',()=>{
 const r=spawnSync(process.execPath,['.github/scripts/native-smoke/run.mjs','--waiting-filter'],
  {env:{...process.env,GITHUB_ACTIONS:'false'},encoding:'utf8'})
 assert.equal(r.status,1);assert.match(r.stderr,/Error: refresh-592-admission/)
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
      'return ('+visibleText592+')(".e","Page evidence")')(doc,{SHOW_TEXT:4},css,1040,710)
  }
  assert.equal(visible(''),true)
  for(const c of ['viewport','covered','opacity','ink','fill']) assert.equal(visible(c),false,c)
})

// The native job runs this after Cargo has fetched the locked crate. Test the
// actual runtime's JS fallback branch, not a reconstruction of its warning.
if (process.env.WAITING_TAURI_SOURCE) test('pinned real Tauri IPC protocol detects rejected fetch and post-fulfillment JSON fallback',async()=>{
  let source
  if(process.env.WAITING_TAURI_SOURCE==='registry'){
    const dir=join(process.env.CARGO_HOME || join(homedir(),'.cargo'),'registry','src')
    for(const sub of await readdir(dir,{withFileTypes:true})){
      if(!sub.isDirectory())continue
      const path=join(dir,sub.name,'tauri-2.13.1','scripts','ipc-protocol.js')
      try{source=await readFile(path);break}catch(e){if(e.code!=='ENOENT')throw e}
    }
  }else source=await readFile(process.env.WAITING_TAURI_SOURCE)
  assert.ok(source)
  assert.equal(createHash('sha256').update(source).digest('hex'),'68ae690606006f733bde75dd8bb6748464954a22c7e83914a93b1abc221d7072')
  const template=source.toString().replace('__TEMPLATE_invoke_key__','"synthetic-local-test"')
    .replace('__TEMPLATE_os_name__','"linux"').replace('__TEMPLATE_fetch_channel_data_command__','"fetch_test_channel"')
    .replace('__RAW_process_ipc_message_fn__','(p)=>({contentType:"application/json", data:JSON.stringify(p)})')
  for(const mode of ['ok','network-error','parse-error','rust-error','missing-ack']){
    let calls=0,fallbacks=0,nativeCallback=0,callbackId=null,warnings=0
    const host={Headers,console:{warn(){warnings++}},document:{addEventListener(){},querySelectorAll:()=>[]},
      fetch:async()=>{calls++;if(mode==='network-error')throw Error('network');
        return new Response(mode==='parse-error'?'bad':'{}',{headers:{'Content-Type':'application/json',...(mode!=='missing-ack'&&{'Tauri-Response':mode==='rust-error'?'error':'ok'})}})},
      ipc:{postMessage(){fallbacks++}},__TAURI_INTERNALS__:{convertFileSrc:s=>'ipc://localhost/'+s,runCallback(id){nativeCallback++;callbackId=id}}}
    host.window=host
    const ctx=createContext(host)
    runInContext(template,ctx)
    assert.equal(runInContext('('+observe592+')()',ctx),true)
    assert.equal(host.__proof592Arm(),true)
    const send=()=>runInContext('__TAURI_INTERNALS__.postMessage({cmd:"bootstrap",callback:1,error:2,payload:{}})',ctx)
    send();await new Promise(r=>setImmediate(r))
    const result=host.__proof592Read()
    assert.equal(calls,1);assert.equal(result.events.filter(e=>e.kind==='bootstrap').length,1)
    if(mode==='ok'){
      assert.equal(nativeCallback,1);assert.equal(result.fulfilled,1);assert.equal(result.rejected,0)
      assert.equal(result.fallback,0);assert.equal(warnings,0);assert.equal(fallbacks,0)
    }else if(mode==='rust-error'||mode==='missing-ack'){
      assert.equal(callbackId,2);assert.equal(result.fulfilled,0);assert.equal(result.rejected,1);assert.equal(result.pending,0);assert.equal(result.fallback,0)
      assert.throws(()=>check592(result,[],false),/refresh-592-transport/)
    }else{
      // Even if the old transport successfully delivers this and later opens, the lane is inadmissible.
      send();await new Promise(r=>setImmediate(r))
      assert.equal(calls,1);assert.equal(fallbacks,2);assert.equal(warnings,1);assert.equal(nativeCallback,0)
      assert.equal(result.fallback,1);assert.equal(result.fulfilled,mode==='parse-error'?1:0)
      assert.equal(result.rejected,mode==='network-error'?1:0)
      assert.throws(()=>check592(result,[],false),/refresh-592-transport/)
    }
    host.console.warn=()=>{};assert.equal(host.__proof592Read().installed,false)
  }
})

test('synthetic frontend observer rejects extra input, catalog, answer or approval, and catches invalid trust',()=>{
 const doc={events:{},hasFocus:()=>true,addEventListener(k,f){(this.events[k]??=[]).push(f)},querySelectorAll:()=>[],querySelector:()=>null}
 function host(){const w={fetch:()=>Promise.resolve(),console:{warn(){}},__TAURI_INTERNALS__:{convertFileSrc:s=>'ipc://localhost/'+s}}
   assert.equal(Function('window','document','return ('+observe592+')()')(w,doc),true);assert.equal(w.__proof592Arm(),true);return w}
 const h=host();for(const cmd of ['write_terminal','close_terminal','read_transcript','read_session_answers','approve_tool','start_terminal','save_settings'])h.fetch('ipc://localhost/'+cmd)
 assert.equal(h.__proof592Read().bad,7);assert.equal(h.__proof592Read().events.length,0)
 h.fetch('ipc://localhost/bootstrap');assert.equal(h.__proof592Read().events[0].kind,'bootstrap');assert.equal(h.__proof592Read().pending,1)
 doc.events.change.at(-1)({isTrusted:false,target:{matches:()=>true}});assert.equal(h.__wait595Trusted.bad,1)
})


test('current and retired fixture sidecars: retained empty is required; delayed clean release permitted',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'waiting-sidecars-')),history=join(dir,'a.jsonl'),active=history+'.omp-desktop.lock',retired=join(dir,'other.jsonl.omp-desktop.lock'),files=new Map([[history,Buffer.from('fixture')]])
  try{
    await writeFile(history,'fixture');await writeFile(active,'synthetic-owned');await writeFile(retired,'');const a=new Set([active]),r=new Set([retired])
    await verifyHistory596(dir,files,a,r)
    await writeFile(retired,'pending-drop');const drop=new Promise(resolve=>setTimeout(resolve,30)).then(()=>writeFile(retired,''));await verifyHistory596(dir,files,a,r,600);await drop
    await writeFile(retired,'not-clean');await assert.rejects(verifyHistory596(dir,files,a,r,0),/retired-lock-not-empty/)
    await rm(retired);await assert.rejects(verifyHistory596(dir,files,a,r),/exact-history-entries/)
    await writeFile(retired,'');await writeFile(active,'');await assert.rejects(verifyHistory596(dir,files,a,r),/active-lock-empty/)
    await writeFile(active,'synthetic-owned');await writeFile(join(dir,'unlisted'),'');await assert.rejects(verifyHistory596(dir,files,a,r),/exact-history-entries/)
  }finally{await rm(dir,{recursive:true,force:true})}
})
