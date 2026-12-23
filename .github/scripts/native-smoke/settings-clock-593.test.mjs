import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createContext, runInContext } from 'node:vm'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { clockSample593, seedCatalog593, seedBaseline593, intact593, trace593, observe593, visibleText593 } from './settings-clock-593.mjs'

test('two exact histories and Settings must survive including metadata; explicit catalog marker is outside both',async()=>{
 const root=await mkdtemp(join(tmpdir(),'omp-clock-593-'))
 try{
  const dir=join(root,'sessions'),agent=join(root,'agent'),settings=join(root,'settings.json')
  await mkdir(dir);await mkdir(agent);await writeFile(settings,'{"language":"en"}')
  for(const name of ['a','b'])await writeFile(join(dir,name+'.jsonl'),'{}\n')
  assert.equal((await seedCatalog593(root)).count,26)
  const b=await seedBaseline593(settings,dir)
  await writeFile(join(root,'clock593-explicit'),'1',{flag:'wx'})
  await intact593(root,settings,b)
  await writeFile(join(agent,'config.json'),'{}');await assert.rejects(intact593(root,settings,b),/profile-or-terminal/)
  await rm(join(agent,'config.json'));await writeFile(settings,'{}');await assert.rejects(intact593(root,settings,b),/settings-changed/)
  await writeFile(join(dir,'b.jsonl'),'altered');await assert.rejects(intact593(root,settings,b),/history-changed/)
  await writeFile(join(dir,'c.jsonl'),'{}');await assert.rejects(intact593(root,settings,b),/history-names/)
 }finally{await rm(root,{recursive:true,force:true})}
})
test('an accepted trace binds one trusted click to one delivered refresh; focus, unobserved, duplicate or unsolicited requests fail closed',()=>{
 const idle={installed:true,bad:0,rejected:0,fallback:0,fulfilled:0,focusLost:0,events:[]}
 const pass={...idle,fulfilled:1,events:['click','refresh']}
 trace593(idle,false);trace593(pass,true)
 for(const mod of [{installed:false},{bad:1},{rejected:1},{fallback:1},{fulfilled:0},{focusLost:1},
  {events:['refresh','click']},{events:['click','refresh','refresh']},{events:['refresh']}]){
  assert.throws(()=>trace593({...pass,...mod},true))
 }
 assert.throws(()=>trace593(pass,false))
})

test('clock reads must agree with the independent reset epoch; early, late and unobservable windows fail',()=>{
 const lo=100000,hi=100000,sample=(at,seconds,done=false,firstDone=null)=>({at,seconds,done,firstDone,painted:true})
 const run=(s,tag='quota',before=s.at-5,after=s.at+4,previous=before-200)=>clockSample593(s,before,after,previous,lo,hi,tag)
 assert.equal(run(sample(lo-14220,15)),false);assert.equal(run(sample(lo+352,null,true,lo+299)),true)
 assert.throws(()=>run(sample(lo-14085,null,true,lo-14086)),/quota-early/)
 assert.throws(()=>run(sample(lo-6000,2)),/quota-seconds/)
 const pending={...sample(lo-27000,27),disabled:true};assert.equal(run(pending,'cooldown'),false)
 assert.throws(()=>run({...pending,disabled:false},'cooldown'),/cooldown-pending-enabled/)
 assert.throws(()=>run(sample(hi+7500,null,true,hi+7480),'cooldown'),/cooldown-late/)
 assert.throws(()=>run(sample(hi+600,null,true,hi+562),'quota',hi-300,hi+602,hi-500),/sampling-inconclusive/)
 assert.throws(()=>run(sample(hi+352,null,true,hi+299),'quota',hi+340,hi+356,hi-4000),/sampling-inconclusive/)
})

test('non-hosted entry refuses before reading profile or starting any executable',()=>{
 const r=spawnSync(process.execPath,['.github/scripts/native-smoke/run.mjs','--clock-593'],
  {env:{...process.env,GITHUB_ACTIONS:'false'},encoding:'utf8'})
 assert.equal(r.status,1);assert.match(r.stderr,/Error: clock-593-admission/)
})

test('ink oracle fails closed for hidden, occluded or offscreen target/status',()=>{
  function visible(change){
    const text='Page evidence', style={color:'rgb(12, 21, 13)',backgroundColor:'rgb(173, 246, 122)',
      filter:'none',opacity:'1',display:'inline',visibility:'visible',getPropertyValue:()=>''}
    const el={innerText:text,disabled:change.startsWith('disabled'),matches:()=>true,parentElement:null}
    const child={parentElement:el,contains:x=>x===child}
    const rc={left:10,top:10,right:100,bottom:25,width:90,height:15}
    const doc={hasFocus:()=>true,fonts:{status:'loaded'},querySelectorAll:()=>[el],
      createTreeWalker:()=>{let used=false;return {nextNode(){if(used)return null;used=true;return {parentElement:child,textContent:text}}}},
      createRange:()=>({setStart(){},setEnd(){},getClientRects:()=>[change==='viewport'?{...rc,top:-900,bottom:-885}:rc]}),
      elementFromPoint:()=>change==='covered'?{}:child}
    const css=n=>({...style,...(change==='opacity'&&n===el?{opacity:'0'}:{}),...(change==='disabled-standard'&&n===el?{opacity:'0.48'}:{}),...(change==='disabled-hidden'&&n===el?{opacity:'0'}:{}),
      ...(change==='ink'&&n===child?{color:'rgba(0, 0, 0, 0)'}:{}),
      ...(change==='fill'&&n===child?{getPropertyValue:()=> 'rgba(0, 0, 0, 0)'}:{})})
    return Function('document','NodeFilter','getComputedStyle','innerWidth','innerHeight',
      'return ('+visibleText593+')(".e","Page evidence",true)')(doc,{SHOW_TEXT:4},css,1040,710)
  }
  assert.equal(visible(''),true);assert.equal(visible('disabled-standard'),true)
  for(const c of ['viewport','covered','opacity','ink','fill','disabled-hidden']) assert.equal(visible(c),false,c)
})

// The native job runs this after Cargo has fetched the locked crate. Test the
// actual runtime's JS fallback branch, not a reconstruction of its warning.
if (process.env.CLOCK593_TAURI_SOURCE) test('pinned real Tauri IPC protocol detects rejected fetch and post-fulfillment JSON fallback',async()=>{
  let source
  if(process.env.CLOCK593_TAURI_SOURCE==='registry'){
    const dir=join(process.env.CARGO_HOME || join(homedir(),'.cargo'),'registry','src')
    for(const sub of await readdir(dir,{withFileTypes:true})){
      if(!sub.isDirectory())continue
      const path=join(dir,sub.name,'tauri-2.13.1','scripts','ipc-protocol.js')
      try{source=await readFile(path);break}catch(e){if(e.code!=='ENOENT')throw e}
    }
  }else source=await readFile(process.env.CLOCK593_TAURI_SOURCE)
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
    assert.equal(runInContext('('+observe593+')()',ctx),true)
    const send=()=>runInContext('__TAURI_INTERNALS__.postMessage({cmd:"refresh_omp_config",callback:1,error:2,payload:{}})',ctx)
    send();await new Promise(r=>setImmediate(r))
    const result=host.__clock593Read()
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
      assert.throws(()=>trace593(result,true),/clock-593-transport/)
    }
    host.console.warn=()=>{};assert.equal(host.__clock593Read().installed,false)
  }
})
