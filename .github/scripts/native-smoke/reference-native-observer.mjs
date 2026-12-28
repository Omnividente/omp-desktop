// Installed only after the actual owned WebView startup, not in product files.
// Observe real Tauri custom-protocol IPC and watched storage writes; preserve
// every original fetch/response/write, never synthesize an IPC request/result.
export function installReferenceObserver(){
 const api=window.__TAURI_INTERNALS__,original=window.fetch,warnOriginal=console.warn
 const setOriginal=Storage.prototype.setItem,removeOriginal=Storage.prototype.removeItem,clearOriginal=Storage.prototype.clear
 if(!api?.convertFileSrc||!api?.invoke||typeof original!=="function"||window.__referenceNativeProof)return false
 const tag="reference-native-smoke-observation",uri=api.convertFileSrc(tag,"ipc")
 if(!uri.endsWith("/"+tag))return false
 const prefix=uri.slice(0,-tag.length),watched=new Set(["omp-desktop:transcript-reference-marks-v1","omp-desktop:transcript-bookmarks-v1","omp-desktop:session-next-steps-v1"])
 const reads=new Set(["read_session_transcript","read_scoped_session_transcript","read_transcript_page"]),calls=[],writes=[],gestures=[]
 let bad=0,pending=0,overflow=false,fallback=0,external=0,seq=0
 const bounded=()=>{if(calls.length>=512||writes.length>=64||gestures.length>=256){overflow=true;return false}return true}
 const identity=s=>s&&({filePath:s.filePath,cwd:s.cwd,id:s.id,createdAt:s.createdAt,projectKey:s.projectKey,title:s.title,source:s.source,hasMessages:s.hasMessages})
 const readShape=r=>{
  if(!Array.isArray(r?.entries)||r.entries.length>24||!r.entries.every(e=>typeof e.id==="string"&&e.id.length<=128&&typeof e.dialogueText==="string"&&e.dialogueText.length<=2048))throw Error("bounded-read-shape")
  return {session:identity(r.session),verified:r.sourceIdentityVerified===true,truncated:r.truncated,malformed:r.malformedRecords,incomplete:r.incompleteLastRecord,entries:r.entries.map(e=>({id:e.id,bookmarkable:e.bookmarkable,dialogue:e.dialogueText}))}
 }
 function guardWarn(...a){if(a[0]==="IPC custom protocol failed, Tauri will now use the postMessage interface instead")fallback++;return Reflect.apply(warnOriginal,this,a)}
 function guardFetch(...a){
  const u=typeof a[0]==="string"?a[0]:a[0]?.url
  let row
  if(typeof u==="string"&&u.startsWith(prefix)){
   if(a[1]?.method!=="POST"||!bounded())bad++
   else try{
    const cmd=decodeURIComponent(u.slice(prefix.length));if(!/^[a-z][a-z0-9_:|-]{0,80}$/.test(cmd))throw Error("ipc-name")
    row={seq:++seq,cmd,finished:false,ok:null}
    if(reads.has(cmd)||cmd==="add_workspace")row.args=JSON.parse(a[1].body??"{}")
    calls.push(row);pending++
   }catch{bad++}
  }else if(typeof u==="string"){
   try{const base=new URL(window.location.href),url=new URL(u,base);if(url.protocol!==base.protocol||url.hostname!==base.hostname||url.port!==base.port)external++}catch{bad++}
  }else bad++
  let response;try{response=Promise.resolve(Reflect.apply(original,this,a))}
  catch(err){if(row){row.finished=true;pending--}bad++;throw err}
  if(!row)return response
  return response.then(r=>{
   try{
    row.ok=r?.status===200&&r.headers.get("Tauri-Response")==="ok"
    const rejected=r?.status===200&&r.headers.get("Tauri-Response")==="error"
    if(!row.ok&&!rejected)bad++
    if(reads.has(row.cmd)&&row.ok){
     // Clone asynchronously; return the real response immediately, no mocked
     // transport, ACL change or product result substitutions.
     void r.clone().text().then(text=>{
      try{if(text.length>1000000)throw Error("bounded-read-result");row.result=readShape(JSON.parse(text))}
      catch{bad++}finally{row.finished=true;pending--}
     },()=>{bad++;row.finished=true;pending--})
     return r
    }
   }catch{bad++}
   row.finished=true;pending--;return r
  },err=>{row.finished=true;row.ok=false;pending--;throw err})
 }
 function guardSet(key,value){const result=Reflect.apply(setOriginal,this,[key,value]);if(this===window.localStorage&&watched.has(key)&&bounded())writes.push({seq:++seq,kind:"set",key,value});return result}
 function guardRemove(key){const result=Reflect.apply(removeOriginal,this,[key]);if(this===window.localStorage&&watched.has(key)&&bounded())writes.push({seq:++seq,kind:"remove",key});return result}
 function guardClear(){const result=Reflect.apply(clearOriginal,this,[]);if(this===window.localStorage&&bounded())writes.push({seq:++seq,kind:"clear"});return result}
 const selectors={ordinary:".workspace-continuation button[aria-label]",pin:".transcript-reference-pin",disclosure:".reference-session-shelf > button",shelfRead:".reference-session-list li button",jump:".transcript-reference-bar button.button.secondary",close:'.transcript-header button[title="Close"]',project:".project-item",refresh:'.topbar button[title="Refresh list"]'}
 document.addEventListener("click",ev=>{for(const [kind,s] of Object.entries(selectors))if(ev.target instanceof Element&&ev.target.closest(s)&&bounded())gestures.push({kind,trusted:ev.isTrusted})},true)
 document.addEventListener("change",ev=>{if(ev.target instanceof Element&&ev.target.matches(".transcript-reference-bar select")&&bounded())gestures.push({kind:"choose",trusted:ev.isTrusted})},true)
 window.fetch=guardFetch;console.warn=guardWarn;Storage.prototype.setItem=guardSet;Storage.prototype.removeItem=guardRemove;Storage.prototype.clear=guardClear
 const installed=()=>window.fetch===guardFetch&&console.warn===guardWarn&&Storage.prototype.setItem===guardSet&&Storage.prototype.removeItem===guardRemove&&Storage.prototype.clear===guardClear
 Object.defineProperty(window,"__referenceNativeProof",{value:Object.freeze({read:()=>({installed:installed(),bad,pending,overflow,fallback,external,calls,writes,gestures})}),writable:false,configurable:false})
 return installed()
}
