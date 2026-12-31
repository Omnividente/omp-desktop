// Narrow safe-publication projection for the exact #656 witness. No raw
// untrusted data is retained unless the complete native receipt passes.
import {HEAD,TREE,INDICES,HIT_ORDER,RETAINED_BATCHES,STAGES,ACTIONS,IMAGES,FAILURES,sha,eq,png,verifyPassed,verifyLedger,need} from './contract.mjs'
import {safeNativeFailure} from '../transport-diagnostics.mjs'
const keys=(obj,expected)=>obj!==null&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).sort().join('|')===expected.slice().sort().join('|')
const hex=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const hexOrNull=v=>v===null||hex(v)
const phases=new Set(['admission','probe','ownership','input','observe','target','focus','capture','absence','create','attach','owners','actors','complete'])
const outcomes=new Set(['success','failure','cancelled','skipped'])
const readingErrors=new Set(['missing','unsafe','oversized','invalid'])
const prefix=(value,expected)=>Array.isArray(value)&&value.length<=expected.length&&eq(value,expected.slice(0,value.length))?value:[]
const safeOutcome=v=>outcomes.has(v)?v:'unknown'
const safeReadError=v=>readingErrors.has(v)?v:'unsafe'
function identity(e){
 return {schema:1,scope:'native-project-message-search',source:HEAD,tree:TREE,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS}
}
function validBinding(r,e){return r&&Object.entries(identity(e)).every(([k,v])=>r[k]===v)}
function fixture(r){
 if(!keys(r,['rows','seed','final','canaries','canariesFinal'])||!Array.isArray(r.rows)||r.rows.length!==47||!hex(r.seed)||!hex(r.canaries)||
   !hexOrNull(r.final)||!hexOrNull(r.canariesFinal)||r.final!==null&&r.final!==r.seed||r.canariesFinal!==null&&r.canariesFinal!==r.canaries)return null
 if(!r.rows.every((row,j)=>keys(row,['i','project','id','bytes','hash','pathHash','mtime'])&&row.i===INDICES[j]&&
  row.project===(row.i===99?2:row.i===98?0:row.i%2)&&row.id==='00000000-0000-4000-8000-'+String(row.i).padStart(12,'0')&&
  Number.isInteger(row.bytes)&&row.bytes>=200&&row.bytes<=2048&&hex(row.hash)&&hex(row.pathHash)&&Number.isSafeInteger(row.mtime)&&row.mtime>0)||
  new Set(r.rows.map(x=>x.pathHash)).size!==47||new Set(r.rows.map(x=>x.hash)).size!==47||
  !r.rows.slice(1,45).every((x,j)=>x.mtime-r.rows[j].mtime===1000)||r.rows[45].mtime<=r.rows[44].mtime||sha(JSON.stringify(r.rows))!==r.seed)return null
 return {rows:r.rows,seed:r.seed,final:r.final,canaries:r.canaries,canariesFinal:r.canariesFinal}
}
function profile(p){
 return keys(p,['seed','baseline','final','knownFolders','ordinaryPathsAbsent','missingRuntime'])&&hex(p.seed)&&hexOrNull(p.baseline)&&hexOrNull(p.final)&&
  (p.final===null||p.final===p.baseline)&&p.knownFolders===true&&p.ordinaryPathsAbsent===true&&p.missingRuntime===true?p:null
}
function cleanup(c){
 const bools=['observedAbsent','runtimeScopeAbsent','binaryUnchanged','sourceUnchanged','rootRemoved','runtimeRemoved','ordinaryPathsAbsent']
 return keys(c,['actors','engines',...bools])&&Number.isInteger(c.actors)&&c.actors>=2&&c.actors<=128&&
  Number.isInteger(c.engines)&&c.engines>=1&&c.engines<c.actors&&bools.every(k=>typeof c[k]==='boolean')?c:null
}
function projection(raw,e,exercise,validation){
 const r=raw??{},f=fixture(r.fixture),p=profile(r.profile),actions=prefix(r.actions,ACTIONS)
 const maxBatches=actions.includes('more5-click')?3:actions.includes('more20-click')?2:actions.includes('search-enter')?1:0
 const batches=prefix(r.batches,RETAINED_BATCHES.slice(0,maxBatches))
 const maxReads=actions.includes('read4-enter')?3:actions.includes('read11-enter')?2:actions.includes('read20-enter')?1:0
 const reads=Array.isArray(r.reads)&&r.reads.length<=maxReads&&r.reads.every((x,j)=>keys(x,['i','pathHash','scopeProject','readOnly','query','marker','noTerminal'])&&
   x.i===HIT_ORDER[j]&&f&&x.pathHash===f.rows.find(row=>row.i===x.i).pathHash&&x.scopeProject===x.i%2&&
   x.readOnly===true&&x.query==='checksum'&&x.marker==='checksum result '+x.i&&x.noTerminal===true)?r.reads:[]
 const maxBacks=actions.includes('back11-enter')?2:actions.includes('back20-click')?1:0
 const backs=prefix(r.backs,[{i:20,snapshot:true,focus:true,oneModal:true},{i:11,snapshot:true,focus:true,oneModal:true}].slice(0,Math.min(maxBacks,reads.length)))
 const closeFocus=r.closeFocus===true&&actions.includes('close-escape'),fresh=r.fresh===true&&actions.includes('fresh-click'),quick=r.quick===true&&actions.includes('quick-escape')
 const engine=r.engine===(e.RUNNER_OS==='Windows'?'WebView2':'WebKitGTK')&&typeof r.engineVersion==='string'&&/^[0-9][A-Za-z0-9.+:~-]{0,80}$/.test(r.engineVersion)?r.engine:null
 const failure=raw===null?'evidence-unavailable':r.status==='passed'?'evidence-unverified':FAILURES.has(r.failure)?r.failure:'operation'
 const l=r.ledger,ledger=actions.length===ACTIONS.length&&keys(l,['trusted','clicks','keys','inputs','tabs','bounded','events','ranges'])&&
  l.trusted===true&&l.bounded===true&&verifyLedger(l)?l:null
 return {...identity(e),status:'failed',failure,detail:safeNativeFailure(failure,r.detail)??null,
   stage:STAGES.includes(r.stage)?r.stage:'publication',phase:phases.has(r.phase)?r.phase:'publication',
   nativeReported:r.status==='passed'||r.status==='failed'?r.status:'unavailable',exerciseOutcome:exercise,validationOutcome:validation,
   engine,engineVersion:engine?r.engineVersion:null,productBinary:hex(r.productBinary)?r.productBinary:null,beforeActorsAbsent:r.beforeActorsAbsent===true,
   fixture:f,profile:p,actions,batches,reads,backs,closeFocus,fresh,quick,ledger,images:[],cleanup:cleanup(r.cleanup),
   cleanupFailure:r.cleanupFailure==='cleanup-unverified'?'cleanup-unverified':null}
}
function imageMetadata(raw){
 const a=raw?.images
 if(!Array.isArray(a)||a.length>IMAGES.length||!eq(a.map(x=>x?.name),IMAGES.slice(0,a.length)))return []
 if(!a.every(x=>keys(x,['name','bytes','sha256','width','height'])&&Number.isInteger(x.bytes)&&x.bytes>=1024&&x.bytes<=8*1024*1024&&
   hex(x.sha256)&&Number.isInteger(x.width)&&x.width>=1000&&x.width<=1680&&Number.isInteger(x.height)&&x.height>=600&&x.height<=1050))return []
 return a
}
function completed(name,p){
 if(!p.fixture||!p.profile?.baseline||!p.beforeActorsAbsent||!p.engine||!p.productBinary)return false
 const [stage,batches,reads,backs,action]={
   'batch40.png':['batch40',2,0,0,'more20-click'],
   'reader20.png':['reader20',2,1,0,'read20-enter'],
   'back20.png':['back20',2,1,1,'back20-click'],
   'reader11.png':['reader11',2,2,1,'read11-enter'],
   'batch45.png':['batch45',3,2,2,'more5-click'],
   'fresh.png':['fresh',3,3,2,'fresh-click']
 }[name]
 return STAGES.indexOf(p.stage)>=STAGES.indexOf(stage)&&p.batches.length>=batches&&p.reads.length>=reads&&p.backs.length>=backs&&
   p.actions.includes(action)&&(name!=='fresh.png'||p.closeFocus&&p.fresh)
}
// readImage is called only with declared exact filenames of completed stages.
// It must return same-handle bounded bytes or a fixed failure reason.
export async function makePublication(e,rawRead,readImage,exerciseOutcome,validationOutcome,checkedDigest){
 const exercise=safeOutcome(exerciseOutcome),validation=safeOutcome(validationOutcome)
 let raw=null,sourceDigest=null,rawError=safeReadError(rawRead?.error)
 if(Buffer.isBuffer(rawRead?.bytes)&&rawRead.bytes.length>0&&rawRead.bytes.length<=131072){
   try{
     const text=new TextDecoder('utf-8',{fatal:true}).decode(rawRead.bytes),parsed=JSON.parse(text)
     if(JSON.stringify(parsed)===text&&validBinding(parsed,e)&&['failed','passed'].includes(parsed.status)){
       raw=parsed;sourceDigest=sha(rawRead.bytes);rawError=null
     }else rawError='invalid'
   }catch{rawError='invalid'}
 }
 const checkedReceiptSha256=hex(checkedDigest)?checkedDigest:null
 const receiptBinding=checkedDigest===undefined||checkedDigest===null||checkedDigest===''?'missing':!checkedReceiptSha256?'invalid':sourceDigest===null?'unavailable':checkedReceiptSha256===sourceDigest?'matched':'mismatch'
 const projected=projection(raw,e,exercise,validation),declared=imageMetadata(raw),images=[],files=new Map(),omitted=[]
 for(const name of IMAGES){
   const expected=declared.find(x=>x.name===name)
   if(!expected){omitted.push({name,reason:'not-declared'});continue}
   if(!completed(name,projected)){omitted.push({name,reason:'stage-unverified'});continue}
   let capture
   try{capture=await readImage(name)}catch{capture={error:'unsafe'}}
   if(!Buffer.isBuffer(capture?.bytes)){omitted.push({name,reason:safeReadError(capture?.error)});continue}
   try{
     const actual=png(capture.bytes)
     if(!eq({name,...actual},expected))throw Error('metadata-mismatch')
     files.set(name,capture.bytes);images.push({name,...actual})
   }catch{omitted.push({name,reason:'invalid'})}
 }
 let full=false
 if(raw&&raw.status==='passed'&&exercise==='success'&&validation==='success'&&receiptBinding==='matched'&&omitted.length===0&&images.length===IMAGES.length){
   try{full=verifyPassed(raw,e)===true}catch{}
 }
 projected.images=images
 const result=full?raw:projected
 files.set('result.json',full?rawRead.bytes:Buffer.from(JSON.stringify(result)))
 const publication={...identity(e),status:'ready',publishedStatus:result.status,nativeReported:projected.nativeReported,
  exerciseOutcome:exercise,validationOutcome:validation,rawReceiptSha256:sourceDigest,checkedReceiptSha256,receiptBinding,rawReceiptError:rawError,omitted,
  images:images.map(({name,sha256,bytes,width,height})=>({name,sha256,bytes,width,height})),resultSha256:sha(files.get('result.json'))}
 files.set('publication.json',Buffer.from(JSON.stringify(publication)))
 need(files.size>=2&&files.size<=IMAGES.length+2&&files.get('result.json').length<=131072&&files.get('publication.json').length<=4096,'publication-size')
 return {files,passed:full,publication}
}
