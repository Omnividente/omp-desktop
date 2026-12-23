import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createContext, runInContext } from 'node:vm'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ready592, seedRefresh592, files592, mutate592, observe592, visibleText592, check592 } from './tab-refresh-592.mjs'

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
test('two real project folders, duplicate ID, locked sidecars allowed only for explicit setup, four precise edits',async()=>{
 const root=await mkdtemp(join(tmpdir(),'omp-refresh-592-')),dir=join(root,'history'),ws=join(root,'workspace')
 try{
  await mkdir(dir);await mkdir(ws);const f=await seedRefresh592(ws,dir,join(root,'settings.json'),join(root,'offline'))
  assert.equal(f.rows[0].id,f.rows[2].id);assert.notEqual(f.rows[0].cwd,f.rows[2].cwd)
  assert.equal((await files592(f,0)).length,0)
  for(const r of f.rows.slice(0,4))await writeFile(r.path+'.omp-desktop.lock','test')
  const leases=await files592(f,4)
  await mutate592(f);assert.deepEqual(await files592(f,4,true),leases)
  for(const r of f.rows.slice(0,4)){
   const [head,user]=String(r.after).trimEnd().split('\n').map(JSON.parse)
   assert.equal(head.title,r.next);assert.equal(head.id,r.id);assert.equal(user.message.content[0].text,r.old)
  }
  await assert.rejects(files592(f,4,false),/history-changed/)
  await writeFile(f.rows[4].path,'bad');await assert.rejects(files592(f,4,true),/history-changed/)
  await writeFile(join(dir,'extra.jsonl'),'bad');await assert.rejects(files592(f,4,true),/history-entries/)
 }finally{await rm(root,{recursive:true,force:true})}
})
test('proof rejects wrong binding, extra background request, replaced tab and non-explicit refresh',()=>{
 const rows=['A1','A2','B1','B2'].map(old=>({old,path:'/fixture/'+old}))
 const state={installed:true,bad:0,rejected:0,pending:0,fallback:0,same:true,pane:3,fulfilled:5,events:[
  {kind:'click',active:3,painted:true,labels:['A1','A2','B1','mine']},{kind:'bootstrap'},
  ...rows.flatMap((r,index)=>[{kind:'focus',index},{kind:'answer',path:r.path}])]}
 check592(state,rows,true)
 for(const change of [r=>r.events[1].kind='read',r=>r.events[3].path=rows[2].path,r=>r.events[0].active=0,
  r=>r.events[0].labels[3]='B2',r=>r.events.push({kind:'bootstrap'}),r=>r.same=false,r=>r.pane=0,r=>r.events[0].painted=false,r=>r.bad++,r=>r.fulfilled--]){
  const wrong=structuredClone(state);change(wrong);assert.throws(()=>check592(wrong,rows,true),/refresh-592-/)
 }
})
test('non-hosted entry refuses before reading profile or starting any executable',()=>{
 const r=spawnSync(process.execPath,['.github/scripts/native-smoke/run.mjs','--refresh-592'],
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
if (process.env.REFRESH592_TAURI_SOURCE) test('pinned real Tauri IPC protocol detects rejected fetch and post-fulfillment JSON fallback',async()=>{
  let source
  if(process.env.REFRESH592_TAURI_SOURCE==='registry'){
    const dir=join(process.env.CARGO_HOME || join(homedir(),'.cargo'),'registry','src')
    for(const sub of await readdir(dir,{withFileTypes:true})){
      if(!sub.isDirectory())continue
      const path=join(dir,sub.name,'tauri-2.13.1','scripts','ipc-protocol.js')
      try{source=await readFile(path);break}catch(e){if(e.code!=='ENOENT')throw e}
    }
  }else source=await readFile(process.env.REFRESH592_TAURI_SOURCE)
  assert.ok(source)
  assert.equal(createHash('sha256').update(source).digest('hex'),'68ae690606006f733bde75dd8bb6748464954a22c7e83914a93b1abc221d7072')
  const template=source.toString().replace('__TEMPLATE_invoke_key__','"synthetic-local-test"')
    .replace('__TEMPLATE_os_name__','"linux"').replace('__TEMPLATE_fetch_channel_data_command__','"fetch_test_channel"')
    .replace('__RAW_process_ipc_message_fn__','(p)=>({contentType:"application/json", data:JSON.stringify(p)})')
  for(const mode of ['ok','network-error','parse-error']){
    let calls=0,fallbacks=0,nativeCallback=0,warnings=0
    const host={Headers,console:{warn(){warnings++}},document:{addEventListener(){},querySelectorAll:()=>[]},
      fetch:async()=>{calls++;if(mode==='network-error')throw Error('network');
        return new Response(mode==='parse-error'?'bad':'{}',{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})},
      ipc:{postMessage(){fallbacks++}},__TAURI_INTERNALS__:{convertFileSrc:s=>'ipc://localhost/'+s,runCallback(){nativeCallback++}}}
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
