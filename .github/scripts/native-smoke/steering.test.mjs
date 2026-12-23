import assert from 'node:assert/strict'
import { createContext,runInContext } from 'node:vm'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { receipts,traceOk,observeSteering,selected,visibleText593,draftPairEqual,targetPresent } from './steering.mjs'

test('fresh transaction reads and post-write catalogs, both contracts, including reset',()=>{
 for (const [a,b] of [['steer','aside'],['aside','steer']]){
  assert.equal(receipts('list '+a+'\ntext '+a+'\n','open',a),true)
  for(const bad of ['get '+a,'set '+b,'unexpected','list '+b,'reset '+a]) assert.equal(receipts('list '+a+'\ntext '+a+'\n'+bad+'\n','open',a),false)
  for(const op of ['set','reset']){
   const words=['list '+a,'text '+a,'get '+a,op+' '+b,'list '+b,'text '+b]
   const ok=w=>receipts(w.join('\n')+'\n',op,a,b)
   assert.ok(ok(words))
   for(let i=0;i<words.length;i++){assert.equal(ok(words.filter((_,k)=>k!==i)),false)}
   for(const v of [[...words,op+' '+b],['get '+a,...words],[...words,'unexpected'],[...words,'list '+a],['text '+a,'get '+b,...words.slice(3)]])assert.equal(ok(v),false)
  }
 }
})
test('real fetch object unmodified; only successful fixed Tauri acknowledgement + trusted controls pass',async()=>{
 for(const mode of ['ok','error','missing','rejected','fallback','extra','untrusted','duplicate','wrong','other-operation','provider-key']){
  const hs={},transport=mode==='rejected'?Promise.reject(Error('synthetic')):Promise.resolve({headers:{get(k){assert.equal(k,'Tauri-Response');return mode==='missing'?null:mode==='error'?'error':'ok'}}})
  const w={fetch:()=>transport,console:{warn(){}},__TAURI_INTERNALS__:{convertFileSrc:s=>'ipc://fixture/'+s}}
  const doc={hasFocus:()=>true,addEventListener:(s,f)=>hs[s]=f}
  assert.equal(runInContext('('+observeSteering+')()',createContext({window:w,document:doc})),true)
  const n={matches:s=>s==='#operation-steeringTarget',value:'aside'}
  hs.change({target:n,isTrusted:mode!=='untrusted'})
  const b={matches:s=>s.includes('.primary'),disabled:false}
  hs.click({target:{closest:()=>b},isTrusted:true})
  const d={expectedValue:mode==='wrong'?'aside':'steer',value:'aside',reset:false}
  const x={method:'POST',body:JSON.stringify({request:{update:mode==='provider-key'?{providerEnv:{}}:{},ompConfig:{customProviderUpserts:[],removedCustomProviders:[],roles:{},operationalChanges:{steeringTarget:d,...(mode==='extra'?{extra:d}:{})}}}})}
  const send=()=>w.fetch('ipc://fixture/save_settings_bundle',x)
  assert.equal(send(),transport)
  if(mode==='duplicate')send()
  if(mode==='other-operation')w.fetch('ipc://fixture/start_terminal',{})
  if(mode==='fallback')w.console.warn('IPC custom protocol failed, Tauri will now use the postMessage interface instead')
  await transport.catch(()=>{});await Promise.resolve()
  assert.equal(traceOk(w.__steeringRead(),['change:aside','click:save','send:steer:aside','ok']),mode==='ok',mode)
 }
})
test('a surface must have a real labelled select and a painted selected real option',()=>{
 for (const mode of ['ok','ink','fill','opacity','offscreen','covered','option','association','text','disabled','label','indent','narrow','glyph-overlay']){
  const style={color:'rgb(11, 222, 44)',getPropertyValue:()=>'',fontSize:'14px',fontStyle:'normal',fontWeight:'400',fontFamily:'sans-serif',textIndent:'0px',textAlign:'start',
    direction:'ltr',writingMode:'horizontal-tb',letterSpacing:'normal',wordSpacing:'0px',textTransform:'none',
    paddingTop:'6px',paddingBottom:'6px',paddingLeft:'9px',paddingRight:'9px',borderTopWidth:'1px',borderBottomWidth:'1px',borderLeftWidth:'1px',borderRightWidth:'1px',
    transform:'none',display:'inline',filter:'none',opacity:'1',visibility:'visible'}
  const l={},node={labels:[l],value:'steer',disabled:mode==='disabled',getBoundingClientRect:()=>({width:mode==='narrow'?38:200,height:34,left:30,right:mode==='narrow'?68:230,top:mode==='offscreen'?-1:30,bottom:64}),contains:x=>x===node}
  const opts=['steer','aside'].map((value,i)=>({parentElement:node,value,textContent:i===0?'Directly to the agent':'To a side conversation'}));node.options=opts;node.selectedOptions=[opts[0]]
  if(mode==='option')opts[0].hidden=true
  if(mode==='association')node.labels=[]
  if(mode==='text')opts[0].textContent='steer'
  const doc={querySelector:()=>node,querySelectorAll:()=>[node],elementFromPoint:(x)=>mode==='covered'||(mode==='glyph-overlay'&&x>=50&&x<55)?{}:node,createElement:n=>({getContext:()=>({measureText:()=>({width:115,actualBoundingBoxLeft:0,actualBoundingBoxRight:115,actualBoundingBoxAscent:10,actualBoundingBoxDescent:2})})})}
  const css=n=>({...style,...(mode==='ink'&&n===node?{color:'transparent'}:{}),...(mode==='fill'&&n===opts[0]?{getPropertyValue:()=> 'rgba(0,0,0,0)'}:{}),...(mode==='opacity'&&n===opts[0]?{opacity:'0'}:{}),...(mode==='indent'&&n===node?{textIndent:'120%'}:{})})
  const f=runInContext('('+selected+')',createContext({document:doc,getComputedStyle:css,innerWidth:1000,innerHeight:750}))
  assert.equal(f('steer',()=>mode!=='label'),mode==='ok',mode)
 }
})
test('both draft files need identical content and identity relative to the correct baseline',()=>{
 const pair={settings:{stamp:'1:2:17:100',bytes:Buffer.from('{"language":"en"}')},config:{stamp:'1:3:15:100',bytes:Buffer.from('profile content')}}
 assert.ok(draftPairEqual(pair,pair))
 for(const key of ['settings','config'])for(const change of [{stamp:'1:9:15:100'},{stamp:'1:3:15:101'},{bytes:Buffer.from('new content')}]){
  assert.equal(draftPairEqual(pair,{...pair,[key]:{...pair[key],...change}}),false)
 }
 // Save is allowed to change both files. The successor baseline, not the initial
 // one, is what an unsaved Reset has to preserve.
 const saved={settings:{stamp:'1:4:17:200',bytes:pair.settings.bytes},config:{stamp:'1:5:24:200',bytes:Buffer.from('profile value changed')}}
 assert.equal(draftPairEqual(pair,saved),false)
 assert.ok(draftPairEqual(saved,saved))
 assert.equal(draftPairEqual(saved,{...saved,config:{...saved.config,stamp:'1:6:24:200'}}),false)
})
test('transport observer and inert receiver admission are bound to product sources and protocol',async()=>{
 const sm=new URL('.',import.meta.url),r=await readFile(new URL('receiver.rs',sm),'utf8'),f=await readFile(new URL('run.mjs',sm),'utf8')
 for(const tok of ['NATIVE_FIXTURE_PARENT','canonicalize','one-save','create_new(true)','"get"','"reset"','"unexpected"','19.8.11','19.8.12'])assert.ok(r.includes(tok),tok)
 assert.ok(!r.includes('std::process::Command')&&!r.includes('TcpStream'))
 for(const tok of ['a94b88f5c17ca21b2e0f7e38d4e6151795e6e8c6','0976392e37560099a6d5b5dbb98cce6c560289d3','refs/pull/597/head','github-hosted','steering-admission'])assert.ok(f.includes(tok),tok)
})

test('target admission returns a primitive boolean for missing or React-owned nodes',()=>{
 const selector='#operation-steeringTarget',node={};node.reactOwner=node
 for(const [element,expected] of [[node,true],[null,false]]){
  const document={querySelector:s=>{assert.equal(s,selector);return element}}
  const result=runInContext(targetPresent(selector),createContext({document}))
  assert.equal(result,expected)
  assert.equal(JSON.parse(JSON.stringify(result)),expected)
 }
})
