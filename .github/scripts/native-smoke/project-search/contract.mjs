// Closed one-shot project message-search native witness contract.
import {createHash} from 'node:crypto'
import {crc32,inflateSync} from 'node:zlib'
export const HEAD='447b5b2005c5dcfe9e28ed4c18eb48d8d24c21c6',TREE='0e6f240595c5d73b24c101bd99c46a1a451c68c6'
export const BASE='def0fd4b348190a921c8dea6d5432d6285808a81'
export const BR='refs/heads/dot/proof-project-message-search-native-once'
export const DATE='2026-03-08',QUERY='  checksum  ',SCOPE='__all-visible-projects__'
export const PROJECTS=['Fixture Alpha','Fixture Bravo','Fixture Hidden']
export const INDICES=[...Array.from({length:45},(_,i)=>i),98,99]
export const HIT_ORDER=[20,11,4]
export const IMAGES=['batch40.png','reader20.png','back20.png','reader11.png','batch45.png','fresh.png']
export const STAGES=['preflight','profile','seed','launch','home','observer','open','scope','date','query','batch20','batch40','reader20','back20','reader11','back11','batch45','reader4','close','fresh','fresh-close','quick-nav','quick-query','quick-select','quick-escape','cleanup','complete']
export const ACTIONS=['open-click','scope-end','date-input','query-input','search-enter','more20-click','results-down','results-down-second','results-up','read20-enter','back20-click','to11-down','read11-enter','back11-enter','more5-click','read4-down','read4-enter','close-escape','fresh-click','fresh-escape','quick-open','quick-query','quick-enter','quick-escape']
export const RETAINED_BATCHES=[{attempted:20,scanned:20,more:20,hits:[]},{attempted:40,scanned:20,more:5,hits:[20,11]},{attempted:45,scanned:5,more:0,hits:[4]}]
export const sha=b=>createHash('sha256').update(b).digest('hex')
export const need=(v,c)=>{if(!v)throw Error(c)}
export const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const hex=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const hex40=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v)
const digits=v=>typeof v==='string'&&/^[1-9]\d{0,30}$/.test(v)
const keys=(obj,expected)=>obj!==null&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).sort().join('|')===expected.slice().sort().join('|')
export function admitEnv(e,windows){
 return e.GITHUB_ACTIONS==='true'&&e.RUNNER_ENVIRONMENT==='github-hosted'&&e.RUNNER_ARCH==='X64'&&
  e.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&e.GITHUB_REF===BR&&e.GITHUB_EVENT_NAME==='push'&&
  e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_JOB==='verify'&&e.SOURCE_SHA===HEAD&&e.SOURCE_TREE===TREE&&e.SOURCE_BASE===BASE&&
  hex40(e.GITHUB_SHA)&&e.GITHUB_SHA!==e.SOURCE_SHA&&digits(e.GITHUB_RUN_ID)&&
  (windows?e.RUNNER_OS==='Windows'&&e.MATRIX_OS==='windows-2022':e.RUNNER_OS==='Linux'&&e.MATRIX_OS==='ubuntu-24.04')
}
export function admitEvent(e,event,windows){
 return admitEnv(e,windows)&&event?.repository?.full_name===e.GITHUB_REPOSITORY&&event.ref===BR&&
  event.before===e.SOURCE_SHA&&event.after===e.GITHUB_SHA&&event.created===false&&event.deleted===false&&event.forced===false
}
export function spec(i,dirs){
 need(INDICES.includes(i)&&Array.isArray(dirs)&&dirs.length===3&&dirs.every(x=>typeof x==='string'&&x.length>3),'fixture-spec')
 const project=i===99?2:i===98?0:i%2
 const id='00000000-0000-4000-8000-'+String(i).padStart(12,'0')
 const timestamp=new Date(Date.UTC(2026,2,8,0,i)).toISOString()
 const title=i===20||i===11?'Same synthetic title':'History '+i
 const text=i===98?'checksum excluded date':i===99?'checksum hidden project':HIT_ORDER.includes(i)?'checksum result '+i:'ordinary synthetic '+i
 const mtime=(i===98?new Date(2026,2,9,12):new Date(2026,2,8,12)).getTime()+i*1000
 const rows=[{type:'session',version:3,id,timestamp,cwd:dirs[project],title,titleSource:'user'},
  {type:'message',id:'a5460001',parentId:null,timestamp,message:{role:'user',content:[{type:'text',text}],timestamp:Date.parse(timestamp)}}]
 const name=timestamp.replace(/[:.]/g,'-')+'_'+id+'.jsonl'
 return {i,project,id,title,text,name,mtime,data:Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n')+'\n')}
}
export const FAILURES=new Set(['operation','interrupted','driver-request','cdp-command','cdp-timeout','webview-evaluation','hosted-only','event-admission',
 'source-binding','source-file','binary-changed','plain-file','plain-dir','unexpected-path','fixture-scope','fixture-spec','fixture-inventory',
 'known-folder-child','known-folder-shape','known-folder-verdict','known-folder-flags','ordinary-known-folders','fixture-home','compiler-home',
 'private-x11','ordinary-home','private-network','preexisting-binary','proc-stat','actor-changed','actor-bound','actor-root-changed','actor-not-bound',
 'linux-driver-owner','linux-actor-owner','linux-actor-image','linux-engine-tree','owned-actors-gone','owned-image-unknown','process-query',
 'driver-owner','driver-listener','driver-unbound','driver-rebind','driver-not-ready','driver-session','driver-route','driver-close','driver-session-absence',
 'wry-session','desktop-child','webkit-library','gtk-ready','gtk-window','gtk-foreground','gtk-element','webview-listener','webview-listener-address',
 'webview-browser-missing','webview-browser-name','webview-listener-ancestry','webview-probe-query','webview-probe-result','webview-probe-timeout',
 'webview-probe-executable','webview-probe-command','webview-browser-path','webview-page','ambiguous-page','webview-target','webview-version',
 'desktop-exit','shutdown','native-engine','host-origin','home-ready','surface','observer','trusted-event','trusted-ledger','action-target',
 'action-focus','date-input','query-value','scope-value','batch-state','reader-state','back-state','close-focus','fresh-state','quick-state',
 'geometry','webkit-listener','webview-probe-input','receipt-shape','receipt-identity','receipt-fixture','receipt-fixture-rows','receipt-profile','receipt-route','receipt-focus','receipt-ledger','receipt-images','receipt-cleanup','png-header','png-size','png-format','png-chunk','png-length','png-crc','png-order','png-end','png-critical','png-data','png-deflate',
 'png-filter','receipt-image','immutable','cleanup-unverified','source-final'])
export function png(bytes,allowMetadata=false){
 need(Buffer.isBuffer(bytes)&&bytes.length>=1024&&bytes.length<=8*1024*1024&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&bytes.readUInt32BE(8)===13&&bytes.toString('ascii',12,16)==='IHDR','png-header')
 const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20),color=bytes[25]
 need(width>=1000&&width<=1680&&height>=600&&height<=1050,'png-size')
 need(bytes[24]===8&&(color===2||color===6)&&bytes[26]===0&&bytes[27]===0&&bytes[28]===0,'png-format')
 let offset=8,count=0,palette=false,endedData=false,ended=false
 const idat=[]
 while(offset<bytes.length){
   need(++count<=4096&&offset+12<=bytes.length,'png-chunk')
   const length=bytes.readUInt32BE(offset),end=offset+12+length
   need(end<=bytes.length,'png-length')
   const type=bytes.toString('latin1',offset+4,offset+8)
   need(/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)&&crc32(bytes.subarray(offset+4,end-4))===bytes.readUInt32BE(end-4),'png-crc')
   // Preserve the actual static RGB(A) sample stream, not text, profiles or other metadata.
   need(allowMetadata===true||['IHDR','IDAT','IEND'].includes(type),'png-metadata')
   need(!['tRNS','acTL','fcTL','fdAT'].includes(type),'png-semantics')
   if(type==='IHDR')need(count===1&&length===13,'png-order')
   else if(type==='PLTE'){
     need(count>1&&!palette&&!idat.length&&length>=3&&length<=768&&length%3===0,'png-order');palette=true
   }else if(type==='IDAT'){
     need(count>1&&!endedData,'png-order');idat.push(bytes.subarray(offset+8,end-4))
   }else if(type==='IEND'){
     need(length===0&&idat.length>0&&end===bytes.length,'png-end');ended=true;break
   }else{
     need(/[a-z]/.test(type[0]),'png-critical')
     if(idat.length)endedData=true
   }
   offset=end
 }
 need(ended,'png-end')
 const compressed=Buffer.concat(idat),stride=1+width*(color===2?3:4),size=stride*height
 need(compressed.length>0,'png-data')
 let decoded
 try{decoded=inflateSync(compressed,{maxOutputLength:size,info:true})}catch{throw Error('png-deflate')}
 need(decoded.buffer.length===size&&decoded.engine.bytesWritten===compressed.length,'png-data')
 for(let row=0;row<height;row++)need(decoded.buffer[row*stride]<=4,'png-filter')
 return {bytes:bytes.length,sha256:sha(bytes),width,height}
}

export function cleanPng(bytes){
 // Full original CRC/order/deflate validation before retaining only structural
 // chunks. No re-encoding, pixel synthesis, crop or transformation.
 png(bytes,true)
 const chunks=[bytes.subarray(0,8)]
 for(let offset=8;offset<bytes.length;){
   const end=offset+12+bytes.readUInt32BE(offset),type=bytes.toString('latin1',offset+4,offset+8)
   if(['IHDR','IDAT','IEND'].includes(type))chunks.push(bytes.subarray(offset,end))
   offset=end
 }
 const clean=Buffer.concat(chunks)
 png(clean)
 return clean
}
export function verifyPassed(r,e){
 need(keys(r,['schema','scope','status','failure','detail','stage','phase','source','tree','witness','run','attempt','platform','engine','engineVersion','productBinary',
 'beforeActorsAbsent','fixture','profile','actions','batches','reads','backs','closeFocus','fresh','quick','ledger','images','cleanup']),'receipt-shape')
 need(r.schema===1&&r.scope==='native-project-message-search'&&r.status==='passed'&&r.failure===null&&r.detail===null&&r.stage==='complete'&&r.phase==='complete'&&
  r.source===HEAD&&r.tree===TREE&&r.witness===e.GITHUB_SHA&&r.run===e.GITHUB_RUN_ID&&r.attempt==='1'&&r.platform===e.RUNNER_OS&&
  r.engine===(e.RUNNER_OS==='Windows'?'WebView2':'WebKitGTK')&&/^[0-9][A-Za-z0-9.+:~-]{0,80}$/.test(r.engineVersion)&&hex(r.productBinary)&&
  r.beforeActorsAbsent===true,'receipt-identity')
 const f=r.fixture,p=r.profile,c=r.cleanup
 need(keys(f,['rows','seed','final','canaries','canariesFinal'])&&Array.isArray(f.rows)&&f.rows.length===47&&hex(f.seed)&&f.final===f.seed&&
  hex(f.canaries)&&f.canariesFinal===f.canaries,'receipt-fixture')
 need(f.rows.every((row,j)=>keys(row,['i','project','id','bytes','hash','pathHash','mtime'])&&row.i===INDICES[j]&&
  row.project===(row.i===99?2:row.i===98?0:row.i%2)&&row.id==='00000000-0000-4000-8000-'+String(row.i).padStart(12,'0')&&
  Number.isInteger(row.bytes)&&row.bytes>=200&&row.bytes<=2048&&hex(row.hash)&&hex(row.pathHash)&&Number.isSafeInteger(row.mtime)&&row.mtime>0)&&
  new Set(f.rows.map(row=>row.pathHash)).size===47&&new Set(f.rows.map(row=>row.hash)).size===47&&
  f.rows.slice(1,45).every((row,i)=>row.mtime-f.rows[i].mtime===1000)&&f.rows[45].mtime>f.rows[44].mtime&&
  sha(JSON.stringify(f.rows))===f.seed,'receipt-fixture-rows')
 need(keys(p,['seed','baseline','final','knownFolders','ordinaryPathsAbsent','missingRuntime'])&&hex(p.seed)&&hex(p.baseline)&&p.final===p.baseline&&
  p.knownFolders===true&&p.ordinaryPathsAbsent===true&&p.missingRuntime===true,'receipt-profile')
 need(eq(r.actions,ACTIONS)&&eq(r.batches,RETAINED_BATCHES)&&Array.isArray(r.reads)&&r.reads.length===3&&
  r.reads.every((x,j)=>keys(x,['i','pathHash','scopeProject','readOnly','query','marker','noTerminal'])&&x.i===HIT_ORDER[j]&&
  x.pathHash===f.rows.find(row=>row.i===x.i).pathHash&&x.scopeProject===x.i%2&&x.readOnly===true&&x.query==='checksum'&&
  x.marker==='checksum result '+x.i&&x.noTerminal===true),'receipt-route')
 need(eq(r.backs,[{i:20,snapshot:true,focus:true,oneModal:true},{i:11,snapshot:true,focus:true,oneModal:true}])&&
  r.closeFocus===true&&r.fresh===true&&r.quick===true,'receipt-focus')
 need(keys(r.ledger,['trusted','clicks','keys','inputs','tabs','bounded','events','ranges'])&&r.ledger.trusted===true&&r.ledger.bounded===true&&
  Number.isInteger(r.ledger.clicks)&&r.ledger.clicks>=5&&r.ledger.clicks<=32&&Number.isInteger(r.ledger.keys)&&
  r.ledger.keys>=12&&r.ledger.keys<=192&&Number.isInteger(r.ledger.inputs)&&r.ledger.inputs>=3&&r.ledger.inputs<=128&&
  Number.isInteger(r.ledger.tabs)&&r.ledger.tabs>=0&&r.ledger.tabs<=120&&verifyLedger(r.ledger),'receipt-ledger')
 need(Array.isArray(r.images)&&eq(r.images.map(x=>x.name),IMAGES)&&r.images.every(x=>keys(x,['name','bytes','sha256','width','height'])&&
   Number.isInteger(x.bytes)&&x.bytes>=1024&&x.bytes<=8*1024*1024&&hex(x.sha256)&&Number.isInteger(x.width)&&x.width>=1000&&x.width<=1680&&
   Number.isInteger(x.height)&&x.height>=600&&x.height<=1050),'receipt-images')
 need(keys(c,['actors','engines','observedAbsent','runtimeScopeAbsent','binaryUnchanged','sourceUnchanged','rootRemoved','runtimeRemoved','ordinaryPathsAbsent'])&&
  Number.isInteger(c.actors)&&c.actors>=2&&c.actors<=128&&Number.isInteger(c.engines)&&c.engines>=1&&c.engines<c.actors&&
  ['observedAbsent','runtimeScopeAbsent','binaryUnchanged','sourceUnchanged','rootRemoved','runtimeRemoved','ordinaryPathsAbsent'].every(k=>c[k]===true),'receipt-cleanup')
 return true
}

const eventTargets=['trigger','query','date','scope','submit','more','results','back','readerClose','nav','searchClose',null]
const eventKeys=['CtrlShiftP','ShiftTab','Tab','Enter','Escape','End','ArrowDown','ArrowUp']
const actionEvents=[
 ['click','trigger'],['key','scope','End'],['field','date'],['field','query'],['key','query','Enter'],['click','more'],
 ['key','query','ArrowDown'],['key','results','ArrowDown'],['key','results','ArrowUp'],['key','results','Enter'],['click','back'],
 ['key','results','ArrowDown'],['key','results','Enter'],['key','back','Enter'],['click','more'],['key','query','ArrowDown'],['key','results','Enter'],
 ['key','readerClose','Escape'],['click','trigger'],['key','query','Escape'],['key','trigger','CtrlShiftP'],['field','nav'],['key','nav','Enter'],['key','query','Escape']
]
export function verifyLedger(l){
 if(!Array.isArray(l.events)||l.events.length>512||!l.events.every(x=>keys(x,['kind','target','key','trusted'])&&x.trusted===true&&
  eventTargets.includes(x.target)&&(
    x.kind==='key'&&eventKeys.includes(x.key)||
    x.kind==='click'&&x.key===null&&['trigger','submit','more','results','back'].includes(x.target)||
    ['input','change'].includes(x.kind)&&x.key===null&&['query','date','scope','nav'].includes(x.target))))return false
 if(l.clicks!==l.events.filter(x=>x.kind==='click').length||l.keys!==l.events.filter(x=>x.kind==='key').length||
  l.inputs!==l.events.filter(x=>['input','change'].includes(x.kind)).length||
  l.tabs!==l.events.filter(x=>x.kind==='key'&&x.key==='Tab').length||
  !Array.isArray(l.ranges)||l.ranges.length!==ACTIONS.length)return false
 let end=0
 const pending=new Set()
 const deferred=x=>x.kind==='change'&&pending.delete(x.target)
 const field=x=>{if(x.kind==='input')pending.add(x.target);else pending.delete(x.target)}
 for(let i=0;i<ACTIONS.length;i++){
   const r=l.ranges[i],[kind,target,key]=actionEvents[i]
   if(!keys(r,['label','from','to'])||r.label!==ACTIONS[i]||!Number.isInteger(r.from)||!Number.isInteger(r.to)||r.from<end||r.to<=r.from||r.to>l.events.length)return false
   // Only trusted Tab events or one change after an actually observed pending
   // field input may occur between action windows. No unrelated activation.
   if(!l.events.slice(end,r.from).every(x=>x.kind==='key'&&x.key==='Tab'||deferred(x)))return false
   const slice=l.events.slice(r.from,r.to),clicks=slice.filter(x=>x.kind==='click'),keysSeen=slice.filter(x=>x.kind==='key'),fields=slice.filter(x=>x.kind==='input'||x.kind==='change')
   if(kind==='field'){
     const limit=target==='date'?16:target==='query'?QUERY.length+2:14
     if(clicks.length||keysSeen.length||fields.length<1||fields.length>limit||fields.some(x=>x.target!==target))return false
     for(const x of fields)field(x)
   }else if(kind==='click'){
     if(clicks.length!==1||clicks[0].target!==target||keysSeen.length||!fields.every(deferred))return false
   }else{
     if(keysSeen.length!==1||keysSeen[0].key!==key||keysSeen[0].target!==target)return false
     const induced=key==='Enter'?(target==='query'?'submit':target==='results'?'results':target==='back'?'back':null):null
     if(clicks.length>(induced?1:0)||clicks.some(x=>x.target!==induced||slice.indexOf(x)<slice.indexOf(keysSeen[0])))return false
     if(target==='scope'&&key==='End'){
       if(fields.length<1||fields.length>2||fields.some(x=>x.target!=='scope'))return false
       for(const x of fields)field(x)
     }else if(!fields.every(deferred))return false
   }
   end=r.to
 }
 return end===l.events.length
}
