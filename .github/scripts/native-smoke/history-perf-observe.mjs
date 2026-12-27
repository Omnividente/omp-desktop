// Test-only observation. No new IPC endpoint, no fake response on accepted
// routes. Native ACL independently denies all other application commands.
export function observe(fixtureTitles, expectedRead, workspacePath, version) {
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,tag='history-perf-proof'
 if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||window.__histProof||fixtureTitles.length!==536||version!=='0.11.13')return false
 const uri=api.convertFileSrc(tag,'ipc');if(!uri.endsWith('/'+tag))return false
 const prefix=uri.slice(0,-tag.length),versionUri=api.convertFileSrc('plugin:app|version','ipc')
 const safe=new Set(['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|is_focused'])
 const canonical=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))
 const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b))
 let bad=0,unexpected=0,reads=0,done=0,verified=false,armed=false,pending=0,canaryPending=false,canaryCalls=0,canaryDone=0,fold=0,lower=0,keys=[],keyQuery=null,keyFault=0
 const background={},progressDenied={attempted:0,rejected:0,pending:0}
 const backgroundTotal=()=>Object.values(background).reduce((a,b)=>a+b,0)+progressDenied.attempted
 // Pinned Tauri 2.13.1 emits its real ACL denial through the ordinary IPC
 // response; debug and release message forms are exact, no fake response.
 const progressErrors=new Set(['window.set_progress_bar not allowed. Permissions associated with this command: core:window:allow-set-progress-bar','Command plugin:window|set_progress_bar not allowed by ACL'])

 const titles=new Set(fixtureTitles),normal=String.prototype.normalize,localeLower=String.prototype.toLocaleLowerCase
 const wrappedNormal=function(...args){if(titles.has(String(this)))fold++;return Reflect.apply(normal,this,args)}
 const wrappedLower=function(...args){if(titles.has(String(this)))lower++;return Reflect.apply(localeLower,this,args)}
 String.prototype.normalize=wrappedNormal;String.prototype.toLocaleLowerCase=wrappedLower
 const deny=()=>{bad++;unexpected++;return Promise.resolve(new Response('"witness refused"',{status:200,headers:{'Content-Type':'application/json','Tauri-Response':'error'}}))}
 const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
 const expectedArgs={path:expectedRead.filePath,expectedIdentity:{id:expectedRead.id,cwd:expectedRead.cwd,createdAt:expectedRead.createdAt}}
 const interceptor=function(...a){
  const u=typeof a[0]==='string'?a[0]:a[0]?.url
  if(typeof u!=='string'||!u.startsWith(prefix)||a[1]?.method!=='POST')return deny()
  let cmd;try{cmd=decodeURIComponent(u.slice(prefix.length))}catch{return deny()}
  if(u===versionUri&&cmd==='plugin:app|version'){
   let v;try{v=JSON.parse(a[1].body)}catch{return deny()}
   if(!canaryPending||canaryCalls!==canaryDone||!same(v,{}))return deny();canaryCalls++
  }else if(cmd==='plugin:window|set_progress_bar'){
   // No terminal in this fixture: useWindowActivity may request status none.
   // Production core:default denies this command. Forward the exact real
   // attempt unchanged to that narrower ACL, never grant it or fake success.
   let args;try{args=JSON.parse(a[1].body)}catch{return deny()}
   if(!same(args,{label:'main',value:{status:'none'}})||backgroundTotal()>=512)return deny()
   progressDenied.attempted++;progressDenied.pending++
   let result
   try{result=Promise.resolve(Reflect.apply(original,this,a))}
   catch(error){progressDenied.pending--;bad++;throw error}
   return result.then(async r=>{
    try{
     if(r?.status!==200||r.headers?.get('Tauri-Response')!=='error'||(r.headers.get('content-type')||'').split(';')[0]!=='application/json'){bad++;return r}
     // Inspect a clone only, return the actual response untouched so the
     // existing Tauri client consumes precisely the real rejection.
     const raw=await r.clone().text()
     if(raw.length>1024||!progressErrors.has(JSON.parse(raw)))bad++
     else progressDenied.rejected++
     return r
    }catch{bad++;return r}finally{progressDenied.pending--}
   },error=>{progressDenied.pending--;bad++;throw error})
  }else if(safe.has(cmd)){
   let args;try{args=JSON.parse(a[1].body)}catch{return deny()}
   if(cmd==='sample_resource_health'&&!same(args,{workspacePath}))return deny()
   if(cmd==='read_project_git_checkout'&&!same(args,{workspacePath}))return deny()
   if(cmd==='read_project_launch_declaration'&&(args?.path!==workspacePath||typeof args.workspaceKey!=='string'||Object.keys(args).sort().join('|')!=='path|workspaceKey'))return deny()
   if(['desktop_update_status','check_omp_update'].includes(cmd)&&!same(args,{}))return deny()
   background[cmd]=(background[cmd]||0)+1
   if(backgroundTotal()>512)return deny()
  }else{
   if(!armed||pending||reads!==0||cmd!=='read_session_transcript')return deny()
   let args;try{args=JSON.parse(a[1].body)}catch{return deny()}
   if(!same(args,expectedArgs))return deny()
   reads++;pending++;armed=false
   let result;try{result=Promise.resolve(Reflect.apply(original,this,a))}catch{pending--;return deny()}
   return result.then(r=>{
    if(r?.headers?.get('Tauri-Response')!=='ok'||(r.headers.get('content-type')||'').split(';')[0]!=='application/json'){pending--;return deny()}
    const orig=r.json.bind(r);let used=false
    r.json=async()=>{
     if(used){bad++;return null}used=true
     try{
      const data=await orig(),s=data?.session
      const good=s?.id===expectedRead.id&&s?.cwd===expectedRead.cwd&&s?.filePath===expectedRead.filePath&&s?.createdAt===expectedRead.createdAt&&s?.title===expectedRead.title&&s?.model===expectedRead.model&&data.sourceIdentityVerified===true&&data.truncated===false&&data.malformedRecords===0&&data.incompleteLastRecord===false&&Array.isArray(data.entries)&&data.entries.filter(e=>e.category==='dialogue').length===1&&data.entries.some(e=>e.category==='dialogue'&&e.role==='user'&&e.dialogueText===expectedRead.text)
      if(!good)bad++;else verified=true;return data
     }catch{bad++;return null}finally{pending--;done++}
    };return r
   },()=>{pending--;return deny()})
  }
  try{return Promise.resolve(Reflect.apply(original,this,a)).catch(()=>deny())}catch{return deny()}
 }
 const q=()=>document.querySelector('.other-project-history input')
 const listen=(e,type)=>{
  if(keyQuery===null)return
  if(e.target!==q()||document.activeElement!==q()||!document.hasFocus()||!e.isTrusted||keys.length>=128){keyFault++;return}
  if(type==='input')keys.push({event:type,value:e.target.value,trusted:true})
  else keys.push({event:type,key:e.key,trusted:true,repeat:!!e.repeat})
 }
 for(const type of ['keydown','keyup','input'])document.addEventListener(type,e=>listen(e,type),true)
 window.fetch=interceptor;window.console.warn=guard
 const installed=()=>window.fetch===interceptor&&window.console.warn===guard&&String.prototype.normalize===wrappedNormal&&String.prototype.toLocaleLowerCase===wrappedLower
 window.__histProof=Object.freeze({
  canary(){if(!installed()||bad||pending||armed||canaryPending||canaryCalls!==canaryDone||canaryDone>=2)return false;canaryPending=true;void(async()=>{try{const v=await api.invoke('plugin:app|version',{});if(v!==version||canaryCalls!==canaryDone+1)bad++;else canaryDone++}catch{bad++}finally{canaryPending=false}})();return true},
  armRead(){if(!installed()||bad||armed||pending||reads||done||canaryDone!==1)return false;armed=true;return true},
  armKeys(query){if(keyQuery!==null||bad||!installed()||query!=='repeated review'||q()?.value!==''||document.activeElement!==q())return false;keyQuery=query;keys=[];keyFault=0;return true},
  endKeys(){if(keyQuery===null)return null;keyQuery=null;return {keys:[...keys],fault:keyFault}},
  read(){return {installed:installed(),bad,unexpected,reads,done,verified,armed,pending,canaryCalls,canaryDone,canaryPending,background:{...background},progressDenied:{...progressDenied},fold,lower,keyFault}}
 })
 return installed()
}
export const backgroundNames=['sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','plugin:event|listen','plugin:event|unlisten','plugin:window|is_focused']
export function cleanTransport(v,reads,canaries=1){
 const p=v?.progressDenied
 if(!p||Object.keys(p).sort().join('|')!=='attempted|pending|rejected'||!Number.isSafeInteger(p.attempted)||p.attempted<0||p.attempted>512||p.pending!==0||p.rejected!==p.attempted)return false
 return v?.installed===true&&v.bad===0&&v.unexpected===0&&v.pending===0&&v.armed===false&&v.reads===reads&&v.done===reads&&v.verified===(reads===1)&&v.canaryCalls===canaries&&v.canaryDone===canaries&&v.canaryPending===false&&v.keyFault===0&&Number.isSafeInteger(v.fold)&&v.fold>=0&&Number.isSafeInteger(v.lower)&&v.lower>=0&&Object.entries(v.background).every(([k,n])=>backgroundNames.includes(k)&&Number.isSafeInteger(n)&&n>=1&&n<=512)&&Object.values(v.background).reduce((a,b)=>a+b,0)+p.attempted<=512
}
export function trustedTyping(v,query){
 if(v?.fault!==0||!Array.isArray(v.keys)||v.keys.length!==query.length*3)return false
 return [...query].every((k,i)=>{
  const [down,input,up]=v.keys.slice(i*3,i*3+3)
  return down?.event==='keydown'&&down.key===k&&down.trusted===true&&down.repeat===false&&input?.event==='input'&&input.value===query.slice(0,i+1)&&input.trusted===true&&up?.event==='keyup'&&up.key===k&&up.trusted===true&&up.repeat===false
 })
}
