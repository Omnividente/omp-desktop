// #657 native witness only. Finite receipt; no UI text, paths or stack traces.
export const HEAD='142837289076bc49775f08a21516d7c8d063430c',TREE='e6e8b12bfe7ee48d2963d55c68317ee16cfe0e1f',BASE='def0fd4b348190a921c8dea6d5432d6285808a81'
export const BR='refs/heads/dot/proof-archive-reading-position-native-once'
export const ACTIONS=['open','search','tab-model','tab-date','tab-row','page','hide-mid','refresh','reopen-mid','search','tab-model','tab-date','tab-row','end','hide-bottom','reopen-bottom']
export const STAGES=['preflight','profile','seed','launch','home','observer',...new Set(ACTIONS),'mid-before','insert','hidden-refresh','mid-after','bottom-before','bottom-after','cleanup','complete']
export const IMAGES=['bottom-before.png','bottom-after.png']
export const need=(v,c)=>{if(!v)throw Error(c)}
export const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
// The runner writes exactly one canonical serialization. Reject ambiguous raw bytes,
// including duplicate decoded keys, before publishing any complete receipt.
export const canonicalReceipt=(bytes,value)=>Buffer.isBuffer(bytes)&&bytes.equals(Buffer.from(JSON.stringify(value)+'\n'))
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const keys=(o,k)=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join('|')===k.slice().sort().join('|')
const integer=(n,a,b)=>Number.isInteger(n)&&n>=a&&n<=b
const num=(n,a,b)=>typeof n==='number'&&Number.isFinite(n)&&n>=a&&n<=b
const close=(a,b)=>Math.abs(a-b)<=1
export function admission(e,event){
 return e.GITHUB_ACTIONS==='true'&&e.RUNNER_ENVIRONMENT==='github-hosted'&&e.RUNNER_ARCH==='X64'&&
 e.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&e.GITHUB_REF===BR&&e.GITHUB_EVENT_NAME==='push'&&
 e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_JOB==='verify'&&e.SOURCE_SHA===HEAD&&e.SOURCE_TREE===TREE&&e.SOURCE_BASE===BASE&&
 /^[a-f0-9]{40}$/.test(e.GITHUB_SHA)&&e.GITHUB_SHA!==HEAD&&/^[1-9]\d{0,30}$/.test(e.GITHUB_RUN_ID)&&
 ((e.RUNNER_OS==='Windows'&&e.MATRIX_OS==='windows-2022')||(e.RUNNER_OS==='Linux'&&e.MATRIX_OS==='ubuntu-24.04'))&&
 event?.repository?.full_name===e.GITHUB_REPOSITORY&&event.ref===BR&&event.before===HEAD&&event.after===e.GITHUB_SHA&&
 event.created===false&&event.deleted===false&&event.forced===false
}
export function geometry(g,n){
 return keys(g,['title','top','offset','rowTop','client','height','padTop','padBottom','rendered','viewW','viewH'])&&
 integer(g.title,0,n-1)&&num(g.top,0,20000)&&num(g.offset,0,56.999999)&&num(g.rowTop,-57,0.01)&&
 integer(g.client,80,900)&&integer(g.height,18000,19000)&&g.padTop===2&&g.padBottom===4&&
 integer(g.rendered,2,48)&&g.rendered<n&&integer(g.viewW,1000,1680)&&integer(g.viewH,600,1050)&&
 close(g.height,n*57+6)&&g.top<=g.height-g.client+1&&close(g.top,2+(n-1-g.title)*57+g.offset)&&close(g.rowTop,-g.offset)
}
export function restored(a,b,delta){
 return a.title===b.title&&close(a.offset,b.offset)&&close(a.top+delta,b.top)&&a.client===b.client&&a.viewW===b.viewW&&a.viewH===b.viewH
}
export function positions(p){
 if(!keys(p,['midBefore','midAfter','bottomBefore','bottomAfter']))return false
 const a=p.midBefore,b=p.midAfter,c=p.bottomBefore,d=p.bottomAfter
 return geometry(a,320)&&a.top>100&&a.title<319&&a.top<a.height-a.client-100&&
 geometry(b,321)&&restored(a,b,57)&&
 geometry(c,321)&&geometry(d,321)&&c.top>1000&&close(c.top,c.height-c.client)&&close(d.top,d.height-d.client)&&restored(c,d,0)
}
export const EVENTS=['ctrl-b','search-click','model-tab','date-tab','row-tab','page-down','ctrl-b','refresh-click','ctrl-b','search-click','model-tab','date-tab','row-tab','end','ctrl-b','ctrl-b']
// Page observer returns only closed names; no arbitrary key, path or text.
export function expectedEvents(events){return Array.isArray(events)&&eq(events,EVENTS)}
export function verifyPassed(r,e){
 need(keys(r,['schema','scope','status','stage','failure','detail','source','tree','witness','run','attempt','platform','engine','engineVersion','productBinary','fixture','profile','positions','motion','actions','events','hidden','cleanup','images']),'receipt-shape')
 need(r.schema===1&&r.scope==='native-archive-reading-position'&&r.status==='passed'&&r.stage==='complete'&&r.failure===null&&r.detail===null&&
 r.source===HEAD&&r.tree===TREE&&r.witness===e.GITHUB_SHA&&r.run===e.GITHUB_RUN_ID&&r.attempt==='1'&&r.platform===e.RUNNER_OS&&
 r.engine===(e.RUNNER_OS==='Windows'?'WebView2':'WebKitGTK')&&/^[0-9][A-Za-z0-9.+:~-]{0,80}$/.test(r.engineVersion)&&hex(r.productBinary),'receipt-identity')
 const f=r.fixture,p=r.profile,c=r.cleanup
 need(keys(f,['count','finalCount','seed','originalsFinal','inserted','final','canary','canaryFinal'])&&f.count===320&&f.finalCount===321&&
 [f.seed,f.originalsFinal,f.inserted,f.final,f.canary,f.canaryFinal].every(hex)&&f.seed===f.originalsFinal&&f.canary===f.canaryFinal&&f.final!==f.seed,'receipt-fixture')
 need(keys(p,['baseline','final','private','missingRuntime','beforeActorsAbsent'])&&hex(p.baseline)&&p.baseline===p.final&&p.private===true&&p.missingRuntime===true&&p.beforeActorsAbsent===true,'receipt-profile')
 need(keys(r.motion,['pageTopBefore','pageScrolls','endTopBefore','endScrolls'])&&num(r.motion.pageTopBefore,0,2)&&integer(r.motion.pageScrolls,1,2048)&&
 num(r.motion.endTopBefore,0,20000)&&integer(r.motion.endScrolls,1,2048)&&positions(r.positions)&&
 r.positions.bottomBefore.top-r.motion.endTopBefore>100&&eq(r.hidden,[320,320,321,321])&&eq(r.actions,ACTIONS)&&expectedEvents(r.events),'receipt-route')
 need(keys(c,['actors','engines','observedAbsent','runtimeScopeAbsent','binaryUnchanged','sourceUnchanged','rootRemoved','runtimeRemoved','ordinaryPathsAbsent'])&&
 integer(c.actors,2,128)&&integer(c.engines,1,c.actors-1)&&['observedAbsent','runtimeScopeAbsent','binaryUnchanged','sourceUnchanged','rootRemoved','runtimeRemoved','ordinaryPathsAbsent'].every(k=>c[k]===true),'receipt-cleanup')
 need(Array.isArray(r.images)&&r.images.length===IMAGES.length&&r.images.every((v,i)=>keys(v,['name','bytes','sha256','width','height'])&&v.name===IMAGES[i]&&
 integer(v.bytes,1024,8*1024*1024)&&hex(v.sha256)&&integer(v.width,1000,1680)&&integer(v.height,600,1050)),'receipt-images')
 need(r.images.every(v=>v.width===r.images[0].width&&v.height===r.images[0].height),'receipt-images')
 return true
}
