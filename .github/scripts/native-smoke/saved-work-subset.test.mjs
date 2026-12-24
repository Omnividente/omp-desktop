import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {verifyState,rawFor,observe,visibleControl,nativeCheckboxes612,admitAfterStartup612} from './saved-work-subset.mjs'
const rows=['a1','b1'].map((key,i)=>({key,id:'same',cwd:'/p/'+key,filePath:'/s/'+key+'.jsonl',createdAt:'2026-02-16T12:00:00.000Z',native:'unix:1:'+(i+1)+':10'})),term={a1:'terminal-1-1',b1:'terminal-1-2'}
function trace(){const result={installed:true,fault:null,pending:0,permits:null,proofs:2,projectSaves:1,starts:rows.map((r,i)=>({key:r.key,terminalId:term[r.key],pid:10+i})),attached:rows.map(r=>term[r.key]),captures:[],writes:[],gestures:['all','subset']}
 for(const [i,set] of [rows,rows.slice(0,1)].entries()){
  const requests=set.map(({key,id,cwd,filePath,createdAt})=>({id,cwd,filePath,createdAt,terminalId:term[key]}))
  result.captures.push({kind:i?'subset':'all',requests,result:set.map(r=>r.native)});result.writes.push(rawFor(set))
 }
 result.raw=result.writes[1];return result
}
test('real-result proof does not accept a wrong true tab with the same id, a cached stamp, missing native return or duplicate writes',()=>{
 assert.ok(verifyState(trace(),rows,term,2))
 for(const change of [v=>v.captures[1].requests[0].terminalId=term.b1,v=>v.captures[1].requests[0].filePath=rows[1].filePath,v=>v.captures[1].result=[rows[1].native],v=>v.captures[1].result=null,v=>v.raw=rawFor(rows.slice(1)),v=>v.writes.push(v.writes[1]),v=>v.fault='protocol-fallback',v=>v.attached[0]=term.b1,v=>v.starts[1].pid=0,v=>v.pending=1,v=>v.gestures[1]='all']){const v=trace();change(v);assert.equal(verifyState(v,rows,term,2),false)}
})
test('unwanted launch and input calls cannot leave this transport; no manufactured native success',async()=>{
 const {runInNewContext}=await import('node:vm');class Storage{getItem(){return null}setItem(){}removeItem(){}clear(){}}
 for(const [cmd,args] of [['write_terminal',{terminalId:'terminal-1-1',data:'x'}],['start_terminal',{request:{cwd:'/no',args:['oops']}}],['capture_saved_work_tab_stamps',{requests:[{}]}]]){
 let sent=0;const w={fetch(){sent++;throw Error('must never be forwarded')},__TAURI_INTERNALS__:{invoke(){},convertFileSrc:s=>'ipc://localhost/'+s}}
 const c={window:w,Storage,localStorage:new Storage(),console:{warn(){}},document:{addEventListener(){}}}
 assert.ok(runInNewContext('('+observe.toString()+')('+JSON.stringify({rows,windows:false})+')',c));void w.fetch('ipc://localhost/'+cmd,{method:'POST',body:JSON.stringify(args)})
 assert.equal(sent,0);assert.ok(w.__sw612.get().fault)
 }
})
test('fixed source restricts start_target and receipt modes to the two exact fixture resumes',async()=>{
 const raw=await readFile(new URL('./receiver.rs',import.meta.url),'utf8')
 for(const v of ['("workspace", "a1.jsonl", "a1")','("workbench", "b1.jsonl", "b1")','["--cwd", cwd, "--resume", file]','io::stdin().is_terminal()','std::thread::park()'])assert.ok(raw.includes(v))
 for(const v of ['a2.jsonl','b2.jsonl','Command::new','TcpStream','stdin().lock()','io::copy('])assert.ok(!raw.includes(v))
})


test('native checkbox admission rejects hidden selection despite a checked native DOM and permits the two stock appearance spellings',async()=>{
 const {runInNewContext}=await import('node:vm')
 function fixture(appearance,prefixed,accent='auto'){
  class Input {}
  const body={parentElement:null,css:{},getBoundingClientRect:()=>({left:0,top:0,right:500,bottom:400,width:500,height:400})}
  const defaultStyle={display:'block',visibility:'visible',opacity:'1',mixBlendMode:'normal',backgroundImage:'none',boxShadow:'none',pointerEvents:'auto',overflowX:'visible',overflowY:'visible'}
  const inputs=[0,1].map((n)=>{
   const top=30+n*80
   const row={parentElement:body,tagName:'LABEL',css:{},getBoundingClientRect:()=>({left:20,top:top-4,width:400,height:50,right:420,bottom:top+46}),querySelectorAll:()=>[input]}
   const input=Object.assign(new Input(),{type:'checkbox',disabled:false,hidden:false,indeterminate:false,checked:n===0,parentElement:row,labels:[row],css:{},x:29,y:top,
    matches:sel=>sel===':checked'&&input.checked,closest:sel=>sel==='.saved-work-tab-choice'&&row,getBoundingClientRect:()=>({left:29,top,width:13,height:13,right:42,bottom:top+13}),getClientRects:()=>[{}]})
   return input
  })
  const document={hasFocus:()=>true,fonts:{status:'loaded'},querySelectorAll:()=>inputs.map(e=>e.parentElement),activeElement:body,
   elementFromPoint:(x,y)=>inputs.find(e=>x>29&&x<42&&y>e.y&&y<e.y+13)}
  const getComputedStyle=e=>({...defaultStyle,...e.css,getPropertyValue:p=>e.css[p]??({'appearance':appearance,'-webkit-appearance':prefixed,'accent-color':accent}[p]??'')})
  const CSS={supports:()=>accent!==''}
  const context={document,getComputedStyle,CSS,HTMLInputElement:Input,innerWidth:500,innerHeight:400}
  const check=(unfocused=true)=>runInNewContext('('+nativeCheckboxes612.toString()+')([true,false],'+unfocused+')',context)
  return {check,inputs,document}
 }
 for(const v of [['auto','auto'],['auto',''],['','checkbox']])assert.equal(fixture(...v).check(),true)
 for(const v of [['none','none'],['auto','none'],['none','checkbox'],['',''],['button','button'],['auto','auto','transparent']])assert.equal(fixture(...v).check(),false)
 for(const prop of [{opacity:'.01'},{transform:'matrix(.001,0,0,.001,0,0)'},{clipPath:'inset(100%)'},{maskImage:'url(x)'},{filter:'opacity(0)'},{zoom:'0.01'}]){
  const f=fixture('auto','auto');Object.assign(f.inputs[0].parentElement.css,prop);assert.equal(f.check(),false)
 }
 const f=fixture('auto','auto');f.document.activeElement=f.inputs[0];assert.equal(f.check(),false);assert.equal(f.check(false),true)
 f.document.activeElement=null;f.inputs[0].getBoundingClientRect=()=>({left:29,top:30,width:1,height:1,right:30,bottom:31});assert.equal(f.check(),false)
 const g=fixture('auto','auto');g.document.elementFromPoint=()=>g.inputs[0].parentElement;assert.equal(g.check(),false)
})



test('startup requires two same-identity ready frames and refuses snapshot or install failures',async()=>{
 const {runInNewContext}=await import('node:vm')
 const window={},queue=[];let installs=0,token={}
 const context={window,performance:{now:()=>0},requestAnimationFrame:f=>queue.push(f),snapshot(ids){ids.push(token);return {ready:true}},install(){installs++;return true},surface:()=>true}
 const invoke=()=>runInNewContext('('+admitAfterStartup612.toString()+')({},snapshot,install,surface)',context)
 assert.ok(invoke());queue.shift()();assert.equal(window.__sw612Startup.frames,1);token={}
 queue.shift()();assert.equal(window.__sw612Startup.frames,1);assert.equal(installs,0)
 queue.shift()();assert.equal(installs,1);assert.equal(window.__sw612Startup.phase,'installed')
 assert.equal(invoke(),false)
 delete window.__sw612Startup;context.snapshot=()=>{throw Error('not exported')}
 assert.ok(invoke());queue.shift()();assert.equal(window.__sw612Startup.phase,'snapshot-exception');assert.equal(installs,1)
 delete window.__sw612Startup;context.snapshot=ids=>{ids.push(token);return {ready:true}}
 context.install=()=>{throw Error('not exported')}
 assert.ok(invoke());queue.shift()();queue.shift()();assert.equal(window.__sw612Startup.phase,'observer-exception');assert.equal(installs,1)
})

