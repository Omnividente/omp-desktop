// One calibrated WebKitGTK date-input route. No JS focus/value write or fallback.
import {readFile,realpath,lstat,writeFile,appendFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readEvidence} from '../evidence.mjs'
import {HEAD,TREE,DATE,ACTIONS,need,eq,sha,admitEnv,admitEvent,verifyPassed} from './contract.mjs'
export const version='2.52.6-0ubuntu0.24.04.2'
const sequence=['0','3','ArrowRight','0','8','ArrowRight','2','0','2','6']
const groups=[['0','3'],['Right'],['0','8'],['Right'],['2','0','2','6']]
const N=Date.UTC(2026,2,8),name='__ompProjectDateTransportProof'
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const keys=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join('|')===k.slice().sort().join('|')
const valueOK=v=>typeof v==='string'&&/^(?:|\d{1,8}-\d{2}-\d{2})$/.test(v)
const identity=e=>({schema:1,scope:'native-project-search-physical-date',source:HEAD,tree:TREE,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS})
const valKeys=['valid','badInput','typeMismatch','rangeUnderflow','rangeOverflow','stepMismatch','valueMissing']
function localeOK(l){
 return keys(l,['language','navigator','locale','calendar','numbering','order','parts','direction','writingMode'])&&l.language==='en'&&
  typeof l.navigator==='string'&&/^[A-Za-z0-9-]{1,35}$/.test(l.navigator)&&typeof l.locale==='string'&&/^[A-Za-z0-9-]{1,35}$/.test(l.locale)&&
  l.calendar==='gregory'&&l.numbering==='latn'&&l.direction==='ltr'&&l.writingMode==='horizontal-tb'&&eq(l.order,['month','day','year'])&&
  Array.isArray(l.parts)&&l.parts.length===3&&l.parts.every(p=>keys(p,['type','value']))&&eq(l.parts.map(p=>[p.type,p.value]),[['month','03'],['day','08'],['year','2026']])
}
function stateOK(s){
 return keys(s,['focus','focused','field','eventCount'])&&['date','query','other'].includes(s.focus)&&s.focused===true&&
  Number.isInteger(s.eventCount)&&s.eventCount>=0&&s.eventCount<=64&&keys(s.field,['type','value','number','validity'])&&
  s.field.type==='date'&&valueOK(s.field.value)&&(s.field.number===null||Number.isSafeInteger(s.field.number))&&
  keys(s.field.validity,valKeys)&&valKeys.every(k=>typeof s.field.validity[k]==='boolean')
}
const cleanEmpty=s=>stateOK(s)&&s.field.value===''&&s.field.number===null&&s.field.validity.valid===true&&valKeys.slice(1).every(k=>s.field.validity[k]===false)
const validDate=s=>stateOK(s)&&s.field.value===DATE&&s.field.number===N&&s.field.validity.valid===true&&valKeys.slice(1).every(k=>s.field.validity[k]===false)
const eventOK=e=>keys(e,['kind','key','value','trusted'])&&e.trusted===true&&valueOK(e.value)&&
 (e.kind==='keydown'?typeof e.key==='string'&&/^(?:[0-9]|ArrowRight|Tab)$/.test(e.key):['input','change'].includes(e.kind)&&e.key===null)
const keyRows=events=>events.filter(e=>e.kind==='keydown').map(e=>e.key)
export function verifyDateProof(p,e){
 need(keys(p,[...Object.keys(identity(e)),'engineVersion','locale','sequence','initial','focused','blurred','events'])&&
  Object.entries(identity(e)).every(([k,v])=>p[k]===v)&&p.platform==='Linux'&&p.engineVersion===version&&localeOK(p.locale)&&eq(p.sequence,sequence),'date-input')
 const a=p.initial,b=p.focused,c=p.blurred,events=p.events
 need(stateOK(a)&&stateOK(b)&&stateOK(c)&&a.focus==='date'&&b.focus==='date'&&c.focus==='query'&&cleanEmpty(a)&&
  a.eventCount===0&&validDate(b)&&validDate(c)&&b.field.number===c.field.number&&valKeys.every(k=>b.field.validity[k]===c.field.validity[k])&&Array.isArray(events)&&events.length<=64&&events.every(eventOK)&&
  b.eventCount>0&&c.eventCount===events.length&&c.eventCount>b.eventCount,'date-input')
 const entered=events.slice(0,b.eventCount),blurred=events.slice(b.eventCount)
 need(eq(keyRows(entered),sequence)&&entered.some(x=>x.kind==='input'&&x.value===DATE)&&
  blurred.filter(x=>x.kind==='keydown').length>=1&&blurred.filter(x=>x.kind==='keydown').length<=8&&
  blurred.filter(x=>x.kind==='change').length<=1&&blurred.every(x=>x.value===DATE&&(x.kind==='keydown'?x.key==='Tab':x.kind==='change')),'date-input')
 return true
}
function pageDate(sensor,install){
 const sel='.project-dialogue input[type=date]',query='.project-dialogue input[type=search]',els=document.querySelectorAll(sel),x=els[0],q=document.querySelectorAll(query)
 if(els.length!==1||q.length!==1||!(x instanceof HTMLInputElement)||x.type!=='date'||x.disabled||x.readOnly||!x.getClientRects().length||
  window!==window.top||document.title!=='OMP Desktop'||document.contentType!=='text/html'||!['tauri://localhost','tauri://localhost/','tauri://localhost/index.html'].includes(location.href)||
  document.querySelector('.terminal-tab,.terminal-pane,.xterm')||!document.hasFocus())return null
 if(install){
  if(Object.hasOwn(window,sensor))return null
  const state={target:x,events:[],overflow:false}
  Object.defineProperty(window,sensor,{value:state})
  for(const kind of ['keydown','input','change'])x.addEventListener(kind,e=>{
   if(state.events.length>=64){state.overflow=true;return}
   const value=x.value,key=kind==='keydown'&&/^(?:[0-9]|ArrowRight|Tab)$/.test(e.key)?e.key:kind==='keydown'?'other':null
   state.events.push({kind,key,value:/^(?:|\d{1,8}-\d{2}-\d{2})$/.test(value)?value:'other',trusted:e.isTrusted===true})
  },{capture:true,passive:true})
 }
 const state=window[sensor]
 if(!state||state.target!==x||state.overflow)return null
 const fmt=new Intl.DateTimeFormat(document.documentElement.lang,{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'UTC'})
 const parts=fmt.formatToParts(new Date(Date.UTC(2026,2,8))).filter(p=>['month','day','year'].includes(p.type)),opts=fmt.resolvedOptions(),css=getComputedStyle(x),v=x.validity
 return {locale:{language:document.documentElement.lang,navigator:navigator.language,locale:opts.locale,calendar:opts.calendar,numbering:opts.numberingSystem,
  order:parts.map(p=>p.type),parts,direction:css.direction,writingMode:css.writingMode},snapshot:{focus:document.activeElement===x?'date':document.activeElement===q[0]?'query':'other',
  focused:document.hasFocus(),field:{type:x.type,value:x.value,number:Number.isFinite(x.valueAsNumber)?x.valueAsNumber:null,
  validity:{valid:v.valid,badInput:v.badInput,typeMismatch:v.typeMismatch,rangeUnderflow:v.rangeUnderflow,rangeOverflow:v.rangeOverflow,stepMismatch:v.stepMismatch,valueMissing:v.valueMissing}},eventCount:state.events.length},events:state.events}
}
const proofPath=async e=>join(await realpath(e.RUNNER_TEMP),'project-search-date-proof.json')
export function physicalDate({guard,evaluate,x,until,engineVersion}){
 let initial,entered,locale,events=[],done=false
 async function sample(install=false){
  await guard()
  const p=await evaluate('('+pageDate.toString()+')('+JSON.stringify(name)+','+String(install)+')')
  await guard()
  need(keys(p,['locale','snapshot','events'])&&localeOK(p.locale)&&stateOK(p.snapshot)&&Array.isArray(p.events)&&p.events.length===p.snapshot.eventCount&&
   p.events.length<=64&&p.events.every(eventOK)&&eq(p.events.slice(0,events.length),events)&&(!locale||eq(p.locale,locale)),'date-input')
  locale=p.locale;events=p.events;return p.snapshot
 }
 return {
  async enter(){
   need(!initial&&!done&&engineVersion===version,'date-input')
   initial=await sample(true);need(initial.focus==='date'&&cleanEmpty(initial)&&events.length===0,'date-input')
   let count=0
   for(const g of groups){
    const pre=await sample();need(pre.focus==='date'&&eq(keyRows(events),sequence.slice(0,count)),'date-input')
    await guard();x('key','--clearmodifiers','--delay','70',...g);await guard()
    count+=g.length
    await until('date-input',async()=>{const p=await sample();const k=keyRows(events)
     need(p.focus==='date'&&k.length<=count&&eq(k,sequence.slice(0,k.length)),'date-input')
     return k.length===count},2000)
   }
   entered=await until('date-input',async()=>{const p=await sample();need(p.focus==='date'&&eq(keyRows(events),sequence),'date-input')
    return validDate(p)&&events.some(e=>e.kind==='input'&&e.value===DATE)?p:false},3000)
  },
  async blur(){
   need(initial&&entered&&!done,'date-input');done=true
   const blurred=await sample();const p={...identity(process.env),engineVersion,locale,sequence,initial,focused:entered,blurred,events}
   verifyDateProof(p,process.env)
   const file=await proofPath(process.env),bytes=Buffer.from(JSON.stringify(p))
   need(bytes.length<=16384,'date-input')
   await writeFile(file,bytes,{flag:'wx',mode:0o600})
   need(readEvidence(file,16384)?.equals(bytes),'date-input')
  }
 }
}
// The read-only boundary binds date proof to the actual same-run reader receipt.
// Publisher repeats this against its own bytes and the checked date digest.
export function dateLedgerMatches(p,ledger){
 const start=ledger.ranges[2],end=ledger.ranges[3]
 need(start.label==='date-input'&&end.label==='query-input','date-input')
 const mapped=p.events.filter(x=>x.kind!=='keydown'||x.key==='Tab').map(x=>[x.kind==='keydown'?'key':x.kind,'date',x.key,x.trusted])
 const actual=ledger.events.slice(start.from,end.from).filter(x=>x.target==='date').map(x=>[x.kind,x.target,x.key,x.trusted])
 return eq(mapped,actual)
}
export function boundDateProof(e,bytes,rawReceipt,checkedDigest=null,checkedRawDigest=null){
 try{
  need(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=16384,'date-input')
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),p=JSON.parse(text),digest=sha(bytes)
  need(bytes.equals(Buffer.from(JSON.stringify(p)))&&verifyDateProof(p,e)&&(checkedDigest===null||hex(checkedDigest)&&digest===checkedDigest),'date-input')
  need(Buffer.isBuffer(rawReceipt)&&rawReceipt.length<=131072,'date-input')
  const rtext=new TextDecoder('utf-8',{fatal:true}).decode(rawReceipt),r=JSON.parse(rtext),rawDigest=sha(rawReceipt)
  need(rawReceipt.equals(Buffer.from(JSON.stringify(r)))&&(checkedRawDigest===null||hex(checkedRawDigest)&&rawDigest===checkedRawDigest)&&r.schema===1&&r.scope==='native-project-message-search'&&r.source===HEAD&&r.tree===TREE&&r.witness===e.GITHUB_SHA&&r.run===e.GITHUB_RUN_ID&&
   r.attempt==='1'&&r.platform==='Linux'&&r.engine==='WebKitGTK'&&r.engineVersion===version&&['passed','failed'].includes(r.status)&&Array.isArray(r.actions)&&
   r.actions.length>=3&&r.actions.length<=ACTIONS.length&&eq(r.actions,ACTIONS.slice(0,r.actions.length)),'date-input')
  if(r.status==='passed')need(verifyPassed(r,e)&&dateLedgerMatches(p,r.ledger),'date-input')
  return {bytes,digest,rawDigest}
 }catch{return null}
}
export async function readDateProof(e,rawReceipt,checkedDigest=null,checkedRawDigest=null){
 try{
  need(admitEnv(e,false)&&admitEvent(e,JSON.parse(await readFile(e.GITHUB_EVENT_PATH,'utf8')),false),'date-input')
  const file=await proofPath(e),st=await lstat(file);need(st.isFile()&&!st.isSymbolicLink()&&await realpath(file)===file,'date-input')
  return boundDateProof(e,readEvidence(file,16384),rawReceipt,checkedDigest,checkedRawDigest)
 }catch{return null}
}
if(process.argv[2]==='--validate-date'&&process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const e=process.env
 try{
  const path=join(await realpath(e.RUNNER_TEMP),'project-search-evidence','result.json'),raw=readEvidence(path,131072)
  const date=await readDateProof(e,raw)
  need(date,'date-input');await appendFile(e.GITHUB_OUTPUT,'date_sha256='+date.digest+'\ndate_result_sha256='+date.rawDigest+'\n')
  console.log('Verified actual focused and post-blur segmented date proof.')
 }catch{console.log('Native date proof incomplete or failed.');process.exitCode=1}
}
