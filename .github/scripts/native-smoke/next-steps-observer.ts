// @ts-nocheck -- isolated witness only, not product code. Installed before dynamic App import.
// Real IPC is forwarded exactly once, including real errors and native ACL denials.
// Inspect clones only. No injected history, storage write, model or terminal event.
export function installNextStepsObserver() {
  const api=window.__TAURI_INTERNALS__,fetchOriginal=window.fetch,warnOriginal=console.warn
  if(!api?.convertFileSrc||!api?.invoke||typeof fetchOriginal!=="function"||window.__nextStepsNativeProof)return false
  const tag="next-steps-native-proof",uri=api.convertFileSrc(tag,"ipc")
  if(!uri.endsWith("/"+tag))return false
  const prefix=uri.slice(0,-tag.length)
  const reads=new Set(["read_session_transcript","read_scoped_session_transcript"])
  const nativeAllowed=new Set(["bootstrap","read_project_launch_declaration","read_project_git_checkout","sample_resource_health","desktop_update_status",...reads,"plugin:app|version","plugin:event|listen","plugin:event|unlisten","plugin:window|is_focused"])
  const expectedDenied=new Set(["save_workspace_selection","desktop_update_check","check_omp_update","plugin:window|set_progress_bar"])
  const storageKey="omp-desktop:session-next-steps-v1",setOriginal=Storage.prototype.setItem,removeOriginal=Storage.prototype.removeItem,clearOriginal=Storage.prototype.clear
  let bad=0,pending=0,sequence=0,completion=0,otherWrites=0,untrusted=0,overflow=false,noopRemovals=0,assetFetches=0
  const calls=[],writes=[],gestures=[]
  const bounded=()=>{if(calls.length>=512||writes.length>=64||gestures.length>=2048){overflow=true;bad++;return false}return true}
  const identity=s=>s&&({filePath:s.filePath,id:s.id,cwd:s.cwd,createdAt:s.createdAt,projectKey:s.projectKey,title:s.title,source:s.source,hasMessages:s.hasMessages})
  // Synthetic messages only. The driver compares this bounded native projection
  // against the fixture, then publishes only IDs and its SHA-256, never raw dialogue.
  const readShape=data=>{
    if(!Array.isArray(data?.entries)||data.entries.length>32||!data.entries.every(e=>typeof e.id==="string"&&e.id.length<=80&&typeof e.dialogueText==="string"&&e.dialogueText.length<=1024))throw Error("witness unbounded read projection")
    return {session:identity(data.session),verified:data.sourceIdentityVerified===true,truncated:data.truncated,malformed:data.malformedRecords,incomplete:data.incompleteLastRecord,entryIds:data.entries.map(e=>e.id),dialogue:data.entries.map(e=>e.dialogueText)}
  }
  const errorShape=data=>typeof data?.code==="string"&&data.code.length<=80&&typeof data?.details==="string"&&data.details.length<=256?{code:data.code,details:data.details}:null
  const bootShape=data=>({ompAvailable:data?.runtime?.ompAvailable,ompVersion:data?.runtime?.ompVersion,sessionRoot:data?.runtime?.sessionRoot,sessions:data?.sessions?.map(identity),workspaces:data?.workspaces?.map(w=>({path:w.path,key:w.key,directoryMissing:w.directoryMissing??false,favoriteUnavailable:w.favoriteUnavailable??false}))})
  const guardWarn=function(...a){if(a[0]==="IPC custom protocol failed, Tauri will now use the postMessage interface instead")bad++;return Reflect.apply(warnOriginal,this,a)}
  const guardFetch=function(...a){
    const u=typeof a[0]==="string"?a[0]:a[0]?.url
    // Vite's dynamic import may invoke the modulepreload polyfill. Allow only
    // a bounded GET of a same-app generated static asset, never a remote URL.
    if(typeof u==="string"&&!u.startsWith(prefix)&&window.location?.href){
      try{const base=new URL(window.location.href),asset=new URL(u,base)
        if(asset.protocol===base.protocol&&asset.hostname===base.hostname&&asset.port===base.port&&!asset.username&&!asset.password&&!asset.search&&!asset.hash&&/^\/assets\/[A-Za-z0-9._-]+\.(js|css)$/.test(asset.pathname)&&(!a[1]?.method||a[1].method==="GET")&&assetFetches<64){assetFetches++;return Reflect.apply(fetchOriginal,this,a)}
      }catch{}
    }
    if(typeof u!=="string"||!u.startsWith(prefix)||a[1]?.method!=="POST"||!bounded()){bad++;return Promise.reject(Error("witness unexpected fetch"))}
    let cmd,args;try{cmd=decodeURIComponent(u.slice(prefix.length));args=JSON.parse(a[1].body??"{}") }catch{bad++;return Promise.reject(Error("witness malformed IPC"))}
    if(!/^[a-z][a-z0-9_:|-]{0,80}$/.test(cmd)){bad++;return Promise.reject(Error("witness invalid command"))}
    const category=nativeAllowed.has(cmd)?"allowed":expectedDenied.has(cmd)?"denied":"unexpected"
    if(category==="unexpected")bad++
    const row={seq:++sequence,cmd,category,finished:false,ok:null}
    if(reads.has(cmd))row.args=args
    // Bind benign denials to this fixture, not arbitrary progress/selection writes.
    if(cmd==="plugin:window|set_progress_bar"&&(args.label!=="main"||args.value?.status!=="none"))bad++
    calls.push(row);pending++
    let response;try{response=Promise.resolve(Reflect.apply(fetchOriginal,this,a))}catch(e){row.finished=true;row.done=++completion;pending--;bad++;throw e}
    return response.then(async r=>{
      try{
        row.ok=r?.status===200&&r.headers.get("Tauri-Response")==="ok"
        const rejected=r?.status===200&&r.headers.get("Tauri-Response")==="error"
        if(!row.ok&&!rejected)bad++
        if(category==="denied"&&!rejected)bad++
        if(category==="allowed"&&!row.ok&&!reads.has(cmd))bad++
        if(rejected&&reads.has(cmd)){
          const bytes=await r.clone().text()
          if(bytes.length>4096){bad++;return r}
          row.error=errorShape(JSON.parse(bytes))
        }
        if(row.ok&&(reads.has(cmd)||cmd==="bootstrap"||cmd==="plugin:app|version")){
          const bytes=await r.clone().text()
          if(bytes.length>1000000){bad++;return r}
          const parsed=JSON.parse(bytes)
          row.result=reads.has(cmd)?readShape(parsed):cmd==="bootstrap"?bootShape(parsed):parsed
        }
        return r
      }catch{bad++;return r}finally{row.finished=true;row.done=++completion;pending--}
    },err=>{row.finished=true;row.done=++completion;pending--;bad++;throw err})
  }
  const guardSet=function(key,value){
    const result=Reflect.apply(setOriginal,this,[key,value])
    if(this===window.localStorage&&key===storageKey){if(bounded())writes.push({seq:++sequence,raw:value})}
    else if(this===window.localStorage)otherWrites++
    return result
  }
  const guardRemove=function(key){
    if(this===window.localStorage){
      if(["omp-desktop:omp-update-snoozed-until","omp-desktop:client-update-snoozed-until"].includes(key)&&this.getItem(key)===null)noopRemovals++
      else {bad++;otherWrites++}
    }
    return Reflect.apply(removeOriginal,this,[key])
  }
  const guardClear=function(){if(this===window.localStorage){bad++;otherWrites++}return Reflect.apply(clearOriginal,this,[])}
  for(const type of ["keydown","keyup","input","click"])document.addEventListener(type,event=>{
    const e=event.target
    if(!(e instanceof Element)||!e.closest(".next-step-form,.next-step-trigger,.next-step-row,.session-next-steps summary"))return
    if(!event.isTrusted){untrusted++;return}
    if((type==="keydown"||type==="keyup")&&!["Tab","Enter","Escape","Home","End","a"].includes(event.key))return
    if(bounded())gestures.push({type,key:type==="keydown"||type==="keyup"?event.key:null,role:e.matches("textarea")?"editor":e.tagName.toLowerCase(),trusted:true})
  },true)
  window.fetch=guardFetch;console.warn=guardWarn;Storage.prototype.setItem=guardSet;Storage.prototype.removeItem=guardRemove;Storage.prototype.clear=guardClear
  const installed=()=>window.fetch===guardFetch&&console.warn===guardWarn&&Storage.prototype.setItem===guardSet&&Storage.prototype.removeItem===guardRemove&&Storage.prototype.clear===guardClear
  Object.defineProperty(window,"__nextStepsNativeProof",{value:Object.freeze({read:()=>({installed:installed(),bad,pending,otherWrites,untrusted,overflow,noopRemovals,assetFetches,calls,writes,gestures,raw:localStorage.getItem(storageKey)})}),writable:false,configurable:false})
  return installed()
}
