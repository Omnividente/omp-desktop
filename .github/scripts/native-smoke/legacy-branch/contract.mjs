// Pure admission, fixture splice and closed receipt checks.
import {createHash} from 'node:crypto'
import {win32,posix} from 'node:path'
import {crc32,inflateSync} from 'node:zlib'
export const H='c8818c0ff460a60171547c50b94d4dbe3e8f112c',T='9e8b6e417fe3e63a522d1071481203f159f12215'
export const BR='refs/heads/dot/proof-legacy-saved-branch-native-once'
export const F='9589c6192036992b8f9088ab402325909f3230fbbc9e2f99e6b0461bff556125'
export const HOST='c8a1abaaece6e67a1c960eb5a84ec6c338e1123c0b04db1233c930f2d0c229a9'
export const warning='Records that could not be parsed in the read portion: 1. Other records are shown.'
export const branchHelp='Dialogue on the last saved branch. The selection in a running OMP session may differ.'
export const runtimeHint='Cannot start a session. Check the OMP executable path in Settings.'
export const modeLabels=['Dialogue only','Dialogue + service','Saved branch']
export const stages=['ordinary','saved','returned']
export const steps=['read','branch','return','close']
export const images=stages.map(s=>s+'.png')
export const ordinary=[['user','shared'],['assistant','archived'],['assistant','current'],['user','after compaction']]
export const saved=ordinary.filter(x=>x[1]!=='archived')
export const sha=b=>createHash('sha256').update(b).digest('hex')
export const need=(v,c)=>{if(!v)throw Error(c)}
const hex=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const hex40=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v)
const digits=v=>typeof v==='string'&&/^[1-9]\d{0,30}$/.test(v)
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const keys=(obj,expected)=>obj!==null&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).sort().join('|')===expected.slice().sort().join('|')
export function admitEnv(e,windows){
 return e.GITHUB_ACTIONS==='true'&&e.RUNNER_ENVIRONMENT==='github-hosted'&&e.RUNNER_ARCH==='X64'&&
  e.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&e.GITHUB_REF===BR&&e.GITHUB_EVENT_NAME==='push'&&
  e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_JOB==='verify'&&digits(e.GITHUB_RUN_ID)&&hex40(e.GITHUB_SHA)&&
  e.RUNNER_OS===(windows?'Windows':'Linux')&&e.MATRIX_OS===(windows?'windows-2022':'ubuntu-24.04')
}
export function admit(e,event,binding,windows){
 return admitEnv(e,windows)&&event?.repository?.full_name===e.GITHUB_REPOSITORY&&event.ref===BR&&
  event.before===H&&event.after===e.GITHUB_SHA&&event.created===false&&event.deleted===false&&event.forced===false&&
  binding?.schema===1&&binding.source===H&&binding.tree===T&&binding.branch===BR&&binding.hostSha256===HOST&&
  binding.fixture?.sha256===F&&binding.fixture.bytes===1858&&binding.fixture.rows===6
}
export function fixture(source,cwd,windows){
 const matches=[...source.matchAll(/const FIXTURE: &str = r###"([\s\S]*?)"###;/g)]
 need(matches.length===1,'fixture-constant')
 const raw=matches[0][1]
 need(Buffer.byteLength(raw)===1858&&sha(raw)===F&&raw.endsWith('\n')&&raw.split('\n').length===7&&!raw.includes('\r'),'fixture-source')
 need((windows?win32:posix).isAbsolute(cwd)&&!cwd.includes('\0'),'fixture-cwd')
 const rows=raw.split('\n'),before=rows[0],header=JSON.parse(before)
 need(header.type==='session'&&header.version===3&&header.id==='018f0000-0000-7000-8000-000000000001'&&header.cwd==='/test/project'&&header.timestamp==='2026-01-01T00:00:00.000Z','fixture-header')
 const needle='"cwd":"/test/project"',replacement='"cwd":'+JSON.stringify(cwd)
 need(before.split(needle).length===2&&raw.split(needle).length===2,'fixture-splice')
 rows[0]=before.replace(needle,replacement)
 const data=rows.join('\n')
 need(rows[0].replace(replacement,needle)===before&&sha(data.replace(replacement,needle))===F&&JSON.parse(rows[0]).cwd===cwd,'fixture-splice')
 need(data.includes('head \\ud83d…'),'fixture-surrogate')
 return {data,hash:sha(data),bytes:Buffer.byteLength(data)}
}
// Native Linux import png24 and WebView2 CDP screenshots use noninterlaced
// truecolor 8-bit PNG. Deliberately reject other formats, malformed chunks or
// excessive expansion; structural validation does not replace visual review.
export function png(bytes){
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
export function verifyPassed(r,e){
 need(keys(r,['schema','scope','source','tree','witness','run','attempt','platform','status','failure','stage','engine','engineVersion','productBinary','hostHash','fixture','profile','beforeActorsAbsent','clicks','trustedEvents','stages','images','closed','cleanup'])&&
  r.schema===1&&r.scope==='native-synthetic-legacy-reader'&&r.source===H&&r.tree===T&&r.hostHash===HOST&&
  r.witness===e.GITHUB_SHA&&r.run===e.GITHUB_RUN_ID&&r.attempt==='1'&&r.platform===e.RUNNER_OS&&r.status==='passed'&&r.failure===null&&r.stage==='complete','receipt-identity')
 need(r.engine===(e.RUNNER_OS==='Windows'?'WebView2':'WebKitGTK')&&typeof r.engineVersion==='string'&&/^[0-9][A-Za-z0-9.+:~-]{0,80}$/.test(r.engineVersion)&&hex(r.productBinary),'receipt-engine')
 const f=r.fixture,p=r.profile,c=r.cleanup
 need(keys(f,['source','seed','final','bytes','workspace','workspaceFinal','filePathHash'])&&f.source===F&&hex(f.seed)&&f.seed===f.final&&Number.isInteger(f.bytes)&&f.bytes>=1800&&f.bytes<=4096&&hex(f.workspace)&&f.workspace===f.workspaceFinal&&hex(f.filePathHash),'receipt-fixture')
 need(keys(p,['seed','baseline','final','knownFolders','ordinaryPathsAbsent','missingRuntime'])&&hex(p.seed)&&hex(p.baseline)&&p.baseline===p.final&&p.knownFolders===true&&p.ordinaryPathsAbsent===true&&p.missingRuntime===true,'receipt-profile')
 need(r.beforeActorsAbsent===true&&eq(r.clicks,steps)&&eq(r.trustedEvents,steps.map(target=>({trusted:true,target})))&&r.closed===true,'receipt-clicks')
 need(Array.isArray(r.stages)&&r.stages.length===3&&Array.isArray(r.images)&&r.images.length===3,'receipt-stages')
 for(let n=0;n<3;n++){
   const s=r.stages[n],img=r.images[n],expected=n===1?saved:ordinary
   need(keys(s,['stage','rows','mode','warning','path','title','copyEach','forbiddenAbsent','controls','noTerminal','rawCompactionAbsent','help','settings','fixture','workspace'])&&s.stage===stages[n]&&eq(s.rows,expected)&&s.mode===(n===0?'Dialogue only':n===1?'Saved branch':'Dialogue + service')&&s.warning===1&&s.path===true&&s.title===true&&s.copyEach===expected.length&&s.forbiddenAbsent===true&&s.noTerminal===true&&s.rawCompactionAbsent===true&&s.help===(n===1)&&s.settings===p.baseline&&s.fixture===f.seed&&s.workspace===f.workspace,'receipt-stage')
   const c=s.controls,num=n===1?0:1
   need(keys(c,['reread','rereadRenderedDisabled','resumeModel','bulk','bulkRendered'])&&c.reread===num&&c.rereadRenderedDisabled===num&&c.resumeModel===0&&c.bulk===num&&c.bulkRendered===num,'receipt-controls')
   need(keys(img,['name','bytes','sha256','width','height'])&&img.name===images[n]&&hex(img.sha256)&&Number.isInteger(img.bytes)&&img.bytes>=1024&&img.bytes<=8*1024*1024&&Number.isInteger(img.width)&&img.width>=1000&&img.width<=1680&&Number.isInteger(img.height)&&img.height>=600&&img.height<=1050,'receipt-image')
 }
 need(keys(c,['actors','engines','observedAbsent','runtimeScopeAbsent','binaryUnchanged','sourceUnchanged','rootRemoved'])&&Number.isInteger(c.actors)&&c.actors>=2&&c.actors<=128&&Number.isInteger(c.engines)&&c.engines>=1&&c.engines<c.actors&&c.observedAbsent===true&&c.runtimeScopeAbsent===true&&c.binaryUnchanged===true&&c.sourceUnchanged===true&&c.rootRemoved===true,'receipt-cleanup')
 return true
}
