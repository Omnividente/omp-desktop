// Passive, bounded Linux GUI diagnostic. No extra IPC, setters or DOM dispatch.
const modelValues = new Set(["fixture-local/gpt-5.3-codex", "fixture-local/fixture-second"])
const levels = new Set(["off","minimal","low","medium","high","xhigh","max","persistent","auto"])
const statuses = new Set(["loading","ready","unavailable","setting","settingModel","refreshing"])
const stateKeys = "boundSessionPath canSet canSetModel clearPending configuredLevel effectiveLevel generation modelId provider runtimeGeneration scope sessionId sessionPath supportedLevels terminalId"
const bindingKeys = "expectedGeneration expectedScope fresh observedModel processId sessionId sessionPath terminalId"
const viewKeys = "binding modelKey preview rejected state status"
const keys = (value, names) => !!value && typeof value === "object" && Object.keys(value).sort().join(" ") === names
const number = n => Number.isSafeInteger(n) && n >= 0 ? n : null
const bool = v => typeof v === "boolean" ? v : null
const model = v => modelValues.has(v) ? v : v === "" || v === null ? "empty" : "other"
const level = v => levels.has(v) ? v : v === "" || v === null ? "empty" : "other"
const selectModel = ".terminal-meta .session-model-select"
const selectEffort = ".terminal-meta .session-thinking-select"

function rootOf(fiber) {
  let node=fiber
  for(let i=0;node&&i<64;i++,node=node.return) if(!node.return)return node
  return null
}
// React 19.3.1 production Fiber is optional evidence only. Resolve the
// current root (not a stale alternate), walk bounded ancestors/hooks, and
// require one exact typed View. Never serialize or change a Fiber or hook.
export function readHookView(element) {
  try {
    if(!element)return null
    const names=Object.keys(element).filter(k=>k.startsWith("__reactFiber$"))
    if(names.length!==1)return null
    let node=element[names[0]], root=rootOf(node)
    if(!root || root.stateNode?.current!==root){node=node?.alternate;root=rootOf(node)}
    if(!root || root.stateNode?.current!==root || node?.stateNode!==element)return null
    const found=new Set()
    for(let d=0;node&&d<64;d++,node=node.return){
      let hook=node.memoizedState
      for(let h=0;hook && typeof hook==="object" && h<128;h++,hook=hook.next){
        const v=hook.memoizedState
        if(!keys(v,viewKeys)||!keys(v.binding,bindingKeys)||!statuses.has(v.status)||![null,"model","effort"].includes(v.rejected)||number(v.modelKey)===null)continue
        if(v.state!==null&&!keys(v.state,stateKeys))continue
        found.add(v)
      }
    }
    return found.size===1?[...found][0]:null
  }catch{return null}
}
function validState(s){
  return keys(s,stateKeys)&&number(s.runtimeGeneration)!==null&&s.runtimeGeneration>0&&number(s.generation)!==null&&number(s.scope)!==null&&typeof s.sessionId==="string"&&s.sessionId.length>0&&typeof s.terminalId==="string"&&s.terminalId.length>0&&[null,"string"].includes(s.sessionPath===null?null:typeof s.sessionPath)&&[null,"string"].includes(s.boundSessionPath===null?null:typeof s.boundSessionPath)&&modelValues.has(s.provider+"/"+s.modelId)&&typeof s.canSetModel==="boolean"&&typeof s.canSet==="boolean"&&typeof s.clearPending==="boolean"
}
export function projectView(view, baseline=null){
  if(!view||!statuses.has(view.status)||![null,"model","effort"].includes(view.rejected))return null
  const s=validState(view.state)?view.state:null
  return {status:view.status,rejected:view.rejected,modelKey:number(view.modelKey),runtimeGeneration:s?.runtimeGeneration??null,generation:s?.generation??null,scope:s?.scope??null,model:s?model(s.provider+"/"+s.modelId):null,
    sameOwner:baseline&&s?["terminalId","sessionId","sessionPath","boundSessionPath","scope","generation"].every(k=>s[k]===baseline[k]):null,
    canSetModel:s?.canSetModel??null,canSet:s?.canSet??null,clearPending:s?.clearPending??null}
}
function hint(title){
  if(typeof title!=="string")return "unknown"
  for(const [text,kind] of [["OMP did not confirm the model change.","rejected"],["Switching models…","setting"],["Checking the current session…","refreshing"],["No live connection. Model switching is unavailable.","unavailable"],["Wait until the session is ready to switch models.","busy"]])if(title.includes(text))return kind
  return "other"
}
// Whitelisted synthetic model/level values and flags only. No raw titles,
// IDs, paths, editor text, key text, request/response payloads, or PTY bytes.
export function installDiagnostic(projectView,readHookView,validState,model,level,hint,number,bool,selectors){
  const [selectModel,selectEffort]=selectors
  const modelEl=()=>document.querySelector(selectModel)
  const target=e=>e===window?"window":e===document.body||e===document.documentElement?"neutral":e?.matches?.(selectModel)?"model":e?.matches?.(selectEffort)?"effort":e?.matches?.(".terminal-pane.is-active .xterm-helper-textarea")?"terminal":"other"
  const owned=()=>readHookView(modelEl())
  let base=null,baseElement=null,preReload=null,trace=null,observer=null,started=0,last="",order=0,observedNode=null,nodeEpoch=0
  const elapsed=()=>Math.min(120000,Math.max(0,Math.round(performance.now()-started)))
  const snapshot=()=>{
    const m=modelEl(),t=document.querySelector(selectEffort),g=m?.closest(".session-controls")
    if(m!==observedNode){observedNode=m;if(m)nodeEpoch++}
    return {nodeEpoch:m?nodeEpoch:null,selected:model(m?.value??null),effort:level(t?.value??null),disabled:bool(m?.disabled),ariaDisabled:m?.getAttribute("aria-disabled")==="true",busy:g?g.getAttribute("aria-busy")==="true":null,remounted:baseElement&&m?baseElement!==m:null,focus:document.hasFocus(),active:target(document.activeElement),hint:hint(m?.title),view:projectView(owned(),base)}
  }
  function pushSnapshot(){
    if(!trace)return
    const value=snapshot(),key=JSON.stringify(value)
    if(key===last)return
    last=key
    if(trace.states.length>=64){trace.stateOverflow=true;return}
    trace.states.push({order:++order,ms:elapsed(),...value})
  }
  function record(e){
    if(!trace)return
    if(trace.events.length>=64){trace.eventOverflow=true;return}
    const who=target(e.target),row={order:++order,ms:elapsed(),type:e.type,target:who,trusted:e.isTrusted===true,prevented:e.defaultPrevented===true,key:["Home","End","ArrowUp","ArrowDown","Escape","Tab","Enter"].includes(e.key)?e.key:("key" in e?"other":null),value:who==="model"?model(e.target.value):who==="effort"?level(e.target.value):null}
    trace.events.push(row)
    pushSnapshot()
    // defaultPrevented must be read after product handlers, including one
    // that stopped propagation. Never redispatch or prevent an event.
    const current=trace
    setTimeout(()=>{if(trace===current){row.prevented=e.defaultPrevented===true;pushSnapshot()}},0)
  }
  for(const name of ["keydown","keyup","input","change","focusin","focusout","pointerdown","pointerup"])document.addEventListener(name,record,true)
  for(const name of ["blur","focus"])window.addEventListener(name,record,true)
  return {
    beforeReload(){
      const v=owned(),s=v?.status==="ready"&&validState(v.state)?v.state:null
      // Retain only private owner equality keys, not raw state or a token.
      baseElement=modelEl()
      base=s?Object.fromEntries(["terminalId","sessionId","sessionPath","boundSessionPath","scope","generation"].map(k=>[k,s[k]])):null
      preReload=snapshot()
      return preReload
    },
    begin(){
      trace={preReload,events:[],states:[],eventOverflow:false,stateOverflow:false,transport:"not-observed"};started=performance.now();last="";order=0
      const root=modelEl()?.closest(".terminal-meta")
      if(root){observer=new MutationObserver(pushSnapshot);observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:["aria-busy","aria-disabled","disabled","title","value"]})}
      pushSnapshot()
      return true
    },
    sample(){pushSnapshot();return {...snapshot(),cutoff:trace?order:null}},
    collect(){pushSnapshot();observer?.disconnect();const out=trace??{preReload,events:[],states:[{order:1,ms:0,...snapshot()}],eventOverflow:false,stateOverflow:false,transport:"not-observed"};trace=null;return out}
  }
}
export function installExpression(){
  // Functions are embedded into the owned isolated renderer without invoking
  // Tauri, editing product source, patching IPC, or touching live profiles.
  return "(()=>{const modelValues=new Set("+JSON.stringify([...modelValues])+"),levels=new Set("+JSON.stringify([...levels])+"),statuses=new Set("+JSON.stringify([...statuses])+"),stateKeys="+JSON.stringify(stateKeys)+",bindingKeys="+JSON.stringify(bindingKeys)+",viewKeys="+JSON.stringify(viewKeys)+",keys="+keys.toString()+",number="+number.toString()+",bool="+bool.toString()+",model="+model.toString()+",level="+level.toString()+",rootOf="+rootOf.toString()+",readHookView="+readHookView.toString()+",validState="+validState.toString()+",projectView="+projectView.toString()+",hint="+hint.toString()+";window.__gui635Diagnostic=("+installDiagnostic.toString()+")(projectView,readHookView,validState,model,level,hint,number,bool,"+JSON.stringify([selectModel,selectEffort])+");return true})()"
}
const rowTypes=new Set(["start","state","reload-command","reload-suspend","stop-requested","shutdown-complete","error"])
const errors=new Set(["startup","unexpected-input","unexpected-work","observer-read","shutdown"])
export function observerProjection(rows,base){
  const capped=Array.isArray(rows)?rows.slice(-180):[]
  const last=capped.at(-1),s=capped.filter(r=>r?.type==="state"&&r.n===2).at(-1)
  const safeLen=v=>Array.isArray(v)&&v.length<=150?v.length:null
  const lastModel=Array.isArray(s?.models)?s.models.at(-1):null,lastEffort=Array.isArray(s?.effort)?s.effort.at(-1):null
  const same=base&&s?["pid","id","path"].every(k=>s[k]===base[k]):null
  const prefix=(name)=>base&&s&&Array.isArray(s[name])&&Array.isArray(base[name])?JSON.stringify(s[name].slice(0,base[name].length))===JSON.stringify(base[name]):null
  return {rows:capped.length,lastType:rowTypes.has(last?.type)?last.type:"other",error:last?.type==="error"?(errors.has(last.code)?last.code:"other"):null,latest:s?{
    seq:number(s.seq),sameOwner:same,model:model(s.model),configured:level(s.configured),effective:level(s.effective),modelRows:safeLen(s.models),effortRows:safeLen(s.effort),modelPrefix:prefix("models"),effortPrefix:prefix("effort"),lastModel:model(lastModel?.model??null),lastRole:["temporary","fallback","primary","default"].includes(lastModel?.role)?lastModel.role:null,lastFallback:bool(lastModel?.fallback),lastEffort:level(lastEffort?.level??null),inputCount:number(s.inputCount),messageCount:number(s.messageCount),sameMessages:base?base.messages===s.messages:null,editor:["empty","reload","other"].includes(s.editor)?s.editor:"other",policy:bool(s.policy),grantErased:bool(s.grantErased)}:null}
}

// Only beforeReload's ready, owner-bound snapshot is evidence of the old
// generation. A refreshing View may expose a number without a private base.
export function baselineGeneration(snapshot){
 const v=snapshot?.view
 return v?.status==="ready"&&v.sameOwner===true&&Number.isSafeInteger(v.runtimeGeneration)&&v.runtimeGeneration>0?v.runtimeGeneration:null
}

// Pure readiness discriminator: direct current runtime generation is optional.
// Missing optional introspection is unknown, never labelled as a verified GET.
export function focusReadiness(d,old,expected){
 if(d?.busy!==false||d.disabled!==false||d.ariaDisabled||d.focus!==true||d.active!=="model"||d.selected!==expected)return "wait"
 const now=d.view?.runtimeGeneration
 if(Number.isSafeInteger(now)&&(d.view.status!=="ready"||d.view.model!==expected||d.view.canSetModel!==true))return "wait"
 if(Number.isSafeInteger(old)&&Number.isSafeInteger(now)){
  if(d.view.sameOwner!==true)return "owner-mismatch"
  return now>old?"direct-greater-runtime-generation":"wait"
 }
 return d.remounted===true?"dom-remount-proxy":"not-observed"
}

// Positive proof only for a natural, focused old-node -> new-node transition
// before the single deliberate choice. A healthy route that was already
// refreshed before focus is not evidence that the regression was exercised.
export function naturalFocusRemount(d){
 const unknown=reason=>({status:"unverified",reason})
 const t=d?.trace,p=d?.preKey
 if(!t||!p||!Array.isArray(t.states)||!Array.isArray(t.events)||t.stateOverflow||t.eventOverflow||!Number.isSafeInteger(p.cutoff)||p.cutoff<=0)return unknown("incomplete-pre-key-trace")
 const rows=[...t.states,...t.events]
 if(rows.some(r=>!Number.isSafeInteger(r.order)||r.order<=0)||new Set(rows.map(r=>r.order)).size!==rows.length||!rows.some(r=>r.order===p.cutoff))return unknown("ambiguous-trace-order")
 const states=t.states.filter(s=>s.order<=p.cutoff)
 const events=t.events.filter(e=>e.order<=p.cutoff)
 if(!states.length||states.some((s,i)=>i>0&&s.order<=states[i-1].order)||events.some((e,i)=>i>0&&e.order<=events[i-1].order))return unknown("ambiguous-trace-order")
 const split=states.findIndex(s=>s.remounted===true)
 if(split<1)return unknown("old-node-remount-not-exercised")
 const old=states[split-1]
 if(old.remounted!==false||old.active!=="model"||old.focus!==true||!modelValues.has(old.selected)||!Number.isSafeInteger(old.nodeEpoch)||old.nodeEpoch!==t.preReload?.nodeEpoch)return unknown("old-selector-focus-not-observed")
 const engaged=events.filter(e=>e.order>old.order),presses=events.filter(e=>e.type==="pointerdown")
 if(presses.length>1||presses.some(e=>e.target!=="model"||e.order>states[split].order)||engaged.some(e=>(e.type==="keydown"&&e.key!=="Escape")||(["input","change"].includes(e.type)&&["model","effort"].includes(e.target))))return unknown("intervening-user-gesture")
 const stable=s=>s.remounted===true&&s.focus===true&&s.active==="model"&&s.busy===false&&s.disabled===false&&!s.ariaDisabled&&s.selected===old.selected
 const transition=states.slice(split),epoch=transition[0].nodeEpoch
 if(!Number.isSafeInteger(epoch)||epoch!==old.nodeEpoch+1||p.nodeEpoch!==epoch||transition.some(s=>s.nodeEpoch!==epoch))return unknown("replacement-node-not-unique")
 const restored=transition.findIndex(stable)
 if(restored<0||!stable(p))return unknown("replacement-focus-not-observed")
 // A synchronous neutral body/root transient during removal is fine; an
 // actual other focus or window blur is not the measured regression route.
 if(transition.some(s=>s.focus!==true||!["model","neutral"].includes(s.active))||transition.slice(restored).some(s=>s.active!=="model"||s.focus!==true||s.remounted!==true))return unknown("focus-not-continuous")
 // Captured focus events are independent evidence. The activeElement and
 // hasFocus snapshots can lag or coalesce a blur/focus pair; do not infer
 // continuity from unchanged samples across an observed departure.
 const restoredOrder=transition[restored].order
 if(events.some(e=>e.order>old.order&&e.order<=restoredOrder&&((e.type==="blur"&&e.target==="window")||(e.type==="focusin"&&!["model","neutral"].includes(e.target)))))return unknown("focus-event-during-remount")
 if(events.some(e=>e.order>restoredOrder&&((e.type==="focusout"&&e.target==="model")||(e.type==="blur"&&["window","model"].includes(e.target))||(e.type==="focusin"&&e.target!=="model"))))return unknown("focus-event-after-restoration")
 const baseline=baselineGeneration(t.preReload),from=old.view,to=p.view
 if(from?.sameOwner===false||to?.sameOwner===false||(Number.isSafeInteger(from?.runtimeGeneration)&&Number.isSafeInteger(to?.runtimeGeneration)&&to.runtimeGeneration<=from.runtimeGeneration))return unknown("generation-owner-mismatch")
 if(baseline!==null&&Number.isSafeInteger(from?.runtimeGeneration)&&Number.isSafeInteger(to?.runtimeGeneration)){
  if(from.runtimeGeneration!==baseline||from.sameOwner!==true||to.runtimeGeneration<=baseline||to.sameOwner!==true||to.status!=="ready"||to.canSetModel!==true||from.model!==to.model||!Number.isSafeInteger(from.modelKey)||!Number.isSafeInteger(to.modelKey)||to.modelKey<=from.modelKey)return unknown("generation-owner-mismatch")
  const atRecovery=transition[restored].view
  if(atRecovery?.runtimeGeneration!==null&&atRecovery?.runtimeGeneration!==undefined&&(atRecovery.runtimeGeneration!==to.runtimeGeneration||atRecovery.sameOwner!==true||atRecovery.modelKey!==to.modelKey))return unknown("generation-owner-mismatch")
  return {status:"verified",proof:"direct-runtime-generation",oldOrder:old.order,newOrder:transition[restored].order,preKeyOrder:p.cutoff,oldNode:old.nodeEpoch,newNode:epoch,oldGeneration:baseline,newGeneration:to.runtimeGeneration}
 }
 // No scalar claim from an unavailable/ambiguous hook. Exact old node and
 // replacement focus are observable, and run.mjs independently attests the
 // same real CLI process/session/ledger when accepting the actual choice.
 return {status:"verified",proof:"dom-remount-proxy",oldOrder:old.order,newOrder:transition[restored].order,preKeyOrder:p.cutoff,oldNode:old.nodeEpoch,newNode:epoch,oldGeneration:null,newGeneration:null}
}
