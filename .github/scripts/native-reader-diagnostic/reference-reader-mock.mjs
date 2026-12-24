import {readFile,writeFile,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {strict as assert} from 'node:assert'
const [product,out]=process.argv.slice(2)
assert.ok(product&&out)
const root=await realpath(product),settingsWire=JSON.parse(await readFile(join(root,'src/SessionCopy.settings-wire.json'),'utf8'))[0]
const project='/synthetic/native-reader-fixture/workspace/References',path='/synthetic/native-reader-fixture/sessions/reference.jsonl'
const row={id:'reference-session',title:'Reference fixture',cwd:project,projectKey:project,filePath:path,pinnedTitle:null,parentSessionPath:null,createdAt:'2026-12-01T10:00:00Z',updatedAt:Date.UTC(2026,11,24,12),model:'synthetic-model',thinkingLevel:null,configuredThinkingLevel:null,source:'omp',hasMessages:true,primaryProviderPinned:false}
const entries=[{id:'pin-a',role:'user',text:'Synthetic first reference Alpha'},{id:'pin-b',role:'assistant',text:'Synthetic second reference Beta'},{id:'pin-c',role:'user',text:'Synthetic legacy bookmark Gamma'},{id:'pin-d',role:'assistant',text:'Synthetic unrelated reference Delta'}]
const timestamp='2026-12-02T10:00:00Z'
const journal=[{type:'session',version:3,id:row.id,cwd:row.cwd,timestamp:row.createdAt,title:row.title,titleSource:'user'},...entries.map(e=>({type:'message',id:e.id,timestamp,message:{role:e.role,content:[{type:'text',text:e.text}],...(e.role==='assistant'?{model:'synthetic-model',provider:'synthetic-provider',stopReason:'stop'}:{})}}))].map(x=>JSON.stringify(x)).join('\n')+'\n'
const transcript={session:{...row,fileSizeBytes:Buffer.byteLength(journal)},entries:entries.map(e=>({...e,timestamp,category:'dialogue',kind:'message',dialogueText:e.text,model:e.role==='assistant'?'synthetic-model':null,bookmarkable:true})),updatedAt:row.updatedAt,truncated:false,malformedRecords:0,incompleteLastRecord:false,sourceIdentityVerified:true}
const bootstrap={settings:{...settingsWire,language:'en',desktopTheme:'dark',railMode:'expanded',lastWorkspace:project,recentWorkspaces:[project],favoriteWorkspaces:[],hiddenWorkspaces:[],completedAnswersExpandFill:false},runtime:{platform:'linux',arch:'x86_64',language:'en',ompAvailable:true,ompExecutable:'synthetic metadata only',ompVersion:'19.8.14',sessionRoot:'/synthetic/native-reader-fixture/sessions'},workspaces:[{key:project,path:project,name:'References',sessionCount:1,lastActive:row.updatedAt,pinned:true,favorite:false,directoryMissing:false,favoriteUnavailable:false}],sessions:[row],sessionWarnings:[]}
const config={roles:[],agents:[],agentSettingsSupported:false,models:[],accounts:[],advisorEnabled:false,autoResume:false,defaultThinkingLevel:null,modelFallbackEnabled:true,fallbackChains:{},proxyProviders:[],disabledProviders:[],providerEnvKeys:[],usageObservedAt:null,credentials:[],warnings:[],operationalSettings:[]}
const legacy=JSON.stringify([{path,cwd:project,sessionId:row.id,createdAt:row.createdAt,entryId:'pin-c'}],null,2)+'\n'
const fixture={row,entries,project,transcript,bootstrap,config,legacy}
function init(f){
 const O='.workspace-continuation button[aria-label="Read history: Reference fixture"]'
 const key='omp-desktop:transcript-bookmarks-v1',pinKey='omp-desktop:transcript-reference-marks-v1'
 let readCalls=0,bootCalls=0,configCalls=0,bad=0,clicks=0,trust=false,seeded=false
 let cb=0,eventId=100;const callbacks=new Map(),registry=Object.create(null)
 Object.defineProperty(window,'__internal_unstable_listeners_object_id__',{value:registry})
 Object.defineProperty(window,'__internal_unstable_listeners_function_id__',{value:function (eventData, ids) {
   const listeners=(window['__internal_unstable_listeners_object_id__']&&window['__internal_unstable_listeners_object_id__'][eventData.event])||[]
   for(const id of ids){const listener=listeners[id];if(listener){eventData.id=id;window.__TAURI_INTERNALS__.runCallback(listener.handlerId,eventData)}}
 }})
 window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:(event,id)=>{const l=registry[event]?.[id];if(l)callbacks.delete(l.handlerId)}}
 const exact=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
 const clone=x=>JSON.parse(JSON.stringify(x))
 const refused=()=>{bad++;throw Error('diagnostic refused mock command')}
 window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
  transformCallback:f=>{callbacks.set(++cb,f);return cb},runCallback:(id,v)=>{callbacks.get(id)?.(v)},unregisterCallback:id=>callbacks.delete(id),
  convertFileSrc:s=>'http://127.0.0.1/diagnostic-inert/'+encodeURIComponent(s),
  async invoke(cmd,args={}){
   if(cmd==='plugin:event|listen'){if(!registry[args.event])Object.defineProperty(registry,args.event,{value:Object.create(null)});const id=++eventId;Object.defineProperty(registry[args.event],String(id),{value:{target:args.target,handlerId:args.handler},configurable:true});return id}
   if(cmd==='plugin:event|unlisten')return null
   if(cmd==='bootstrap'){if(++bootCalls!==1||!exact(args,{}))return refused();return clone(f.bootstrap)}
   if(cmd==='load_omp_config'){if(++configCalls!==1)return refused();return clone(f.config)}
   if(cmd==='read_session_transcript'){if(++readCalls!==1||!exact(args,{path:f.row.filePath})||clicks!==1||!trust||!seeded)return refused();return clone(f.transcript)}
   if(cmd==='sample_resource_health')return {sampledAt:1,severity:'ok',memory:{availableBytes:1000000000,totalBytes:2000000000,usedSwapBytes:0,totalSwapBytes:0,availableSeverity:'ok',swapSeverity:'ok',severity:'ok'},volumes:[],unavailableVolumes:[],processes:[]}
   if(cmd==='plugin:app|version')return '0.11.10'
   if(cmd==='desktop_update_status'||cmd==='desktop_update_check')return {policyState:'notReady',includePrereleases:null,revision:'0',checking:false,installState:'idle',update:null,installed:null}
   if(cmd==='check_omp_update')return {hasUpdate:false}
   if(cmd==='save_workspace_selection')throw Error('save_workspace_selection not allowed')
   if(['plugin:window|set_progress_bar','plugin:window|is_focused','read_project_launch_declaration','read_project_git_checkout'].includes(cmd))return null
   return refused()
  }}
 document.addEventListener('click',e=>{if(e.target instanceof Element&&e.target.closest(O)){clicks++;trust=e.isTrusted===true}},true)
 const bounded=x=>typeof x==='string'&&x.length<=128&&/^[\x20-\x7e\n\t]*$/.test(x)?x:null
 const glyph=e=>{
  if(!e)return false
  const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);let count=0
  for(let n=walker.nextNode();n;n=walker.nextNode()){
   if(!n.nodeValue.trim())continue;if(++count>16)return false
   for(let p=n.parentElement;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||!(Number(s.opacity)>0)||s.color==='transparent'||/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(s.color))return false}
   const r=document.createRange();r.selectNodeContents(n);const boxes=[...r.getClientRects()].filter(b=>b.width>0&&b.height>0)
   if(!boxes.length||!boxes.some(b=>{const x=(b.left+b.right)/2,y=(b.top+b.bottom)/2,hit=document.elementFromPoint(x,y);return x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&hit&&n.parentElement.contains(hit)}))return false
  }
  return count>0
 }
 const rowView=e=>{
  const index=Number(e.getAttribute('data-virtual-index')),b=e.querySelector('.markdown-content'),p=b?.querySelector(':scope > p'),expected=f.entries[index],stars=e.querySelectorAll('.transcript-reference-pin')
  return {index,expectedSourceId:expected?.id??null,hasVirtualIndex:e.hasAttribute('data-virtual-index'),role:e.getAttribute('data-role'),category:e.getAttribute('data-category'),innerText:bounded(b?.innerText),textContent:bounded(b?.textContent),paragraphInnerText:bounded(p?.innerText),singleParagraph:!!p&&b.childElementCount===1&&b.firstElementChild===p&&p.childElementCount===0,exactInnerText:!!expected&&b?.innerText===expected.text,exactTextContent:!!expected&&b?.textContent===expected.text,ownedStarCount:stars.length,ownedUnpressedStar:stars.length===1&&stars[0].getAttribute('aria-label')==='Pin message (separate from reading bookmark)'&&stars[0].getAttribute('aria-pressed')==='false',glyph:glyph(b)}
 }
 const snapshot=()=>{
  const modal=document.querySelector('.transcript-panel'),title=modal?.querySelector('#transcript-title'),path=modal?.querySelector('.transcript-header small'),scroll=modal?.querySelector('.transcript-scroll')
  const rowNodes=modal?.querySelectorAll('article.transcript-entry')??[]
  if(rowNodes.length>8)throw Error('diagnostic row bound')
  const rows=[...rowNodes].map(rowView)
  const focus=document.hasFocus(),homeReady=!!document.querySelector('.runtime-pill.is-ready'),terminalPanes=document.querySelectorAll('.terminal-pane').length
  const activeProject=document.querySelector('button.project-item.is-active')?.title.split('\n')??[],projectPaths=[...document.querySelectorAll('.project-list > .project-item-row > button.project-item')].map(e=>e.title.split('\n')[1])
  const starCount=modal?.querySelectorAll('.transcript-reference-pin').length??0
  const members={documentFocused:focus,homeReady,zeroTerminals:terminalPanes===0,activeProjectExact:activeProject.includes(f.project),projectPathsExact:exact(projectPaths,[f.project]),modalOpen:!!modal,modalValid:modal?.getAttribute('role')==='dialog'&&modal.getAttribute('aria-modal')==='true',titleExact:title?.innerText===f.row.title,pathExact:path?.innerText===f.row.filePath,rowsNonempty:rows.length>0,rowsExactInnerText:rows.every(r=>r.exactInnerText),row0:rows.some(r=>r.index===0),row1:rows.some(r=>r.index===1),starCountExact:starCount===4}
  return {members,composite:Object.values(members).every(Boolean),rows,starCount,titleTextContentExact:title?.textContent===f.row.title,pathTextContentExact:path?.textContent===f.row.filePath,pathTitleExact:path?.title===f.row.filePath,viewport:{width:innerWidth,height:innerHeight},scroll:scroll?{height:Math.round(scroll.clientHeight),top:Math.round(scroll.scrollTop),total:Math.round(scroll.scrollHeight)}:null,trace:{readCalls,bootCalls,configCalls,bad,clicks,trust,seeded,legacyUnchanged:localStorage.getItem(key)===f.legacy,pinsAbsent:localStorage.getItem(pinKey)===null}}
 }
 const controls=()=>{
  const container=document.createElement('div')
  container.style.cssText='position:fixed;left:8px;top:8px;width:420px;padding:8px;z-index:2147483647;background:#1d211c;color:#e5eee5;display:block'
  document.body.append(container)
  const expected='Diagnostic paragraph',values=[expected,'Different paragraph','Diagnostic\nparagraph',expected],nodes=[]
  try{
   for(let i=0;i<values.length;i++){const div=document.createElement('div'),p=document.createElement('p');div.className='markdown-content';p.textContent=values[i];if(i===3)p.style.opacity='0';div.append(p);container.append(div);nodes.push(div)}
   const after=document.createElement('div');after.textContent='Following visible node';container.append(after)
   return nodes.map((e,i)=>({case:['plain-p','wrong-text','internal-lf','hidden-text'][i],innerText:bounded(e.innerText),textContent:bounded(e.textContent),exactTextContent:e.textContent===expected,glyph:glyph(e)}))
  }finally{container.remove()}
 }
 Object.defineProperty(window,'__readerDiag',{value:Object.freeze({
  ready(){const e=document.querySelector(O);return !!e&&bootCalls===1&&configCalls===1&&bad===0&&document.hasFocus()&&!!document.querySelector('.runtime-pill.is-ready')},
  seed(){if(seeded||readCalls||document.querySelector('.transcript-panel')||localStorage.getItem(key)!==null||localStorage.getItem(pinKey)!==null)return false;localStorage.setItem(key,f.legacy);seeded=true;return localStorage.getItem(key)===f.legacy},
  point(){const e=document.querySelector(O);if(!e||!e.isConnected||e.disabled)return null;const r=e.getBoundingClientRect(),x=Math.round((r.left+r.right)/2),y=Math.round((r.top+r.bottom)/2);return e.contains(document.elementFromPoint(x,y))?{x,y}:null},
  snapshot,controls
 })})
}
await writeFile(out,'('+init+')('+JSON.stringify(fixture)+');\n',{flag:'wx',mode:0o600})
