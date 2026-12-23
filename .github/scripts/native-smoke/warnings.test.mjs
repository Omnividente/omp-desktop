import {test} from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {shape,traceOK,observe} from './warnings.mjs'
import {focusGeometry,outlinePainted} from './warnings-focus.mjs'
import {axShape,axToken,axFailure,admitAxFailure} from './warnings-ax.mjs'
import {admit,boundedJson,identity,lastKnownStage,stepsExpected,boundedAxFailure} from './warnings-receipt.mjs'
import {runInNewContext} from 'node:vm'
import {mkdtemp,writeFile,link,symlink,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
const dir=join(process.cwd(),'not-read'),f=new Set(['w000.jsonl','w001.jsonl']),base={shell:true,railCollapsed:true,disclosure:true,count:1,open:false,label:'Some history could not be read: 2',triggerVisible:true,closedClean:true,rows:[]}
const msg='Не найден распознаваемый заголовок сессии'
test('hidden rows and absent announcements fail; no silent empty result',()=>{
 assert.ok(shape(base,f,dir,false))
 for(const change of [{closedClean:false},{railCollapsed:false},{disclosure:false},{rows:[null]},{shell:false},{label:'2'},{count:0},{triggerVisible:false}])assert.equal(shape({...base,...change},f,dir,false),false)
})
test('all paths, uniqueness and actual warning text required',()=>{
 const rows=[...f].map(n=>[join(dir,n),msg]),v={...base,open:true,rows}
 assert.ok(shape(v,f,dir,true))
 for(const nope of [[rows[1],rows[1]],rows.slice(1),[[rows[0][0],'wrong'],rows[1]],[null,rows[1]]])assert.equal(shape({...v,rows:nope},f,dir,true),false)
})
const complete={installed:true,bad:0,boots:2,done:2,busy:true,released:true,committed:true,consumed:true,matchingCommit:true}
test('unsuccessful/extra scan or held/stale/uncommitted body never accepted',()=>{
 assert.ok(traceOK(complete,2))
 for(const delta of [{installed:false},{bad:1},{boots:3},{done:1},{headers:true,consumed:false},{committed:false},{matchingCommit:false},{busy:false},{released:false}])assert.equal(traceOK({...complete,...delta},2),false)
})
function transport(){
 const forwarded=[],prefix='http://ipc.localhost/',w={fetch:async u=>{forwarded.push(u);return new Response('{"sessionWarnings":[]}',{headers:{'Tauri-Response':'ok','Content-Type':'application/json'}})},console:{warn(){}},__TAURI_INTERNALS__:{convertFileSrc:s=>prefix+s}}
 let busy=false,notify
 const d={documentElement:{},addEventListener(){},querySelector(s){return s.includes('topbar')?{disabled:busy,classList:{contains:()=>busy}}:null}}
 assert.ok(runInNewContext('('+observe+')("owned/")',{window:w,Response,document:d,MutationObserver:class {constructor(cb){notify=cb}observe(){}}}))
 return {w,forwarded,hit:(cmd,x,opts={})=>w.fetch(prefix+encodeURIComponent(cmd),{method:'POST',body:JSON.stringify(x),...opts}),setBusy(v){busy=v;notify()}}
}
test('no forwarding of unsafe, unknown or malformed command; no thrown fallback',async()=>{
 const {w,forwarded,hit}=transport()
 assert.equal((await hit('plugin:opener|reveal_item_in_dir',{paths:['owned/w000.jsonl']})).headers.get('Tauri-Response'),'ok')
 for(const [cmd,x] of [['plugin:opener|reveal_item_in_dir',{paths:['foreign/w000.jsonl']}],['plugin:opener|open_path',{path:'owned/w000.jsonl'}],['plugin:opener|reveal_item_in_dir',{paths:['owned/w001.jsonl'],other:1}],['open_file',{}],['start_terminal',{}],['save_settings_bundle',{}]]){
  assert.equal((await hit(cmd,x)).headers.get('Tauri-Response'),'error')
 }
 assert.equal((await w.fetch('https://outside.invalid/x',{method:'POST'})).headers.get('Tauri-Response'),'error')
 assert.equal((await hit('bootstrap',{}, {method:'GET'})).headers.get('Tauri-Response'),'error')
 assert.equal(forwarded.length,0);assert.equal(w.__warningReceipt().bad,8)
})
test('headers precede controlled actual JSON body and idle commit; stale state cannot pass',async()=>{
 const {w,forwarded,hit,setBusy}=transport()
 const response=await hit('bootstrap',{})
 assert.equal(response.headers.get('Tauri-Response'),'ok')
 let delivered=false;const body=response.json().then(data=>{delivered=true;return data})
 assert.equal(w.__warningOrder.release(),false)
 setBusy(true);assert.ok(w.__warningOrder.held())
 await Promise.resolve()
 assert.equal(delivered,false);assert.equal(traceOK(w.__warningReceipt(),1),false)
 assert.ok(w.__warningOrder.release());await body
 assert.equal(w.__warningReceipt().done,1);assert.equal(traceOK(w.__warningReceipt(),1),false)
 setBusy(false);assert.ok(traceOK(w.__warningReceipt(),1));assert.equal(forwarded.length,1)
})
test('strict AX group, real trigger, list, same row label and reveal description; orphan/incorrect semantics reject',()=>{
 const p='owned/w000.jsonl',combined=p+' '+msg,label='Some history could not be read: 1',node=(id,role,name,children=[],props=[])=>({nodeId:id,role:{value:role},name:{value:name},childIds:children,properties:props.map(([name,value])=>({name,value:{value}}))})
 const group={...node('g','group',label,['s','l','retry']),backendDOMNodeId:7}
 const trigger=node('s','button',label,[],[['expanded',true],['focusable',true]])
 const list=node('l','list','',['r']),row=node('r','listitem',combined,['b']),button={...node('b','button','Show in explorer',[],[['focusable',true]]),description:{value:combined}},retry=node('retry','button','Retry')
 const all=[group,trigger,list,row,button,retry]
 assert.ok(axShape(all,7,[p],true))
 const repl=(id,node)=>all.map(n=>n.nodeId===id?node:n)
 assert.equal(axShape(all,9,[p],true),false)
 assert.equal(axShape(repl('g',{...group,name:{value:'unrelated'}}),7,[p],true),false)
 assert.equal(axShape(repl('r',{...row,name:{value:'foreign '+msg}}),7,[p],true),false)
 assert.equal(axShape(repl('b',{...button,description:{value:p+' other error'}}),7,[p],true),false)
 assert.equal(axShape(repl('l',{...list,role:{value:'generic'}}),7,[p],true),false)
 assert.equal(axShape(repl('s',node('s','DisclosureTriangle',label,[],[['expanded',true],['focusable',true]])),7,[p],true),false)
 assert.equal(axShape(repl('s',node('s','button',label,[],[['expanded',false],['focusable',true]])),7,[p],true),false)
 const closed=[{...group,childIds:['s']},node('s','button',label,[],[['expanded',false],['focusable',true]])]
 assert.ok(axShape(closed,7,[p],false));assert.equal(axShape([...closed,button],7,[p],false),false)
 assert.equal(axShape([...all,node('foreign','button','Show in explorer')],7,[p],true),false)
})
test('focus requires focus-visible, solid visible outline; disabled paint and absent pixels reject',()=>{
 const clip={getBoundingClientRect:()=>({left:0,top:0,right:30,bottom:40})},el={matches:()=>true,closest:()=>clip,contains:()=>true,parentElement:null,getBoundingClientRect:()=>({left:6,top:10,right:24,bottom:24,width:18,height:14})}
 const style={outlineWidth:'2px',outlineStyle:'solid',outlineOffset:'2px',outlineColor:'rgb(10, 20, 30)',visibility:'visible',display:'block',opacity:'1',filter:'none'}
 const get=change=>runInNewContext('('+focusGeometry+')()',{document:{activeElement:el,hasFocus:()=>true,elementFromPoint:()=>el},innerWidth:30,innerHeight:40,getComputedStyle:()=>({...style,...change})})
 // A wider control supports a complete safe sample strip.
 el.getBoundingClientRect=()=>({left:3,top:8,right:27,bottom:26,width:24,height:18})
 // Widen viewport and control so center edges, away from rounded corners, are large enough.
 clip.getBoundingClientRect=()=>({left:0,top:0,right:30,bottom:40})
 const g=get({});assert.ok(g)
 for(const change of [{outlineStyle:'none'},{outlineWidth:'0px'},{outlineColor:'rgba(10, 20, 30, 0)'},{opacity:'0'}])assert.equal(get(change),null)
 const image={w:30,h:40,n:3,data:Buffer.alloc(30*40*3)}
 assert.equal(outlinePainted(g,image),false)
 for(let i=0;i<image.data.length;i+=3){image.data[i]=10;image.data[i+1]=20;image.data[i+2]=30}
 assert.ok(outlinePainted(g,image))
})
test('bounded receipt rejects unknown fields, stale source, unsafe links, duplicate keys and oversized bytes',async()=>{
 const e={SOURCE_SHA:'a8d8445d4e642af5a1b6e84972dc3cce877e640b',SOURCE_BRANCH:'dot/proof-warning-disclosure-r4-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Linux'}
 assert.equal(identity(e).source,e.SOURCE_SHA);assert.throws(()=>identity({...e,SOURCE_SHA:'b'.repeat(40)}),/invalid-receipt/)
 assert.throws(()=>admit(e,{...identity(e),secret:'not-allowed'},[]),/invalid-receipt/)
 assert.equal(lastKnownStage([{step:'seed'},{step:'launch'},{step:'unknown/private'}]),'launch')
 const root=await mkdtemp(join(tmpdir(),'warning-receipt-test-'))
 try{
  const path=join(root,'raw.json');await writeFile(path,JSON.stringify({ok:true},null,2));assert.deepEqual(boundedJson(path),{ok:true})
  const hard=join(root,'hard');await link(path,hard);assert.throws(()=>boundedJson(path))
  await rm(hard);if(process.platform!=='win32'){const sym=join(root,'symlink');await symlink(path,sym);assert.throws(()=>boundedJson(sym))}
  await writeFile(path,'{"ok":true,"ok":true}');assert.throws(()=>boundedJson(path))
  await writeFile(path,'x'.repeat(65537));assert.throws(()=>boundedJson(path))
 }finally{await rm(root,{recursive:true,force:true})}
})

test('Linux AX diagnostics fail closed: arbitrary text, subprocess, pending, invalid phase/stage, stale identity cannot pass or leak',()=>{
 assert.equal(axToken('error-text'),'error-text');assert.equal(axToken('private /secret'),'error-protocol')
 assert.equal(axFailure('closed-many','ok'),undefined);assert.equal(axFailure('private','error-text'),undefined)
 const code=axFailure('closed-many','pending-summary');assert.equal(admitAxFailure(code),code)
 assert.equal(admitAxFailure('warnings-ax-closed-many-private'),undefined)
 const id={source:'source',witness:'test',run:'123'},raw={...id,status:'failed',failure:code}
 const progress=['seed','launch','collapsed','failed'].map(step=>({step,elapsedMs:1}))
 assert.equal(boundedAxFailure(id,raw,progress),code)
 assert.equal(boundedAxFailure(id,{...raw,witness:'other'},progress),undefined)
 assert.equal(boundedAxFailure(id,{...raw,status:'passed'},progress),undefined)
 assert.equal(boundedAxFailure(id,{...raw,failure:'warnings-ax-closed-many-private'},progress),undefined)
 assert.equal(boundedAxFailure(id,raw,[{step:'seed'}]),undefined)
})
