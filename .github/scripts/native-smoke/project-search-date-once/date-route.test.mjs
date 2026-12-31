import test from 'node:test'
import assert from 'node:assert/strict'
import {HEAD,TREE,BASE,BR,CARRIER_BASE,DATE,ACTIONS,admitEnv,admitEvent,sha} from './contract.mjs'
import {physicalDate,verifyDateProof,boundDateProof,dateLedgerMatches,version} from './date-route.mjs'
const e={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',RUNNER_ARCH:'X64',GITHUB_REPOSITORY:'Omnividente/omp-desktop',GITHUB_REF:BR,
 GITHUB_EVENT_NAME:'push',GITHUB_RUN_ATTEMPT:'1',GITHUB_JOB:'verify',SOURCE_SHA:HEAD,SOURCE_TREE:TREE,SOURCE_BASE:BASE,
 GITHUB_SHA:'c'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Linux',MATRIX_OS:'ubuntu-24.04'}
const identity={schema:1,scope:'native-project-search-physical-date',source:HEAD,tree:TREE,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:'1',platform:'Linux'}
const sequence=['0','3','ArrowRight','0','8','ArrowRight','2','0','2','6']
const locale={language:'en',navigator:'en-US',locale:'en',calendar:'gregory',numbering:'latn',order:['month','day','year'],parts:[{type:'month',value:'03'},{type:'day',value:'08'},{type:'year',value:'2026'}],direction:'ltr',writingMode:'horizontal-tb'}
const valid={valid:true,badInput:false,typeMismatch:false,rangeUnderflow:false,rangeOverflow:false,stepMismatch:false,valueMissing:false}
const snap=(focus,value,eventCount)=>({focus,focused:true,field:{type:'date',value,number:value===DATE?Date.UTC(2026,2,8):null,validity:{...valid}},eventCount})
const key=(key,value='')=>({kind:'keydown',key,value,trusted:true})
const field=(kind,value)=>({kind,key:null,value,trusted:true})
const make=()=>({...identity,engineVersion:version,locale:structuredClone(locale),sequence:sequence.slice(),initial:snap('date','',0),focused:snap('date',DATE,11),
 blurred:snap('query',DATE,13),events:[...sequence.map(k=>key(k)),field('input',DATE),key('Tab',DATE),field('change',DATE)]})
const rawResult=()=>Buffer.from(JSON.stringify({...identity,scope:'native-project-message-search',engine:'WebKitGTK',engineVersion:version,status:'failed',actions:ACTIONS.slice(0,3)}))
test('carrier only old exact witness parent and Ubuntu first push',()=>{
 const event={repository:{full_name:e.GITHUB_REPOSITORY},ref:BR,before:CARRIER_BASE,after:e.GITHUB_SHA,created:false,deleted:false,forced:false}
 assert(admitEnv(e,false));assert(admitEvent(e,event,false));assert(!admitEvent(e,{...event,before:HEAD},false))
 assert(!admitEnv({...e,GITHUB_SHA:CARRIER_BASE},false));assert(!admitEnv({...e,RUNNER_OS:'Windows',MATRIX_OS:'windows-2022'},true))
})
test('actual proof shape: focused and post-blur normalized date and trusted exact key sequence',()=>{
 assert(verifyDateProof(make(),e))
 const mutations=[
  p=>p.locale.order.reverse(),p=>p.locale.direction='rtl',p=>p.engineVersion='2.50.4',p=>p.initial.focus='query',
  p=>p.focused.focus='query',p=>p.focused.focused=false,p=>p.blurred.focus='date',p=>p.initial.field.value=DATE,p=>p.initial.field.validity.badInput=true,
  p=>p.focused.field.value='0008-12-03',p=>p.focused.field.number=0,p=>p.blurred.field.validity.badInput=true,
  p=>p.events[2].key='ArrowLeft',p=>p.events[0].trusted=false,p=>p.events[10].value='0008-12-03',p=>p.events[11].key='Enter',
  p=>p.events[12].kind='input',p=>p.blurred.eventCount--,p=>p.sequence.reverse(),p=>p.events.splice(8,0,key('2'))
 ]
 for(const change of mutations){const p=make();change(p);assert.throws(()=>verifyDateProof(p,e))}
})
test('same-run date digest gate rejects missing/substituted or unbound proof',()=>{
 const p=make(),bytes=Buffer.from(JSON.stringify(p)),raw=rawResult(),digest=sha(bytes),rawDigest=sha(raw)
 assert.equal(boundDateProof(e,bytes,raw,digest,rawDigest)?.rawDigest,rawDigest);assert(!boundDateProof(e,bytes,raw,'1'.repeat(64)));assert(!boundDateProof(e,bytes,raw,''))
 const other=make();other.locale.navigator='en-GB'
 assert(verifyDateProof(other,e));assert(!boundDateProof(e,Buffer.from(JSON.stringify(other)),raw,digest))
 for(const delta of [{run:'456'},{engineVersion:'2.50.4'},{actions:ACTIONS.slice(0,2)},{actions:['date-input']}]){
  const r={...JSON.parse(raw),...delta};assert(!boundDateProof(e,bytes,Buffer.from(JSON.stringify(r)),digest))
 }
 assert(!boundDateProof(e,Buffer.from(' '+bytes),raw,digest));assert(!boundDateProof(e,bytes,null,digest))
 const bom=Buffer.from([239,187,191]),bomDate=Buffer.concat([bom,bytes]),bomRaw=Buffer.concat([bom,raw])
 assert(!boundDateProof(e,bomDate,raw,sha(bomDate),rawDigest));assert(!boundDateProof(e,bytes,bomRaw,digest,sha(bomRaw)))
 const distinct=Buffer.from(JSON.stringify({...JSON.parse(raw),actions:ACTIONS.slice(0,4)}))
 assert(boundDateProof(e,bytes,distinct,digest,sha(distinct)));assert(!boundDateProof(e,bytes,distinct,digest,rawDigest))
 assert(!boundDateProof(e,bytes,raw,digest,''));assert(!boundDateProof(e,bytes,raw,digest,'2'.repeat(64)))
})
test('complete finite ledger date-target slice matches trusted fields and Tabs, not component digits/Right',()=>{
 const p=make()
 const eRow=(kind,target,key=null)=>({kind,target,key,trusted:true})
 const l={ranges:[{},{},{label:'date-input',from:1,to:2},{label:'query-input',from:5,to:6}],
  events:[eRow('change','scope'),eRow('input','date'),eRow('key','date','Tab'),eRow('change','date'),eRow('key','scope','Tab'),eRow('input','query')]}
 assert(dateLedgerMatches(p,l))
 for(const edit of [x=>x.events[1].target='query',x=>x.events[2].key='ArrowRight',x=>x.events[3].kind='input',x=>x.events[2].trusted=false,x=>x.ranges[3].from=3]){
  const other=structuredClone(l);edit(other);assert(!dateLedgerMatches(p,other))
 }
})
test('one physical attempt: exact groups, failed focus/locale/key cannot send a later group',async()=>{
 const makeHost=(mode='ok')=>{
  let events=[],calls=[],value=''
  const route=physicalDate({engineVersion:version,guard:async()=>{},evaluate:async()=>{
   const p={locale:structuredClone(locale),snapshot:snap(mode==='focus'?'query':'date',value,events.length),events:structuredClone(events)}
   if(mode==='locale')p.locale.order.reverse()
   return p
  },x:(...args)=>{
   calls.push(args)
   for(const k of args.slice(4))events.push(key(mode==='key'?'ArrowLeft':k==='Right'?'ArrowRight':k,value))
   if(calls.length===5&&mode!=='wrong-date'){value=DATE;events.push(field('input',DATE))}
  },until:async(_code,probe)=>{const p=await probe();assert(p,'bounded mock observation');return p}})
  return {route,calls}
 }
 const good=makeHost();await good.route.enter()
 assert.deepEqual(good.calls,[['key','--clearmodifiers','--delay','70','0','3'],['key','--clearmodifiers','--delay','70','Right'],
  ['key','--clearmodifiers','--delay','70','0','8'],['key','--clearmodifiers','--delay','70','Right'],['key','--clearmodifiers','--delay','70','2','0','2','6']])
 for(const [mode,count] of [['focus',0],['locale',0],['key',1],['wrong-date',5]]){const m=makeHost(mode);await assert.rejects(m.route.enter());assert.equal(m.calls.length,count)}
})
