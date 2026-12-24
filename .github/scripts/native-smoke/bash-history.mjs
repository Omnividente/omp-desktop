import {lstat,mkdir,readFile,readdir,realpath,writeFile,utimes} from 'node:fs/promises'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {ps,requireThat,until,windows} from './host.mjs'
import {ownedClipboard615} from './bash-clipboard.mjs'
export const product615='6f90fde2b0c24d2b92e3f5dbe2ca1cf1a90c202b',tree615='1d0d06ecead10307bea4dc3a62a53e969f05ccbf',witness615='dot/proof-bash-history-native-linux-r4'
const C=(condition,code)=>requireThat(condition,'bash-615-'+code)
const samePath=(a,b)=>windows?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
const literal=s=>"'"+s.replaceAll("'","''")+"'"
async function ownedReceiverPids(desktopPid, receiver) {
  if (windows) {
    const output = ps(`$rows=@(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${desktopPid}' |
      Where-Object { $_.ExecutablePath -ieq ${literal(receiver)} });
      $rows | ForEach-Object { $_.ProcessId }`)
    return output ? output.split(/\s+/).map(Number) : []
  }
  const tasks = `/proc/${desktopPid}/task`
  const pids = new Set()
  for (const tid of await readdir(tasks)) {
    if (!/^\d+$/.test(tid)) continue
    const children = await readFile(join(tasks, tid, 'children'), 'utf8')
      .catch(error => { if (error.code === 'ENOENT') return ''; throw error })
    for (const pid of children.trim().split(/\s+/)) {
      if (/^[1-9]\d*$/.test(pid) && await realpath(`/proc/${pid}/exe`).catch(() => null) === receiver) pids.add(Number(pid))
    }
  }
  return [...pids]
}
export function bringOwnedForeground(host,exe){
  if (windows) {
    // Activate only the exact disposable Desktop window; never send OS input.
    try {
      ps(`Add-Type -Name Window -Namespace Refresh592 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Refresh592.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Refresh592.Window]::GetForegroundWindow() -ne $h) { [void][Refresh592.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Refresh592.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)
    } catch {
      throw new Error('bash-615-foreground')
    }
  }
}
export function viewportFixedBackdrop612(owner){
 const boundary=owner?.closest('.settings-backdrop:has(> .transcript-panel)')
 if(!boundary||document.querySelectorAll('.settings-backdrop:has(> .transcript-panel)').length!==1||
    !boundary.isConnected||!boundary.contains(owner)||!boundary.querySelector(':scope > .transcript-panel')?.contains(owner))return null
 const s=getComputedStyle(boundary),b=boundary.getBoundingClientRect()
 if(s.position!=='fixed'||boundary.offsetParent!==null||[s.left,s.right,s.top,s.bottom].some(v=>v!=='0px')||
    ![b.left,b.top,b.right,b.bottom,b.width,b.height].every(Number.isFinite)||
    b.left!==0||b.top!==0||Math.abs(b.right-innerWidth)>.5||Math.abs(b.bottom-innerHeight)>.5)return null
 const neutral=v=>typeof v!=='string'||v.trim()===''||v.trim()==='none'
 const normal=(v,allowed)=>typeof v!=='string'||v.trim()===''||allowed.includes(v.trim())
 for(let a=boundary;a;a=a.parentElement){
  const c=getComputedStyle(a)
  // The stock layout uses inline-size containers. CSSOM View offsetParent
  // plus the measured fixed box determines whether this engine actually
  // establishes an intervening fixed containing block; reject unknown types.
  const stockInline=c.containerType==='inline-size'&&a.matches('.workspace-home,.terminal-workspace,.app-shell')
  if([c.transform,c.translate,c.rotate,c.scale,c.filter,c.backdropFilter,c.webkitBackdropFilter,c.perspective].some(v=>!neutral(v))||
     !normal(c.contain,['none'])||(!normal(c.containerType,['normal'])&&!stockInline)||!normal(c.contentVisibility,['visible'])||
     !normal(c.willChange,['auto'])||!normal(c.transformStyle,['flat'])||!normal(c.zoom,['1','normal'])||
     (a!==boundary&&c.position==='fixed'))return null
 }
 return boundary
}


// Only the actual WebKitGTK line-boundary pair measured on the pinned stock
// 2.52.6 engine: a zero-width previous-line caret rect plus the printable
// next-line ink rect for the SAME grapheme. Not a generic degenerate filter.
// Both members must also pass the ordinary hit and contrast checks in the caller.
export function lineAuxiliary615(rects,clip,box,lineHeight,previous,between,cell,contentLeft){
 if(!clip||!box||![clip.left,clip.right,clip.top,clip.bottom,box.left,box.right,box.top,box.bottom,lineHeight,contentLeft].every(Number.isFinite)||lineHeight<8||rects.length!==2)return false
 const [aux,ink]=rects
 for(const r of rects){
  if(![r.left,r.right,r.top,r.bottom,r.width,r.height].every(Number.isFinite)||
     r.left>r.right||r.top>=r.bottom||r.height<8||
     Math.abs(r.right-r.left-r.width)>1e-6||Math.abs(r.bottom-r.top-r.height)>1e-6||
     r.left<clip.left||r.right>clip.right||r.top<clip.top||r.bottom>clip.bottom||
     r.left<box.left||r.right>box.right||r.top<box.top||r.bottom>box.bottom)return false
 }
 // Previous printable rect was independently admitted by the same strict
 // loop. A single real LF/space may account for one measured ordinary
 // monospace space cell, never an arbitrary X position on a previous line.
 const gap=between===''?0:((between===' '||between==='\n')&&Number.isFinite(cell)&&cell>=1?cell:NaN)
 return !!previous&&[previous.left,previous.right,previous.top,previous.bottom,previous.width,previous.height,gap].every(Number.isFinite)&&
  previous.width>=1&&previous.height>=8&&previous.right>previous.left&&previous.bottom>previous.top&&
  Math.abs(previous.right-previous.left-previous.width)<=1e-6&&Math.abs(previous.bottom-previous.top-previous.height)<=1e-6&&
  previous.left>=clip.left&&previous.right<=clip.right&&previous.top>=clip.top&&previous.bottom<=clip.bottom&&
  previous.left>=box.left&&previous.right<=box.right&&previous.top>=box.top&&previous.bottom<=box.bottom&&
  previous.top===aux.top&&previous.bottom===aux.bottom&&previous.right+gap===aux.left&&
  aux.width===0&&aux.left===aux.right&&ink.width>=1&&ink.right>ink.left&&
  aux.height===ink.height&&ink.top>=aux.bottom&&ink.left===contentLeft&&ink.left<aux.left&&
  Math.abs(ink.top-aux.top-lineHeight)<=1
}

export function visibleControl(css,expected,diagnostic=null,viewportBoundary=null,lineAuxiliary=null){
 const fail=reason=>{if(diagnostic&&diagnostic.reason===null)diagnostic.reason=reason;return false}
 const absent=reason=>{fail(reason);return null}
 const visible=e=>{if(!e||!e.getClientRects().length)return fail('owner-no-rect');for(let p=e;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||!(Number(s.opacity)>0))return fail('owner-ancestor-style')}const r=e.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;return r.width>0&&r.height>0&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&e.contains(document.elementFromPoint(x,y))||fail('owner-center-hit')}
 const nontransparent=c=>typeof c==='string'&&c!==''&&c!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(c)&&!/\/\s*0(?:\.0+)?%?\s*\)/.test(c)
 const inkClips=new Map();let auxiliaryCount=0
 const glyph=(owner,viewport=false,within=null)=>{
  if(!owner||!owner.getClientRects().length||(within&&!within.contains(owner)))return fail('glyph-owner')
  const boundary=typeof viewportBoundary==='function'?viewportBoundary(owner):null
  const walker=document.createTreeWalker(owner,NodeFilter.SHOW_TEXT);let nodes=0
  for(let n=walker.nextNode();n;n=walker.nextNode()){
   if(!n.nodeValue.trim())continue;if(++nodes>128)return fail('glyph-node-limit')
   const parent=n.parentElement;if(!parent)return fail('glyph-parent')
   const c=getComputedStyle(parent);if(!nontransparent(c.color)||!nontransparent(c.webkitTextFillColor||c.color))return fail('glyph-transparent')
   const clip={left:0,right:innerWidth,top:0,bottom:innerHeight}
   for(let v=parent;v;v=v.parentElement){
    const st=getComputedStyle(v);if(st.visibility!=='visible'||st.display==='none'||!(Number(st.opacity)>0))return fail('glyph-ancestor-style');if([st.clipPath,st.webkitClipPath].some(x=>typeof x==='string'&&x.trim()!==''&&x.trim()!=='none'))return fail('glyph-clip-path')
    if(viewport&&!(boundary&&v!==boundary&&v.contains(boundary))){
     // Stock CopyButton's direct non-replaced inline status span has overflow:hidden
     // but no CSS client box; overflow does not clip an inline box. Keep clipping
     // for any actual block/inline-block, all ancestors, and every hit sample.
     const inlineStatus=owner.matches('button.markdown-copy-button')&&v.parentElement===owner&&v.matches('span[role="status"]')&&st.display==='inline'&&st.position==='static'&&v.clientWidth===0&&v.clientHeight===0&&v.getClientRects().length>0&&(!st.transform||st.transform==='none')&&(!st.contain||st.contain==='none')
     const clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x),x=v===within||!inlineStatus&&clipped(st.overflowX),y=v===within||!inlineStatus&&clipped(st.overflowY)
     if(x||y){const b=v.getBoundingClientRect(),l=b.left+v.clientLeft,t=b.top+v.clientTop;if(x){clip.left=Math.max(clip.left,l);clip.right=Math.min(clip.right,l+v.clientWidth)}if(y){clip.top=Math.max(clip.top,t);clip.bottom=Math.min(clip.bottom,t+v.clientHeight)}}
    }
   }
   if(viewport)inkClips.set(n,clip)
   const range=document.createRange();range.selectNodeContents(n);const rects=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0)
   if(!rects.length||rects.some(r=>![r.left,r.right,r.top,r.bottom,r.width,r.height].every(Number.isFinite)))return fail('glyph-range')
   if(viewport&&rects.some(r=>r.left<clip.left-1||r.right>clip.right+1||r.top<clip.top-1||r.bottom>clip.bottom+1))return fail('glyph-clipped')
   if(viewport&&rects.some(r=>!parent.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))))return fail('glyph-hit')
  }
  return nodes>0||fail('glyph-empty')
 }

 // The four sampled outside strokes must differ from the actual composed
 // background by at least 3:1. Only plain known color layers are admitted;
 // gradients, unparseable colors, unknown paint/compositing fail closed.
 const cssColor=c=>{
  if(c==='transparent')return [0,0,0,0]
  const m=String(c).match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if(!m)return null
  const v=[Number(m[1]),Number(m[2]),Number(m[3]),m[4]===undefined?1:Number(m[4])]
  return v.every(Number.isFinite)&&v.slice(0,3).every(x=>x>=0&&x<=255)&&v[3]>=0&&v[3]<=1?v:null
 }
 const luminance=c=>c.slice(0,3).map(x=>{x/=255;return x<=.04045?x/12.92:Math.pow((x+.055)/1.055,2.4)}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0)
 const noEffect=v=>typeof v!=='string'||v.trim()===''||v.trim()==='none'
 const background=(hit,px,py)=>{
  const layers=[]
  for(let p=hit;p;p=p.parentElement){
   const s=getComputedStyle(p),c=cssColor(s.backgroundColor)
   if(!c)return absent('background-color-format')
   if(s.backgroundImage!=='none')return absent('background-image')
   if(s.backgroundBlendMode!=='normal'||s.mixBlendMode!=='normal')return absent('background-blend')
   if(Number(s.opacity)!==1)return absent('background-opacity')
   if(!noEffect(s.filter)||!noEffect(s.backdropFilter)||!noEffect(s.webkitBackdropFilter)||!noEffect(s.maskImage)||!noEffect(s.webkitMaskImage)||!noEffect(s.clipPath)||!noEffect(s.webkitClipPath))return absent('background-effect')
   if(/\binset\b/.test(s.boxShadow))return absent('background-inset-shadow')
   if(['::before','::after'].some(pseudo=>!['none','normal'].includes(getComputedStyle(p,pseudo).content)))return absent('background-pseudo')
   if(c[3]>0){
    // Samples must lie in the ordinary painted background, not in an
    // unknown border layer or beyond the actual content/padding box.
    const r=p.getBoundingClientRect(),l=parseFloat(s.borderLeftWidth),t=parseFloat(s.borderTopWidth),rr=parseFloat(s.borderRightWidth),bb=parseFloat(s.borderBottomWidth)
    if(![l,t,rr,bb].every(Number.isFinite)||px<r.left+l||px>=r.right-rr||py<r.top+t||py>=r.bottom-bb||!['border-box','padding-box'].includes(s.backgroundClip))return absent('background-border-or-clip')
    layers.push(c)
   }
   if(c[3]===1)break
  }
  if(!layers.length||layers.at(-1)[3]!==1)return absent('background-no-opaque-layer')
  let color=layers.pop().slice(0,3)
  while(layers.length){const c=layers.pop();color=color.map((x,i)=>c[i]*c[3]+x*(1-c[3]))}
  return color
 }
 const ds=[...document.querySelectorAll(css)]
 if(ds.length!==1)return fail('selector-count')
 if(!document.hasFocus())return fail('document-focus')
 if(document.fonts.status!=='loaded')return fail('fonts-pending')
 const e=ds[0];if(!visible(e)||!e.isConnected)return fail('owner-not-connected')
 if(expected!==null){
   if((e.matches('pre.markdown-source')?e.textContent:e.innerText)!==expected)return fail('label-text')
   if(!glyph(e,true))return fail('glyph')
   const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
   for(let n=walker.nextNode();n;n=walker.nextNode()){
     if(!n.nodeValue.trim())continue;const p=n.parentElement,s=getComputedStyle(p),fg=cssColor(s.webkitTextFillColor||s.color)
     if(!fg||fg[3]!==1)return fail('actual-ink-format-or-alpha')
     if(!(parseFloat(s.fontSize)>=10))return fail('actual-font-size')
     for(let v=p;v;v=v.parentElement){
       const cs=getComputedStyle(v)
       if(Number(cs.opacity)!==1)return fail('actual-ancestor-opacity')
       for(const [member,value] of [['filter',cs.filter],['mask-image',cs.maskImage],['webkit-mask-image',cs.webkitMaskImage],['clip-path',cs.clipPath],['webkit-clip-path',cs.webkitClipPath]])if(!noEffect(value))return fail('actual-ancestor-'+member)
       if(cs.mixBlendMode!=='normal')return fail('actual-ancestor-mix-blend-mode')
     }
     const range=document.createRange();let offs=0,previous=null,previousEnd=0
     const ordinarySpaceCell=(before,clip,box)=>{
       // Read only a real ordinary space strictly before the current grapheme.
       // Do not infer the font width, invoke a fallback, or use whitespace as ink.
       const i=n.nodeValue.indexOf(' ');if(i<0||i>=before)return NaN
       const q=document.createRange();q.setStart(n,i);q.setEnd(n,i+1);const rs=[...q.getClientRects()]
       if(rs.length!==1)return NaN
       const r=rs[0]
       if(![r.left,r.right,r.top,r.bottom,r.width,r.height].every(Number.isFinite)||r.width<1||r.height<8||
          r.left<clip.left||r.right>clip.right||r.top<clip.top||r.bottom>clip.bottom||
          r.left<box.left||r.right>box.right||r.top<box.top||r.bottom>box.bottom||
          !p.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)))return NaN
       return r.width
     }
     if(typeof Intl.Segmenter!=='function')return fail('grapheme-support');for(const {segment:ch} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(n.nodeValue)){const at=offs;offs+=ch.length;if(!ch.trim()||e.matches('pre.markdown-source')&&/^[\u0000-\u001f\u007f]$/.test(ch))continue
       range.setStart(n,at);range.setEnd(n,offs);const rects=[...range.getClientRects()]
       if(!rects.length)return fail('actual-char-range')
       // No other owner, label, marker, match or copy control changes.
       // Only direct text in a uniquely owned stock literal Bash pre can qualify.
       let auxiliary=false
       if(rects.some(r=>r.width===0)&&typeof lineAuxiliary==='function'&&p===e&&
          e.childNodes.length===1&&e.firstChild===n&&e.matches('pre.markdown-content.markdown-source')&&
          e.closest('.transcript-panel article[data-role="bashExecution"][data-category="service"]')&&
          s.whiteSpace==='pre-wrap'&&s.overflowWrap==='anywhere'&&s.direction==='ltr'&&s.writingMode==='horizontal-tb'&&
          s.wordBreak==='normal'&&s.unicodeBidi==='normal'&&s.fontFamily==='ui-monospace, SFMono-Regular, Consolas, monospace'){
         const clip=inkClips.get(n),box=e.getBoundingClientRect(),between=n.nodeValue.slice(previousEnd,at)
         const cell=between===''?0:ordinarySpaceCell(at,clip,box)
         auxiliary=lineAuxiliary(rects,clip,box,parseFloat(s.lineHeight),previous,between,cell,box.left+parseFloat(s.borderLeftWidth)+parseFloat(s.paddingLeft))
         if(!auxiliary)return fail('actual-char-auxiliary-shape')
       }
       for(const r of rects){
         if(![r.left,r.right,r.top,r.bottom,r.width,r.height].every(Number.isFinite))return fail('actual-char-finite')
         const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,hit=document.elementFromPoint(x,y)
         if((r.width<1&&!(auxiliary&&r===rects[0]&&r.width===0))||r.height<8)return fail('actual-char-size')
         if(r.left<0||r.right>innerWidth||r.top<0||r.bottom>innerHeight)return fail('actual-char-viewport')
         if(!hit||!p.contains(hit))return fail('actual-char-hit')
         const bg=background(hit,x,y),a=luminance(fg),b=bg&&luminance(bg);if(!bg)return fail('actual-background')
         if((Math.max(a,b)+.05)/(Math.min(a,b)+.05)<4.5)return fail('actual-contrast')
       }
       if(auxiliary)auxiliaryCount++
       previous=rects.length===1||auxiliary?rects.at(-1):null;previousEnd=offs
     }
   }
 }
 if(diagnostic)diagnostic.auxiliaryCount=auxiliaryCount
 return true
}

// Read-only startup/IPC boundary for pinned Tauri 2.13.1. The native
// callbacks Map exposes both the two transient callbacks per invoke and the
// persistent registered event handlers. Compare exact identities against the
// Rust-created event registry; no callback is invoked, changed or exported.
export function startupSnapshot612(identity=null){
 const api=window.__TAURI_INTERNALS__,c=api?.callbacks,e=window.__internal_unstable_listeners_object_id__
 const names=['desktop-update-state','single-instance','pty-session','pty-session-title','pty-selection','pty-runtime','omp-update-notice','tauri://drag-enter','tauri://drag-over','tauri://drag-drop','tauri://drag-leave']
 const version=document.querySelectorAll('.app-version'),focused=document.hasFocus()&&document.visibilityState==='visible'
 const idle=version.length===1&&!version[0].disabled&&!version[0].querySelector('.mini-loader')&&!document.querySelector('.terminal-tab')
 const result={ready:false,focused,idle,registry:false,handlers:0,callbacks:-1,transient:-1}
 const fixed=(d,v,configurable=false)=>!!d&&'value' in d&&d.value===v&&d.configurable===configurable&&d.enumerable===false&&d.writable===false
 if(!(c instanceof Map)||Object.getPrototypeOf(c)!==Map.prototype||!e||Object.getPrototypeOf(e)!==null||c.size>128||!fixed(Object.getOwnPropertyDescriptor(api,'callbacks'),c)||!fixed(Object.getOwnPropertyDescriptor(window,'__internal_unstable_listeners_object_id__'),e))return result
 result.callbacks=c.size
 const registered=Reflect.ownKeys(e)
 if(registered.length!==names.length||!names.every(n=>registered.includes(n)))return result
 const ids=new Set(),privateIdentity=[api,c,e]
 for(const n of names){
  const event=e[n]
  if(!event||Object.getPrototypeOf(event)!==null||!fixed(Object.getOwnPropertyDescriptor(e,n),event))return result
  const keys=Reflect.ownKeys(event)
  if(keys.length!==1||typeof keys[0]!=='string'||!/^\d+$/.test(keys[0]))return result
  const entry=event[keys[0]],handler=entry?.handlerId,target=entry?.target
  if(!entry||Object.getPrototypeOf(entry)!==Object.prototype||!fixed(Object.getOwnPropertyDescriptor(event,keys[0]),entry,true)||!Number.isInteger(handler)||handler<0||handler>4294967295||ids.has(handler)||typeof c.get(handler)!=='function')return result
  if(n.startsWith('tauri://')){
   if(target?.kind!=='Webview'||target.label!=='main'||Object.keys(target).length!==2)return result
  }else if(target?.kind!=='Any'||Object.keys(target).length!==1)return result
  ids.add(handler);privateIdentity.push(event,entry,target,handler,c.get(handler))
 }
 result.registry=true;result.handlers=ids.size;result.transient=[...c.keys()].filter(k=>!ids.has(k)).length
 result.ready=focused&&idle&&result.transient===0&&result.callbacks===ids.size
 if(identity&&result.ready)identity.push(...privateIdentity)
 return result
}
export function admitAfterStartup612(f,snapshot,install,surface){
 if(window.__bash615Startup||window.__bash615)return false
 const state={phase:'waiting',frames:0,sample:null}
 window.__bash615Startup=state
 let previous=null
 const deadline=performance.now()+12000
 const tick=()=>{
  let s,id=[]
  try{s=snapshot(id);state.sample={...s,surface:surface()===true}}
  catch{state.phase='snapshot-exception';return}
  const ready=state.sample.ready===true&&state.sample.surface===true&&id.length>0
  const same=ready&&previous!==null&&id.length===previous.length&&id.every((v,i)=>Object.is(v,previous[i]))
  state.frames=ready?(same?state.frames+1:1):0;previous=ready?id:null
  if(state.frames>=2){try{state.phase=install(f)?'installed':'observer-false'}catch{state.phase='observer-exception'}return}
  if(performance.now()>=deadline){state.phase='startup-timeout';return}
  requestAnimationFrame(tick)
 }
 requestAnimationFrame(tick)
 return true
}



export const fixtureTitle615='Bash history fixture',created615='2026-12-01T10:00:00Z',timestamp615='2026-12-02T10:00:00Z',mtime615=Date.UTC(2026,11,24,12)
export const first615='  **literal** &amp; 中文 [web](https://example.invalid/a)\nlocal://7.log <b>tag</b>  '
export const copy615='  **needle-615-13** Привет 中文\nlocal://8.log https://example.invalid/b <b>raw</b> \u001b[31mWARN\u001b[0m  '
export const query615='**needle-615-13**',sidecar615='PRIVATE_SIDECAR_615_CONTENT\n',private615=['PRIVATE_COMMAND_615','PRIVATE_ARTIFACT_615','PRIVATE_IMAGE_615','PRIVATE_HIDDEN_615','PRIVATE_SIDECAR_615']
export const expected615=[
 {id:'bash-v12',role:'bashExecution',category:'service',kind:null,text:first615},
 {id:'bash-v13',role:'bashExecution',category:'service',kind:'bashOutputTruncated',text:copy615},
 {id:'bash-v14',role:'bashExecution',category:'service',kind:'bashOutputTruncated',text:'v19.8.14 retained **fragment** without metadata'},
 {id:'same-dialogue',role:'user',category:'dialogue',kind:'message',text:first615},
 {id:'outer-allowed',role:'bashExecution',category:'service',kind:null,text:'explicit outer false **ordinary** output'},
]
export function journal615(row){
 const message=(id,text,truncated=false,nested={},outer={})=>({type:'message',id,timestamp:timestamp615,message:{role:'bashExecution',command:'PRIVATE_COMMAND_615_'+id,output:text,truncated,exitCode:0,cancelled:false,timestamp:Date.parse(timestamp615),...nested},...outer})
 const lines=[{type:'session',version:3,id:row.id,cwd:row.cwd,timestamp:row.createdAt,title:row.title,titleSource:'user'},
  message('bash-v12',first615),
  message('bash-v13',copy615,true,{excludeFromContext:false,meta:{truncation:{artifactId:'PRIVATE_ARTIFACT_615'}},images:[{data:'PRIVATE_IMAGE_615'}]},{excludeFromContext:false,display:true}),
  message('bash-v14',expected615[2].text,true,{display:true}),
  {type:'message',id:'same-dialogue',timestamp:timestamp615,message:{role:'user',content:[{type:'text',text:first615}]}},
  message('outer-allowed',expected615[4].text,false,{excludeFromContext:false},{excludeFromContext:false,display:true})]
 const hidden=[
  ['bang',{excludeFromContext:true},{}],['nested-string',{excludeFromContext:'false'},{}],['nested-null',{excludeFromContext:null},{}],
  ['nested-display-false',{display:false},{}],['nested-display-string',{display:'true'},{}],['nested-display-null',{display:null},{}],
  ['outer-true-conflict',{excludeFromContext:false},{excludeFromContext:true}],['nested-true-conflict',{excludeFromContext:true},{excludeFromContext:false}],
  ['outer-string',{}, {excludeFromContext:'false'}],['outer-null',{}, {excludeFromContext:null}],
  ['outer-display-false',{}, {display:false}],['outer-display-string',{}, {display:'true'}],['outer-display-null',{}, {display:null}],
  ['invalid-truncated',{truncated:null},{}],
 ]
 for(const [id,nested,outer] of hidden)lines.push(message(id,'PRIVATE_HIDDEN_615_'+id,false,nested,outer))
 const absent=message('missing-truncated','PRIVATE_HIDDEN_615_missing-truncated');delete absent.message.truncated;lines.push(absent)
 lines.push(message('blank-output','  \n  '),message('invalid-command','PRIVATE_HIDDEN_615_invalid-command',false,{command:null}),message('invalid-output','unused',false,{output:{text:'PRIVATE_HIDDEN_615_invalid-output'}}),{type:'message',id:'flat-envelope',timestamp:timestamp615,role:'bashExecution',command:'PRIVATE_COMMAND_615_flat',output:'PRIVATE_HIDDEN_615_flat',truncated:false},message('invalid-role','PRIVATE_HIDDEN_615_invalid-role',false,{role:'bash'}))
 return lines.map(v=>JSON.stringify(v)).join('\n')+'\n'
}
export function transcriptBody615(v,f){
 const r=v?.session,ex=f.row
 if(!r||r.id!==ex.id||r.filePath!==ex.filePath||r.cwd!==ex.cwd||r.projectKey!==ex.projectKey||r.createdAt!==ex.createdAt||r.title!==ex.title||r.hasMessages!==true||r.updatedAt!==ex.updatedAt||v.updatedAt!==ex.updatedAt||v.truncated!==false||v.incompleteLastRecord!==false||v.malformedRecords!==0||v.sourceIdentityVerified!==true||!Array.isArray(v.entries)||v.entries.length!==f.expected.length)return false
 const serviceKeys=['category','dialogueText','id','kind','model','role','text','timestamp']
 for(const [i,e] of v.entries.entries()){
  const w=f.expected[i];if(e.id!==w.id||e.role!==w.role||e.category!==w.category||e.kind!==w.kind||e.text!==w.text||e.timestamp!==f.timestamp)return false
  if(w.role==='bashExecution'){
   if(e.dialogueText!==null||e.model!==null||JSON.stringify(Object.keys(e).sort())!==JSON.stringify(serviceKeys))return false
  }else if(e.dialogueText!==w.text||e.bookmarkable!==true)return false
 }
 const serialized=JSON.stringify(v);return f.private.every(s=>!serialized.includes(s))
}
const statMembers615=['dev','ino','size','mtimeNs','birthtimeNs','mode','uid','gid','nlink','rdev','blksize','blocks','ctimeNs']
async function snapshot615(p,kind){
 const read=async(fn,part)=>{try{return await fn(p)}catch{throw Error('bash-615-fixture-'+kind+'-'+part)}}
 const info=q=>lstat(q,{bigint:true}),a=await read(info,'stat'),code='fixture-'+kind+'-'
 C(a.isFile()&&a.nlink===1n&&a.ino>0n,code+'regular');C(statMembers615.every(k=>typeof a[k]==='bigint'),code+'stat-shape');C(a.size>0n&&a.size<=65536n,code+'size')
 C(samePath(await read(realpath,'realpath'),p),code+'alias')
 if(!windows&&kind==='settings')C((a.mode&0o7777n)===0o600n&&a.uid===BigInt(process.getuid()),code+'private')
 const bytes=await read(readFile,'bytes'),b=await read(info,'stat');C(b.isFile()&&bytes.length===Number(a.size),code+'read')
 for(const k of statMembers615)C(a[k]===b[k],code+'during-'+k.toLowerCase())
 C(samePath(await read(realpath,'realpath'),p),code+'alias');return {stat:Object.fromEntries(statMembers615.map(k=>[k,a[k]])),bytes}
}
export function snapshotFailure615(before,after,startup=false){
 const kinds=['settings','config','journal','sidecar'];if(before?.length!==4||after?.length!==4)return 'fixture-shape'
 for(const [i,kind] of kinds.entries()){
  if(!equal(before[i].bytes,after[i].bytes))return 'fixture-'+kind+'-bytes'
  for(const k of statMembers615)if(!(startup===true&&i===0&&k==='ctimeNs')&&before[i].stat[k]!==after[i].stat[k])return 'fixture-'+kind+'-'+k.toLowerCase()
 }
 return null
}
export function audit615(raw){
 if(!raw.endsWith('\n'))return null;const lines=raw.slice(0,-1).split('\n'),kinds=['version','path','update-check','config-json','config-text','models-refresh','usage','agents-empty']
 if(lines.length>64||!lines.every(v=>kinds.includes(v)))return null;const count=k=>lines.filter(v=>v===k).length
 if(!['config-json','config-text','models-refresh','usage','agents-empty'].every(k=>count(k)===1)||count('version')<1||count('path')<1)return null
 return Object.fromEntries(kinds.map(k=>[k,count(k)]))
}
export async function seed615(root,settings,receiver){
 const workspace=join(root,'workspace'),project=join(workspace,'Bash'),sessions=join(root,'sessions'),agent=join(root,'agent'),cfg=join(agent,'config.yml'),audit=join(root,'audit.log'),sidecar=join(sessions,'PRIVATE_ARTIFACT_615.log')
 await mkdir(project,{mode:0o700});await mkdir(join(project,'.omp'),{mode:0o700});await mkdir(join(project,'.omp','agents'),{mode:0o700});C(samePath(await realpath(project),project),'fixture-project-alias')
 const key=windows?project.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase():project.replace(/\/+$/,'')
 const row={id:'bash-history-615',title:fixtureTitle615,cwd:project,projectKey:key,filePath:join(sessions,'bash.jsonl'),createdAt:created615,updatedAt:mtime615}
 await writeFile(settings,JSON.stringify({ompExecutable:receiver,sessionRoot:sessions,lastWorkspace:project,recentWorkspaces:[project],hiddenWorkspaces:[],language:'en',railMode:'expanded',desktopTheme:'dark',completedAnswersExpandFill:false,providerEnv:{}}),{flag:'wx',...(!windows&&{mode:0o600})})
 await writeFile(cfg,'# isolated synthetic bash history fixture\n',{flag:'wx'});await writeFile(audit,'',{flag:'wx'});await writeFile(sidecar,sidecar615,{flag:'wx',mode:0o600});await writeFile(row.filePath,journal615(row),{flag:'wx',mode:0o600});await utimes(row.filePath,new Date(mtime615),new Date(mtime615));C(Math.trunc((await lstat(row.filePath)).mtimeMs)===mtime615,'fixture-history-mtime')
 const paths=[settings,cfg,row.filePath,sidecar],kinds=['settings','config','journal','sidecar'],sample=()=>Promise.all(paths.map((p,i)=>snapshot615(p,kinds[i])))
 const original=await sample();let baseline=null,attempted=false,auditBaseline=null
 const compare=(a,b,startup=false)=>{const fault=snapshotFailure615(a,b,startup);C(fault===null,fault??'fixture-identity')}
 const metadata=async()=>{
  C(equal((await readdir(sessions)).sort(),['PRIVATE_ARTIFACT_615.log','bash.jsonl'])&&equal(await readdir(workspace),['Bash'])&&equal(await readdir(project),['.omp'])&&equal(await readdir(join(project,'.omp')),['agents'])&&!(await readdir(join(project,'.omp','agents'))).length&&equal(await readdir(agent),['config.yml']),'profile-tree')
  const s=await lstat(audit,{bigint:true});C(s.isFile()&&s.nlink===1n&&s.size<=4096n&&samePath(await realpath(audit),audit),'audit-file');const raw=await readFile(audit,'utf8'),counts=audit615(raw);return {raw,counts}
 }
 const admitStartup=async()=>{
  C(!attempted&&baseline===null,'startup-fixture-once');attempted=true
  const next=await sample();compare(original,next,true);const a=await metadata();C(a.counts,'metadata-audit');compare(next,await sample());baseline=original.map((v,i)=>i===0?{stat:{...v.stat,ctimeNs:next[0].stat.ctimeNs},bytes:v.bytes}:v);compare(baseline,next);auditBaseline=a
  return {settingsCtimeChanged:original[0].stat.ctimeNs!==baseline[0].stat.ctimeNs,counts:a.counts}
 }
 const verify=async()=>{C(baseline!==null,'startup-fixture-required');compare(baseline,await sample());const a=await metadata();C(equal(a,auditBaseline),'metadata-audit-changed');compare(baseline,await sample());return a}
 return {row,project,expected:expected615,private:private615,timestamp:timestamp615,audit,admitStartup,verify}
}

// Read then copy: the actual custom-protocol Rust body is inspected, never replaced.
// Background calls are bounded exact metadata/no-op selection only.
export function observe615(f,body){
 const api=window.__TAURI_INTERNALS__,fetch0=window.fetch,warn0=console.warn
 if(window.__bash615||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||typeof fetch0!=='function')return false
 const uri=api.convertFileSrc('bash615','ipc');if(!uri.endsWith('/bash615'))return false;const prefix=uri.slice(0,-7)
 let fault=null,pending=0,proofs=0,canary=false,readArmed=false,readSent=0,readDone=0,copyArmed=false,copySent=0,copyDone=0,gestures=0,storageNoops=0
 const counts=Object.create(null),bad=c=>{fault??=c},deny=c=>{bad(c);return new Promise(()=>{})},same=(a,b)=>a===b||f.windows&&typeof a==='string'&&typeof b==='string'&&a.replaceAll('\\','/').toLowerCase()===b.replaceAll('\\','/').toLowerCase()
 const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b),keysAre=(a,n)=>a&&Object.keys(a).sort().join(' ')===n
 const storage=Storage.prototype,sget=storage.getItem,skey=storage.key,sset=storage.setItem,sremove=storage.removeItem,sclear=storage.clear
 const stored=()=>{const out=[];for(const area of [localStorage,sessionStorage]){if(area.length>128)throw Error('storage-size');const values=[];for(let i=0;i<area.length;i++){const k=Reflect.apply(skey,area,[i]),v=Reflect.apply(sget,area,[k]);if(typeof k!=='string'||typeof v!=='string'||v.length>65536)throw Error('storage-value');values.push([k,v])}out.push(values.sort((a,b)=>a[0].localeCompare(b[0])))}return JSON.stringify(out)}
 let original;try{original=stored()}catch{return false}
 const sameStorage=()=>{try{return stored()===original}catch{return false}}
 const noop=()=>{if(++storageNoops>128)bad('storage-count')}
 const set=function(k,v){if(typeof k==='string'&&typeof v==='string'&&Reflect.apply(sget,this,[k])===v){noop();return Reflect.apply(sset,this,[k,v])}bad('storage-write')}
 const remove=function(k){if(typeof k==='string'&&Reflect.apply(sget,this,[k])===null){noop();return Reflect.apply(sremove,this,[k])}bad('storage-remove')}
 const clear=function(){if(this.length===0){noop();return Reflect.apply(sclear,this,[])}bad('storage-clear')}
 storage.setItem=set;storage.removeItem=remove;storage.clear=clear
 const allow=(c,a)=>{
  if(['desktop_update_status','check_omp_update'].includes(c))return eq(a,{})
  if(c==='sample_resource_health')return keysAre(a,'workspacePath')&&(a.workspacePath===null||same(a.workspacePath,f.row.cwd))
  if(c==='read_project_launch_declaration')return keysAre(a,'path workspaceKey')&&same(a.path,f.row.cwd)&&same(a.workspaceKey,f.row.projectKey)
  if(c==='read_project_git_checkout')return keysAre(a,'workspacePath')&&same(a.workspacePath,f.row.cwd)
  if(c==='plugin:window|is_focused')return eq(a,{label:'main'})
  if(c==='plugin:window|set_progress_bar')return eq(a,{label:'main',value:{status:'none'}})
  // Rust's no-op comparison is exact raw persisted spelling, not path equivalence.
  if(c==='save_workspace_selection')return keysAre(a,'path')&&a.path===f.row.cwd
  return false
 }
 const warn=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad('protocol-fallback');return Reflect.apply(warn0,this,a)}
 const route=async function(...args){
  const u=typeof args[0]==='string'?args[0]:args[0]?.url;let c,a
  try{if(typeof u!=='string'||!u.startsWith(prefix)||args[1]?.method!=='POST'||typeof args[1].body!=='string')return deny('transport-shape');c=decodeURIComponent(u.slice(prefix.length));a=JSON.parse(args[1].body)}catch{return deny('transport-json')}
  const version=c==='plugin:app|version',read=c==='read_session_transcript',copy=c==='plugin:clipboard-manager|write_text'
  if(version){if(!canary||proofs>=2||!eq(a,{}))return deny('canary-shape');canary=false}
  else if(read){if(!readArmed||readSent!==0||!eq(a,{path:f.row.filePath}))return deny('read-shape');readArmed=false;readSent++}
  else if(copy){if(!copyArmed||gestures!==1||copySent!==0||!eq(a,{text:f.copy}))return deny('copy-shape');copyArmed=false;copySent++}
  else if(!allow(c,a))return deny('unadmitted-'+(/^[a-z_]{1,48}$/.test(c)?c:'route'))
  counts[c]=(counts[c]??0)+1;if(Object.values(counts).reduce((a,b)=>a+b,0)>300)return deny('ipc-count')
  pending++
  try{const response=await Reflect.apply(fetch0,this,args);if(version||read||copy){
   if(response?.headers?.get('Tauri-Response')!=='ok'||response.headers.get('content-type')?.split(';')[0]!=='application/json')bad('native-response-header')
   else {const v=await response.clone().json();if(version){if(v!=='0.11.10')bad('canary-result');else proofs++}else if(read){if(!body(v,f))bad('read-body');else readDone++}else if(v!==null)bad('copy-body');else copyDone++}
  }return response}catch(e){bad('native-dispatch');throw e}finally{pending--}
 }
 document.addEventListener('click',e=>{const target=e.target?.closest?.('.markdown-copy-button[aria-label="Copy output"]');if(!target)return
  if(!copyArmed||!e.isTrusted||!document.hasFocus()||target.disabled||target!==document.querySelector(f.copySelector)||gestures!==0)bad('copy-gesture');else gestures++
 },true)
 console.warn=warn;window.fetch=route
 const installed=()=>window.fetch===route&&console.warn===warn&&storage.setItem===set&&storage.removeItem===remove&&storage.clear===clear
 const ready=()=>installed()&&!fault&&pending===0&&!canary&&!readArmed&&!copyArmed&&readSent===readDone&&copySent===copyDone&&sameStorage()
 window.__bash615=Object.freeze({
  test(){if(!ready()||proofs>=2)return false;canary=true;api.invoke('plugin:app|version').catch(()=>bad('canary'));return true},
  armRead(){if(!ready()||proofs!==1||readSent!==0)return false;readArmed=true;return true},
  armCopy(){if(!ready()||proofs!==1||readDone!==1||copySent!==0||gestures!==0)return false;copyArmed=true;return true},
  get(){return {installed:installed(),fault,pending,proofs,readSent,readDone,copySent,copyDone,gestures,ready:ready(),storageUnchanged:sameStorage(),storageNoops,counts:{...counts}}}
 })
 return installed()
}

export function homeSurface615(f){
 const fail=reason=>({ok:false,reason}),title='OMP Desktop'
 if(f.windows?location.origin!=='http://tauri.localhost':location.protocol!=='tauri:'||location.hostname!=='localhost')return fail('origin')
 if(document.title!==title&&!document.title.endsWith(' — '+title))return fail('title')
 if(document.querySelector('.terminal-tab,.terminal-pane,.xterm,.transcript-panel,.workspace-settings'))return fail('wrong-surface')
 const active=document.querySelectorAll('button.project-item.is-active');if(active.length!==1||!active[0].title.split('\n').includes(f.row.cwd))return fail('project')
 const ready=document.querySelectorAll('.runtime-pill.is-ready'),opener=document.querySelectorAll('.workspace-continuation button[aria-label="Read history: Bash history fixture"]')
 if(ready.length!==1||opener.length!==1)return fail(ready.length!==1?'runtime-count':'opener-count')
 for(const [e,kind] of [[ready[0],'runtime'],[opener[0],'opener']]){
  if(!(e instanceof HTMLButtonElement)||!e.isConnected||e.disabled||e.closest('[inert]'))return fail(kind+'-disabled')
  for(let p=e;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||Number(s.opacity)!==1)return fail(kind+'-style')}
  const r=e.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;if(r.width<=0||r.height<=0||r.left<0||r.top<0||r.right>innerWidth||r.bottom>innerHeight)return fail(kind+'-bounds');if(!e.contains(document.elementFromPoint(x,y)))return fail(kind+'-hit')
 }
 return {ok:true,reason:null}
}
export function rowContract615(index,expected,label,partial,copyLabel){
 const rows=document.querySelectorAll('.transcript-panel article[data-virtual-index="'+index+'"]');if(rows.length!==1)return false
 const row=rows[0],pre=row.querySelector('pre.markdown-content.markdown-source'),marker=[...row.querySelectorAll('.transcript-entry-meta > span')],copies=row.querySelectorAll('.markdown-copy-button')
 return row.dataset.role==='bashExecution'&&row.dataset.category==='service'&&row.querySelector('.transcript-speaker strong')?.textContent===label&&pre?.textContent===expected.text&&pre.querySelectorAll('a,img,svg,button,input,iframe,object,embed,script,style,strong,em,b,code').length===0&&[...pre.children].every(e=>e.tagName==='MARK')&&marker.length===(expected.kind?1:0)&&(!expected.kind||marker[0].classList.contains('transcript-bash-output-partial')&&marker[0].textContent===partial)&&copies.length===1&&copies[0].getAttribute('aria-label')===copyLabel&&!copies[0].disabled&&!row.querySelector('.transcript-bookmark-button,.transcript-reference-pin,.transcript-excerpt-checkbox')
}
export function dialogueContract615(index,roleLabel){
 const row=document.querySelector('.transcript-panel article[data-virtual-index="'+index+'"]'),body=row?.querySelector('div.markdown-content')
 return !!row&&row.dataset.role==='user'&&row.dataset.category==='dialogue'&&row.querySelector('.transcript-speaker strong')?.textContent===roleLabel&&body?.querySelector('strong')?.textContent==='literal'&&body?.querySelector('a[href="https://example.invalid/a"]')?.textContent==='web'&&!row.querySelector('pre.markdown-source')
}

// Existing segmented filter controls use inset chrome and 9px stock labels.
// Admit their exact visible, hit-testable owner/text without making a new
// contrast claim about unchanged chrome. New shell text/marker/copy/find
// still use the strict character-contrast predicate above.
export function actionLabel615(css,label){
 const a=document.querySelectorAll(css);if(a.length!==1)return false;const e=a[0]
 if(!(e instanceof HTMLButtonElement)||e.disabled||!e.isConnected||e.innerText!==label||!document.hasFocus())return false
 const neutral=v=>typeof v!=='string'||v.trim()===''||v.trim()==='none'
 for(let p=e;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||Number(s.opacity)!==1||!neutral(s.clipPath)||!neutral(s.webkitClipPath)||!neutral(s.maskImage)||!neutral(s.webkitMaskImage)||!neutral(s.filter))return false}
 const s=getComputedStyle(e),fg=s.webkitTextFillColor||s.color;if(!fg||fg==='transparent'||/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(fg)||parseFloat(s.fontSize)<8)return false
 const r=e.getBoundingClientRect(),walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);let count=0
 for(let n=walker.nextNode();n;n=walker.nextNode()){if(!n.nodeValue.trim())continue;const range=document.createRange();range.selectNodeContents(n);const rects=[...range.getClientRects()].filter(b=>b.width>0&&b.height>0);if(!rects.length)return false;for(const b of rects){if(b.left<r.left-.5||b.right>r.right+.5||b.top<r.top-.5||b.bottom>r.bottom+.5||b.left<0||b.right>innerWidth||b.top<0||b.bottom>innerHeight||!e.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2)))return false;count++}}
 return count>0
}
export async function bash615({host,root,exe,receiver,record,fixture,bindOwned}){
 const E=s=>host.evaluate(s),Q=JSON.stringify,W=(tag,fn)=>until('bash-615-'+tag,fn,15000)
 const M='.transcript-panel',O='.workspace-continuation button[aria-label="Read history: Bash history fixture"]',Row=i=>M+' article[data-virtual-index="'+i+'"]',Shell=i=>Row(i)+'[data-role="bashExecution"]',copySelector=Shell(1)+' .markdown-copy-button[aria-label="Copy output"]',I=M+' input[aria-label="Search history"]',group=M+' .transcript-filter[aria-label="History contents"]',D=group+' button:nth-child(1)',A=group+' button:nth-child(2)'
 const labels={role:'Command output',partial:'Only part of the output was recorded inline',copy:'Copy output',dialogue:'User'}
 const f={windows,row:fixture.row,expected:fixture.expected,private:fixture.private,timestamp:fixture.timestamp,copy:copy615,copySelector}
 bringOwnedForeground(host,exe);await host.resize(1400,940)
 await W('home',async()=>{const v=await E('('+homeSurface615+')('+Q(f)+')');return v?.ok===true&&await E('document.hasFocus()')})
 await W('metadata',async()=>audit615(await readFile(fixture.audit,'utf8'))&&await E('('+startupSnapshot612+')().ready'))
 const baseline=await fixture.admitStartup();record(baseline.settingsCtimeChanged?'startup-settings-ctime-only':'startup-settings-unchanged')
 C(await E('('+admitAfterStartup612+')('+Q(f)+',('+startupSnapshot612+'),(x=>('+observe615+')(x,('+transcriptBody615+'))),(()=>('+homeSurface615+')('+Q(f)+').ok&&document.hasFocus()))'),'startup-arm')
 let phase;try{await W('startup-observer',async()=>{phase=await E('window.__bash615Startup?.phase');if(['startup-timeout','observer-false','snapshot-exception','observer-exception'].includes(phase))throw Error('bash-615-startup-'+phase);return phase==='installed'})}catch(e){record('startup-'+(phase??'unknown'));throw e}
 const read=()=>E('window.__bash615.get()'),state=async pred=>W('observer',async()=>{const v=await read();C(v?.installed&&!v.fault,'observer-'+(v?.fault??'unknown'));C(v.storageUnchanged,'storage-changed');return pred(v)?v:false})
 const canary=async n=>{C(await E('window.__bash615.test()'),'canary');await state(v=>v.ready&&v.proofs===n)}
 const frames=async()=>{await E('(()=>{window.__bash615Frames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__bash615Frames=2));return true})()');await W('frames',()=>E('window.__bash615Frames===2'))}
 const show=async sel=>{C(await E('(()=>{const a=document.querySelectorAll('+Q(sel)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});return true})()'),'show');await frames()}
 const click=async sel=>{await show(sel);C(await E('(()=>{const e=document.querySelector('+Q(sel)+'),r=e.getBoundingClientRect();return e.isConnected&&!e.disabled&&r.width>0&&r.height>0&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'),'click-owner');await host.click(sel)}
 const paint=async(sel,text,part)=>{await show(sel);let reason,count;try{await W('paint-'+part,async()=>{const r=await E('(()=>{const d={reason:null};return {ok:('+visibleControl+')('+Q(sel)+','+Q(text)+',d,('+viewportFixedBackdrop612+'),('+lineAuxiliary615+')),reason:d.reason,auxiliaryCount:d.auxiliaryCount}})()');reason=r?.reason;count=r?.auxiliaryCount;return r?.ok===true});C(Number.isInteger(count)&&count>=0&&count<=text.length,'auxiliary-count');if(count){C(/^output-[0124]$/.test(part),'auxiliary-owner');record('paint-line-auxiliary-'+part+'-'+count)}}catch(e){record('paint-refused-'+part+'-'+(/^[a-z-]{1,60}$/.test(reason??'')?reason:'unknown'));throw e}}
 const mode=async(sel,text,other)=>{await show(sel);C(await E('('+actionLabel615+')('+Q(sel)+','+Q(text)+')'),'mode-visible-label');C(await E('document.querySelector('+Q(sel)+')?.getAttribute("aria-pressed")!=="true"&&document.querySelector('+Q(other)+')?.getAttribute("aria-pressed")==="true"'),'mode-before');await click(sel);await W('mode',()=>E('document.querySelector('+Q(sel)+')?.getAttribute("aria-pressed")==="true"&&document.querySelector('+Q(other)+')?.getAttribute("aria-pressed")==="false"'))}
 const hidden=()=>E('(()=>{const m=document.querySelector('+Q(M)+');return !!m&&'+Q(private615)+'.every(v=>!m.textContent.includes(v))})()')
 const dialogue=async i=>{await show(Row(i)+' .markdown-content');await W('dialogue',()=>E('('+dialogueContract615+')('+i+','+Q(labels.dialogue)+')'));await paint(Row(i)+' .markdown-content strong','literal','dialogue-markdown');await paint(Row(i)+' .markdown-content a[href="https://example.invalid/a"]','web','dialogue-link');C(await hidden(),'private-dom')}
 const dialogueOnly=async()=>{await W('dialogue-only',()=>E('document.querySelectorAll('+Q(M+' article.transcript-entry')+').length===1&&!document.querySelector('+Q(M+' article[data-role="bashExecution"]')+')'));await dialogue(0)}
 await canary(1);record('observer-canary-one');C(await E('window.__bash615.armRead()'),'read-arm');await click(O)
 await state(v=>v.ready&&v.readDone===1&&v.readSent===1)
 await W('reader',()=>E('(()=>{const p=document.querySelector('+Q(M)+');return !!p&&p.getAttribute("role")==="dialog"&&p.getAttribute("aria-modal")==="true"&&p.querySelector("#transcript-title")?.textContent==='+Q(f.row.title)+'&&p.querySelector(".transcript-header small")?.textContent==='+Q(f.row.filePath)+'&&p.querySelector('+Q('.transcript-filter[aria-label="History contents"] button:nth-child(1)')+')?.getAttribute("aria-pressed")==="true"&&!document.querySelector(".terminal-tab,.xterm")})()'))
 await paint(M+' #transcript-title',f.row.title,'reader-title');record('actual-rust-one-transcript')
 await dialogueOnly();record('dialogue-unchanged-service-hidden')
 await mode(A,'Dialogue + service',D)
 for(const i of [0,1,2,4]){
  const r=expected615[i],row=Shell(i);await show(row+' pre.markdown-source');await W('row-'+i,()=>E('('+rowContract615+')('+[i,r,labels.role,labels.partial,labels.copy].map(Q).join(',')+')'))
  await paint(row+' .transcript-speaker strong',labels.role,'role-'+i);await paint(row+' pre.markdown-source',r.text,'output-'+i)
  if(r.kind)await paint(row+' .transcript-entry-meta > span.transcript-bash-output-partial',labels.partial,'partial-'+i)
  await paint(row+' .markdown-copy-button[aria-label="Copy output"]',labels.copy,'copy-'+i)
 }
 await dialogue(3);C(await hidden(),'private-dom');C(await E('document.querySelectorAll('+Q(M+' button[aria-label="Previous match"]')+').length===1&&document.querySelector('+Q(M+' button[aria-label="Previous match"]')+').disabled&&document.querySelector('+Q(M+' button[aria-label="Next match"]')+').disabled'),'empty-search-disabled');record('four-literal-rows-two-partial-markers')
 await click(I);C(await E('document.activeElement===document.querySelector('+Q(I)+')'),'find-focus');await host.text(query615)
 await W('find-current',()=>E('(()=>{const marks=document.querySelectorAll('+Q(M+' mark.is-current')+'),m=document.querySelector('+Q(Shell(1)+' pre.markdown-source mark.is-current')+');return marks.length===1&&marks[0]===m&&m?.textContent==='+Q(query615)+'&&document.querySelector('+Q(M+' [role="status"][aria-label="Matches"]')+')?.textContent==="1 / 1"&&!document.querySelector('+Q(M+' button[aria-label="Next match"]')+').disabled})()'))
 await paint(Shell(1)+' pre.markdown-source mark.is-current',query615,'current-match');await paint(M+' [role="status"][aria-label="Matches"]','1 / 1','match-count');C(await hidden(),'private-dom');await state(v=>v.ready&&v.readDone===1&&v.copySent===0);record('exact-literal-find-current')
 await bindOwned(1)
 // The actual engine-computed accessible name is meaningful on the one Copy
 // output button, not a purported platform screen-reader tree for an article.
 await paint(copySelector,labels.copy,'copy-target');const ax=await host.axName(copySelector);C(!ax?.unsupported,'ax-unsupported');C(ax?.role==='button','ax-role');C(ax?.name?.trim().replace(/\s+/gu,' ')===labels.copy,'ax-name')
 const clipboard=await ownedClipboard615(copy615);let primary,receipt,cleaned=false
 try{await clipboard.seed();record('owned-clipboard-sentinel');C(await E('window.__bash615.armCopy()'),'copy-arm');await click(copySelector);await state(v=>v.ready&&v.copyDone===1&&v.copySent===1&&v.gestures===1);await W('copy-status',()=>E('document.querySelector('+Q(copySelector+' [role="status"]')+')?.textContent==="Copied"'));receipt=await clipboard.verify();record('exact-native-clipboard')}
 catch(e){primary=e;throw e}finally{try{cleaned=await clipboard.cleanup()}catch(e){if(primary)primary.cleanupFailed=true;else throw e}}
 C(cleaned,'clipboard-cleanup');record('owned-clipboard-restored-cleared')
 await mode(D,'Dialogue only',A);await dialogueOnly();await W('hidden-search',()=>E('document.querySelector('+Q(I)+')?.value==='+Q(query615)+'&&document.querySelector('+Q(M+' [role="status"][aria-label="Matches"]')+')?.textContent==="0 / 0"&&document.querySelector('+Q(M+' button[aria-label="Previous match"]')+').disabled&&document.querySelector('+Q(M+' button[aria-label="Next match"]')+').disabled&&!document.querySelector('+Q(M+' mark.is-current')+')'));record('dialogue-only-zero-literal-matches');await click(M+' .transcript-search-field button[aria-label="Clear"]');await W('search-cleared',()=>E('document.querySelector('+Q(I)+')?.value===""'));await dialogueOnly();await host.key('Escape');await W('reader-closed',()=>E('!document.querySelector('+Q(M)+')&&!document.querySelector(".terminal-tab,.xterm")'))
 await canary(2);await state(v=>v.ready&&v.proofs===2&&v.readDone===1&&v.copyDone===1&&v.gestures===1);await fixture.verify();C(!(await ownedReceiverPids(host.pid,receiver)).length,'receiver-survived');await bindOwned(2);const last=await state(v=>v.ready&&v.proofs===2&&v.readDone===1&&v.copyDone===1&&v.gestures===1);C(last.counts.read_session_transcript===1&&last.counts['plugin:clipboard-manager|write_text']===1&&last.counts['plugin:app|version']===2,'final-route');record('raw-fixtures-and-storage-unchanged')
 return {status:'passed',actualRustTranscript:true,readCount:1,literalRows:4,partialMarkers:2,excludedRecords:20,ordinaryDialogue:true,findCurrent:true,copyOnce:true,clipboard:receipt,clipboardRestoredCleared:cleaned,copyEngineName:labels.copy,engineAccessibility:windows?'webview2-cdp-engine':'webkit-webdriver-computed-label',platformScreenReaderTree:false,rawHistorySidecarAndSettingsBytesUnchanged:true,startupSettingsCtimeChanged:baseline.settingsCtimeChanged,sidecarExtraction:false,sidecarFilesystemTrace:false,storageUnchanged:last.storageUnchanged,metadataReads:baseline.counts,observedIpc:last.counts,actualPtys:0,officialCli:false,provider:false,installer:false}
}
