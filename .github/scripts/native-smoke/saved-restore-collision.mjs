import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { appendFile, lstat, mkdir, readlink, open, readFile, readdir, realpath, rename, utimes, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ps, requireThat, until, windows } from './host.mjs'

export const product592 = '9a537d902163c7bb400a4cf9fe657408c75aea3e'
export const tree592 = 'b3617a59988d8dfad23fae9cf15bdd5799ef363b'
export const witness592 = 'dot/proof-saved-restore-collision-native-r4'
const model = 'fixture/ReasonCase'
const q = css => `document.querySelector(${JSON.stringify(css)})`
const origin = windows ? "location.origin === 'http://tauri.localhost'" :
  "location.protocol === 'tauri:' && location.hostname === 'localhost'"
const appTitle = "(document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop'))"
const literal = value => "'" + value.replaceAll("'", "''") + "'"

export function refresh592Metadata(read, agent) {
  const path = value => windows ? normalize(value).toLowerCase() : normalize(value)
  const catalog = text => {
    const models = JSON.parse(text).models
    return Array.isArray(models) && models.length === 1 && models[0].provider === 'fixture' &&
      models[0].id === 'ReasonCase' && models[0].kind === 'chat' && models[0].reasoning === true &&
      Array.isArray(models[0].thinking) && models[0].thinking.join(',') === 'medium,high'
  }
  const checks = [
    ['version', ['--version'], text => text === '19.8.14'],
    ['agentPath', ['config','path'], text => isAbsolute(text) && path(text) === path(agent)],
    ['configJson', ['config','list','--json'], text => JSON.parse(text).modelRoles.default === model + ':medium'],
    ['configText', ['config','list'], text => text === 'modelRoles = ' + model + ':medium'],
    ['catalogList', ['models','--json','--kind','all'], catalog],
    ['catalogRefresh', ['models','refresh','--json','--kind','all'], catalog],
    ['usage', ['usage','--json'], text => text === '{}'],
    ['update', ['update','--check'], text => text === 'Fixture updates disabled'],
  ]
  return Object.fromEntries(checks.map(([name, args, valid]) => {
    let output
    try { output = read(args).trim() } catch { return [name, 'command-failed'] }
    try { return [name, valid(output) ? 'ok' : 'invalid-response'] }
    catch { return [name, 'invalid-response'] }
  }))
}

// Windows discovery may preserve different case/separator spelling than Node.
// This is comparison only; the receiver independently requires canonical paths.
function comparablePath(path, onWindows) {
  return typeof path !== 'string' ? null : onWindows ? path.replaceAll(String.fromCharCode(92), '/').toLowerCase() : path
}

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
const info=path=>lstat(path,{bigint:true})
const stamp=(s,c=true)=>[s.dev,s.ino,s.size,s.mtimeNs,...(c?[s.ctimeNs]:[])].join(':')
const fileStamp=async(path,c=true)=>stamp(await info(path),c)
const check=(condition,code)=>requireThat(condition,'refresh-592-'+code)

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
      throw new Error('refresh-592-foreground')
    }
  }
}
// An ordinary viewport-fixed chooser escapes the overflow clips of its
// scrollable DOM ancestors. Admit this one boundary only when the exact
// full-viewport fixed backdrop and the absence of alternative fixed
// containing-block triggers are positively observed. Do not ignore clip,
// mask, opacity, hit testing, or actual viewport bounds.
export function viewportFixedBackdrop612(owner){
 const boundary=owner?.closest('.settings-backdrop.saved-work-chooser-backdrop')
 if(!boundary||document.querySelectorAll('.settings-backdrop.saved-work-chooser-backdrop').length!==1||
    !boundary.isConnected||!boundary.contains(owner)||!boundary.querySelector('.saved-work-chooser')?.contains(owner))return null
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


export function visibleControl(css,expected,focus=false,diagnostic=null,viewportBoundary=null,disabledTitle=false){
 const fail=reason=>{if(diagnostic&&diagnostic.reason===null)diagnostic.reason=reason;return false}
 const absent=reason=>{fail(reason);return null}
 const visible=e=>{if(!e||!e.getClientRects().length)return fail('owner-no-rect');for(let p=e;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||!(Number(s.opacity)>0))return fail('owner-ancestor-style')}const r=e.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;return r.width>0&&r.height>0&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&e.contains(document.elementFromPoint(x,y))||fail('owner-center-hit')}
 const nontransparent=c=>typeof c==='string'&&c!==''&&c!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(c)&&!/\/\s*0(?:\.0+)?%?\s*\)/.test(c)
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
    if(viewport&&!(boundary&&v!==boundary&&v.contains(boundary))){const clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x),x=v===within||clipped(st.overflowX),y=v===within||clipped(st.overflowY)
     if(x||y){const b=v.getBoundingClientRect(),l=b.left+v.clientLeft,t=b.top+v.clientTop;if(x){clip.left=Math.max(clip.left,l);clip.right=Math.min(clip.right,l+v.clientWidth)}if(y){clip.top=Math.max(clip.top,t);clip.bottom=Math.min(clip.bottom,t+v.clientHeight)}}
    }
   }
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
 const background=(hit,px,py,disabledOwner=null)=>{
  const layers=[];let sawDisabledOwner=false
  for(let p=hit;p;p=p.parentElement){
   const s=getComputedStyle(p),c=cssColor(s.backgroundColor)
   if(!c)return absent('background-color-format')
   if(s.backgroundImage!=='none')return absent('background-image')
   if(s.backgroundBlendMode!=='normal'||s.mixBlendMode!=='normal')return absent('background-blend')
   if(Number(s.opacity)!==(p===disabledOwner?.button?disabledOwner.opacity:1))return absent('background-opacity')
   if(p===disabledOwner?.button){sawDisabledOwner=true;if(c[3]!==1)return absent('disabled-background-opaque')}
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
  if(disabledOwner&&!sawDisabledOwner)return absent('disabled-background-group')
  if(!layers.length||layers.at(-1)[3]!==1)return absent('background-no-opaque-layer')
  let color=layers.pop().slice(0,3)
  while(layers.length){const c=layers.pop();color=color.map((x,i)=>c[i]*c[3]+x*(1-c[3]))}
  return color
 }
 // The native keyboard ring must be painted against its actual surrounding background.
 const outline=e=>{
  const boundary=typeof viewportBoundary==='function'?viewportBoundary(e):null
  const none={style:false,width:false,offset:false,color:false,bounds:false,sides:false,contrast:false}
  if(!e||!e.isConnected)return none
  const s=getComputedStyle(e),b=e.getBoundingClientRect(),width=parseFloat(s.outlineWidth),offset=parseFloat(s.outlineOffset),extent=width+offset
  const style=s.outlineStyle==='solid',two=width===2,off=offset===2
  // The isolated app uses the stock dark theme; never infer a ring from color alone.
  const col=s.outlineColor.replace(/\s+/g,'').toLowerCase(),accent=s.getPropertyValue('--accent').trim().toLowerCase()
  const fg=cssColor(s.outlineColor),color=nontransparent(s.outlineColor)&&!!fg&&fg[0]===185&&fg[1]===242&&fg[2]===124&&fg[3]===1&&accent==='#b9f27c'&&['rgb(185,242,124)','rgba(185,242,124,1)'].includes(col)
  let finite=[b.left,b.right,b.top,b.bottom,b.width,b.height,extent].every(Number.isFinite)&&b.width>0&&b.height>0&&extent>0
  const clip={left:0,right:innerWidth,top:0,bottom:innerHeight},clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x)
  let ordinaryClip=true
  for(let v=e;v;v=v.parentElement){
   const st=getComputedStyle(v)
   // A clip-path can hide the whole outside stroke while all hit samples
   // return an ancestor. The stock opener route uses no such clipping.
   if([st.clipPath,st.webkitClipPath,st.maskImage,st.webkitMaskImage,st.filter].some(x=>typeof x==='string'&&x.trim()!==''&&x.trim()!=='none')||Number(st.opacity)!==1)ordinaryClip=false
   if(v===e||(boundary&&v!==boundary&&v.contains(boundary)))continue
   const x=clipped(st.overflowX),y=clipped(st.overflowY)
   if(x||y){const r=v.getBoundingClientRect(),l=r.left+v.clientLeft,t=r.top+v.clientTop;if(x){clip.left=Math.max(clip.left,l);clip.right=Math.min(clip.right,l+v.clientWidth)}if(y){clip.top=Math.max(clip.top,t);clip.bottom=Math.min(clip.bottom,t+v.clientHeight)}}
  }
  const bounds=finite&&ordinaryClip&&b.left-extent>=clip.left-1&&b.right+extent<=clip.right+1&&b.top-extent>=clip.top-1&&b.bottom+extent<=clip.bottom+1
  // The actual nontransparent computed stroke must have unoccluded middle
  // samples on all four sides. Hit-test cannot prove raster pixels; it rejects
  // a covered or out-of-viewport side rather than equating a CSS rule with ink.
  const delta=offset+width/2,x=(b.left+b.right)/2,y=(b.top+b.bottom)/2
  let contrast=finite&&color&&delta>0&&s.boxShadow==='none'&&s.mixBlendMode==='normal'
  const sides=finite&&delta>0&&[[x,b.top-delta],[x,b.bottom+delta],[b.left-delta,y],[b.right+delta,y]].every(([px,py])=>{
   if(px<clip.left||px>=clip.right||py<clip.top||py>=clip.bottom){contrast=false;return false}
   const hit=document.elementFromPoint(px,py)
   if(!hit||!(hit===e||e.contains(hit)||hit.contains(e))){contrast=false;return false}
   // All stock samples are outside the control. Only its actual containing
   // background may establish contrast; never substitute an unrelated hit.
   const bg=hit!==e&&hit.contains(e)?background(hit,px,py):null,a=fg?luminance(fg):0,z=bg?luminance(bg):0
   if(!bg||!fg||(Math.max(a,z)+.05)/(Math.min(a,z)+.05)<3)contrast=false
   return true
  })
  return {style,width:two,offset:off,color,bounds,sides,contrast}
 }
 const ds=[...document.querySelectorAll(css)]
 if(ds.length!==1)return fail('selector-count')
 if(!document.hasFocus())return fail('document-focus')
 if(document.fonts.status!=='loaded')return fail('fonts-pending')
 const e=ds[0];if(!visible(e)||!e.isConnected)return fail('owner-not-connected')
 // Only the exact stock unavailable title is intentionally inside a native
 // disabled control (App.css button:disabled opacity .48). Establish that
 // structure positively; neither enabled paths nor other labels get this
 // exception. The disabled group has an opaque button background and exactly
 // one known opacity, so both ink and background can be composited over the
 // actual containing background. The 3:1 floor is a disabled-legibility guard,
 // not a WCAG enabled-text pass; ordinary enabled text remains >=4.5:1.
 let disabledOwner=null
 if(disabledTitle){
  const copy=e.parentElement,button=copy?.parentElement,row=button?.parentElement
  if(focus||expected!=='The session history is unavailable or has changed.'||e.tagName!=='STRONG'||e.getAttribute('title')!==expected||e.textContent!==expected||
    !copy?.matches('span.recent-copy')||copy.children.length!==1||copy.firstElementChild!==e||
    !(button instanceof HTMLButtonElement)||!button.matches('button.button.secondary.saved-work-tabs-resume[disabled]:disabled')||!button.disabled||button.getAttribute('type')!=='button'||button.hasAttribute('aria-label')||
    !row?.matches('.saved-work-tabs-list li.recent-session')||row.querySelectorAll('.saved-work-tabs-resume').length!==1||row.querySelector('.saved-work-tabs-resume')!==button||row.querySelector('small,bdi'))return fail('disabled-title-owner')
  if(Number(getComputedStyle(button).opacity)!==.48)return fail('disabled-title-stock-opacity')
  disabledOwner={button,opacity:.48}
 }
 if(expected!==null){
   if(e.innerText!==expected)return fail('label-text')
   if(!glyph(e,true))return fail('glyph')
   const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
   for(let n=walker.nextNode();n;n=walker.nextNode()){
     if(!n.nodeValue.trim())continue;const p=n.parentElement,s=getComputedStyle(p),fg=cssColor(s.webkitTextFillColor||s.color)
     if(!fg||fg[3]!==1)return fail('actual-ink-format-or-alpha')
     if(!(parseFloat(s.fontSize)>=10))return fail('actual-font-size')
     for(let v=p;v;v=v.parentElement){
       const cs=getComputedStyle(v)
       if(Number(cs.opacity)!==(v===disabledOwner?.button?disabledOwner.opacity:1))return fail('actual-ancestor-opacity')
       for(const [member,value] of [['filter',cs.filter],['mask-image',cs.maskImage],['webkit-mask-image',cs.webkitMaskImage],['clip-path',cs.clipPath],['webkit-clip-path',cs.webkitClipPath]])if(!noEffect(value))return fail('actual-ancestor-'+member)
       if(cs.mixBlendMode!=='normal')return fail('actual-ancestor-mix-blend-mode')
     }
     const range=document.createRange();let offs=0
     if(typeof Intl.Segmenter!=='function')return fail('grapheme-support');for(const {segment:ch} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(n.nodeValue)){const at=offs;offs+=ch.length;if(!ch.trim())continue
       range.setStart(n,at);range.setEnd(n,offs);const rects=[...range.getClientRects()]
       if(!rects.length)return fail('actual-char-range')
       for(const r of rects){const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,hit=document.elementFromPoint(x,y)
         if(r.width<1||r.height<8)return fail('actual-char-size')
         if(r.left<0||r.right>innerWidth||r.top<0||r.bottom>innerHeight)return fail('actual-char-viewport')
         if(!hit||!p.contains(hit))return fail('actual-char-hit')
         let ink=fg,bg=background(hit,x,y,disabledOwner);if(!bg)return fail('actual-background')
         if(disabledOwner){
           const outer=background(disabledOwner.button.parentElement,x,y);if(!outer)return fail('disabled-outer-background')
           const blend=inside=>inside.slice(0,3).map((value,i)=>value*disabledOwner.opacity+outer[i]*(1-disabledOwner.opacity))
           ink=blend(fg);bg=blend(bg)
         }
         const a=luminance(ink),b=luminance(bg)
         if((Math.max(a,b)+.05)/(Math.min(a,b)+.05)<(disabledOwner?3:4.5))return fail(disabledOwner?'disabled-composited-contrast':'actual-contrast')
       }
     }
   }
 }
 if(!focus)return true
 if(document.activeElement!==e||!e.matches(':focus-visible'))return fail('focus-target')
 const ring=outline(e);if(!Object.values(ring).every(Boolean))return fail('outline-'+Object.keys(ring).find(k=>!ring[k]))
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
 if(window.__sw613Startup||window.__sw613)return false
 const state={phase:'waiting',frames:0,sample:null}
 window.__sw613Startup=state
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

function windowsGenerations(paths){
 check(windows&&paths.length===5&&paths.every((p,i)=>isAbsolute(p)&&p.endsWith(names613[i])),'generation-paths')
 const result=ps("Add-Type -TypeDefinition @'\n"+String.raw`using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class SavedWorkFiles612 {
 [StructLayout(LayoutKind.Sequential)] struct FT {public uint low,high;}
 [StructLayout(LayoutKind.Sequential)] struct Info { public uint attr; public FT birth,access,write; public uint volume,highSize,lowSize,links,high,low; }
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info v);
 public static string Generation(string p){using(var f=new FileStream(p,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)){Info v;
  if(!GetFileInformationByHandle(f.SafeFileHandle,out v)||(v.attr & 0x410)!=0||v.links!=1)throw new IOException("fixture");
  ulong file=((ulong)v.high<<32)|v.low, born=((ulong)v.birth.high<<32)|v.birth.low;
  if(file==0||born==0)throw new IOException("generation");return "windows:"+v.volume+":"+file+":"+born;
 }}
}`+"\n'@\n"+paths.map(p=>'[SavedWorkFiles612]::Generation('+literal(p)+')').join('\n'))
 const stamps=result.split(/\r?\n/);check(stamps.length===5&&stamps.every(s=>/^windows:\d+:[1-9]\d*:[1-9]\d*$/.test(s)),'os-generation');return stamps
}


export const names613=['résumé note.jsonl','re\u0301sume\u0301  note.jsonl','stale.jsonl','unique.jsonl','hidden.jsonl']
export const raw613=rows=>JSON.stringify(rows.map(r=>({id:r.id,filePath:r.filePath,cwd:r.cwd,createdAt:r.createdAt,fileStamp:r.savedStamp})))
export async function seedRefresh592(workspace,dir,settings,receiver){
 const hidden=join(dirname(workspace),'hidden');await mkdir(hidden)
 const cfg={ompExecutable:receiver,sessionRoot:dir,recentWorkspaces:[workspace,hidden],favoriteWorkspaces:[],lastWorkspace:workspace,workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[hidden],sessionTitlePins:{},
 primaryProviderPins:[],proxyProviders:[],railMode:'expanded',desktopTheme:'dark',desktopUpdatePrereleases:false,completedAnswersExpandFill:false,language:'en',appFontFamily:'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',appFontSize:16,
 terminalFontFamily:'"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, monospace',terminalFontSize:14,providerEnvKeys:[]}
 const cfgBytes=Buffer.from(JSON.stringify(cfg,null,2));await writeFile(settings,cfgBytes,{flag:'wx'})
 const titles=['Résumé note','Re\u0301sume\u0301  note','Résumé note','Unique note','PRIVATE HIDDEN FIXTURE']
 const keys=['a','b','s','u','h'],rows=[]
 for(let i=0;i<5;i++){
  const id=randomUUID(),key=keys[i],cwd=i===4?hidden:workspace,filePath=join(dir,names613[i]),title=titles[i],ms=Date.UTC(2026,1,16,12)-i*60000,createdAt=new Date(ms).toISOString()
  const bytes=Buffer.from(JSON.stringify({type:'session',version:3,id,timestamp:createdAt,cwd,title,titleSource:'user'})+'\n'+JSON.stringify({type:'message',id:'msg-'+key,parentId:null,timestamp:createdAt,message:{role:'user',timestamp:ms,content:[{type:'text',text:'Fixture '+key}]}})+'\n')
  await writeFile(filePath,bytes,{flag:'wx',mode:0o600});await utimes(filePath,ms/1000,ms/1000)
  rows.push({key,id,cwd,filePath,createdAt,title,ms,bytes})
 }
 const generations=async()=>{if(windows)return windowsGenerations(rows.map(r=>r.filePath))
  return Promise.all(rows.map(async r=>{const s=await info(r.filePath);check(s.isFile()&&s.nlink===1n&&s.ino>0n&&s.birthtimeNs>0n,'os-generation');return ['unix',s.dev,s.ino,s.birthtimeNs].join(':')}))}
 const before=await generations();for(let i=0;i<5;i++)rows[i].savedStamp=before[i]
 // Prelaunch stale generation: write identical bytes to a distinct file and
 // replace only the synthetic journal, preserving header/timestamp/size.
 const stale=rows[2],tmp=join(dir,'replacement.fixture')
 await writeFile(tmp,stale.bytes,{flag:'wx',mode:0o600});await utimes(tmp,stale.ms/1000,stale.ms/1000);await rename(tmp,stale.filePath)
 const after=await generations();check(after[2]!==before[2]&&before.every((v,i)=>i===2||v===after[i]),'stale-generation')
 const lockA=rows[0].filePath+'.omp-desktop.lock',staleLock=Buffer.from('synthetic stale lease metadata: no held OS lock\n')
 await writeFile(lockA,staleLock,{flag:'wx',mode:0o600})
 for(const r of rows)r.diskStamp=await fileStamp(r.filePath)
 const lockStamp=await fileStamp(lockA,false)
 check(new Set(rows.map(r=>r.id)).size===5&&rows[0].filePath!==rows[1].filePath&&rows[0].filePath.normalize('NFC').replace(/\s+/gu,' ')===rows[1].filePath.normalize('NFC').replace(/\s+/gu,' '),'fixture-collision')
 const verify=async(active=false)=>{
  const entries=await readdir(dir,{withFileTypes:true}),expected=[...names613,names613[0]+'.omp-desktop.lock',...(active?[names613[1]+'.omp-desktop.lock']:[])].sort()
  check(entries.every(e=>e.isFile())&&equal(entries.map(e=>e.name).sort(),expected),'history-entries')
  for(const r of rows){check((await readFile(r.filePath)).equals(r.bytes)&&await fileStamp(r.filePath)===r.diskStamp,'history-changed')}
  check((await readFile(lockA)).equals(staleLock)&&await fileStamp(lockA,false)===lockStamp,'stale-lock-changed')
  if(active){const p=rows[1].filePath+'.omp-desktop.lock',s=await info(p);check(s.isFile()&&s.size>0n,'active-lease');return stamp(s)}
 }
 return {workspace,hidden,dir,settings,cfg,cfgBytes,rows,verify}
}


// Forward only the exact admitted synthetic IPC, inspect native responses
// via clones, never synthesize success or touch actual user profile data.
export function observe613(f){
 const api=window.__TAURI_INTERNALS__,fetch0=window.fetch,warn0=console.warn,ls=localStorage,p=Storage.prototype,k='omp-desktop:saved-work-tabs-v2',set=p.setItem,rm=p.removeItem,cl=p.clear,get=p.getItem
 if(window.__sw613||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||typeof fetch0!=='function'||ls.getItem(k)!==f.raw)return false
 const uri=api.convertFileSrc('sw613','ipc');if(!uri.endsWith('/sw613'))return false;const prefix=uri.slice(0,-5)
 const norm=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(norm):Object.fromEntries(Object.keys(v).sort().map(k=>[k,norm(v[k])]))
 const eq=(x,y)=>JSON.stringify(norm(x))===JSON.stringify(norm(y)),keys=(x,s)=>x&&eq(Object.keys(x).sort(),s.split(' ').sort())
 const eqp=(x,y)=>typeof x==='string'&&typeof y==='string'&&(f.windows?x.replaceAll('\\','/').toLowerCase()===y.replaceAll('\\','/').toLowerCase():x===y)
 const choices=f.rows,byKey=key=>choices.find(r=>r.key===key),actions=f.phase===1?['cancel','stale','remove']:['open','focus']
 let fault=null,armed=null,pending=0,background=0,proofs=0,canary=false,dialog=0,dialogExpected=false,dialogDone=false,removed=0,started=null,attach=0,reads=0,focus=0
 const trace=[],gestures=[]
 const bad=c=>{fault??=c},deny=c=>{bad(c);return new Promise(()=>{})},raw=()=>Reflect.apply(get,ls,[k])
 const setter=function(...a){
  if(a[0]===k){if(this!==ls||f.phase!==1||armed!=='remove'||removed!==0||gestures.at(-1)!=='remove'||raw()!==f.raw||a[1]!==f.remaining){bad('storage-set');throw Error('refused storage')}armed=null;removed++}
  return Reflect.apply(set,this,a)
 }
 const remover=function(...a){if(a[0]===k){bad('storage-remove');throw Error('refused storage')}return Reflect.apply(rm,this,a)}
 const clearer=function(){bad('storage-clear');throw Error('refused storage')}
 const warn=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad('protocol-fallback');return Reflect.apply(warn0,this,a)}
 const allowedEvent=ev=>started&&(ev==='pty-exit'||ev==='pty-output:'+started.terminalId)
 const allowed=(cmd,a)=>{
  if(cmd==='plugin:event|listen')return !!allowedEvent(a.event)&&Number.isSafeInteger(a.handler)&&a.handler>=0&&keys(a,'event target handler')&&eq(a.target,{kind:'Any'})
  if(cmd==='plugin:event|unlisten')return !!allowedEvent(a.event)&&Number.isSafeInteger(a.eventId)&&keys(a,'event eventId')
  if(cmd==='plugin:window|is_focused')return eq(a,{label:'main'})
  if(cmd==='plugin:window|set_progress_bar')return eq(a,{label:'main',value:{status:'none'}})
  if(['desktop_update_status','check_omp_update','load_omp_config'].includes(cmd))return eq(a,{})
  if(cmd==='sample_resource_health')return keys(a,'workspacePath')&&(a.workspacePath===null||eqp(a.workspacePath,byKey('a').cwd))
  if(cmd==='read_project_launch_declaration')return keys(a,'path workspaceKey')&&eqp(a.path,byKey('a').cwd)&&eqp(a.workspaceKey,byKey('a').cwd)
  if(cmd==='read_project_git_checkout')return keys(a,'workspacePath')&&eqp(a.workspacePath,byKey('a').cwd)
  if(cmd==='read_session_answers'){if(!started||reads>=3||!eq(a,{path:byKey('b').filePath}))return false;reads++;return true}
  if(cmd==='resize_terminal')return !!started&&keys(a,'terminalId cols rows')&&a.terminalId===started.terminalId&&[a.cols,a.rows].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=1000)
  if(cmd==='attach_terminal'){const v=a.request;if(!started||attach||!keys(a,'request')||!keys(v,'terminalId attachmentId generation afterSeq')||v.terminalId!==started.terminalId||v.generation!==null||v.afterSeq!==null||typeof v.attachmentId!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(v.attachmentId))return false;attach++;return true}
  return false
 }
 const route=async function(...args){
  const u=typeof args[0]==='string'?args[0]:args[0]?.url
  let c,a;try{if(typeof u!=='string'||!u.startsWith(prefix)||args[1]?.method!=='POST'||typeof args[1].body!=='string')return deny('transport-shape');c=decodeURIComponent(u.slice(prefix.length));a=JSON.parse(args[1].body)}catch{return deny('transport-json')}
  let rule=null,want='ok'
  if(c==='start_terminal'){
   const action=armed,key={cancel:'a',stale:'s',open:'b'}[action],r=byKey(key)
   if(!r||gestures.at(-1)!==action||started||trace.some(t=>t.action===action)||!eq(a,{request:{cwd:r.cwd,resumePath:r.filePath,cols:120,rows:36,args:null,forceSessionLease:false,resumeIdentity:{id:r.id,cwd:r.cwd,createdAt:r.createdAt,fileStamp:r.savedStamp}}}))return deny('launch-shape')
   armed=null;const op={action,result:null};trace.push(op)
   if(action==='open'){rule=v=>{if(!v||!/^terminal-[1-9]\d*-\d+$/.test(v.terminalId)||!eqp(v.cwd,r.cwd)||!Number.isSafeInteger(v.processId)||v.processId<1)return bad('launch-result');started={terminalId:v.terminalId,pid:v.processId};op.result='started'}}
   else{want='error';rule=v=>{
     const code=action==='cancel'?'session_lease_stale':'reopen_session_unavailable'
     if(v?.code!==code)return bad('launch-error')
     if(action==='cancel'){let detail;try{detail=JSON.parse(v.details)}catch{return bad('lease-detail')};if(detail?.metadataState!=='corrupt'||detail.ownerPid!==null||!eqp(String(detail.sessionPath).replace(/^\\\\\?\\/,'').replace(/^\\\\\?\\UNC\\/,'\\\\'),r.filePath))return bad('lease-detail');dialogExpected=true}
     op.result=code
   }}
  }else if(c==='plugin:dialog|message'){
   if(!dialogExpected||dialog!==0||f.phase!==1||!eq(a,{title:'Recover session ownership',message:'No active OS lock exists, but previous owner metadata remains (owner unknown). Move the metadata to a private quarantine and resume the session?',kind:'warning',buttons:'OkCancel'}))return deny('dialog-shape')
   dialogExpected=false;dialog++;rule=v=>{if(v!=='Cancel')bad('dialog-result');else dialogDone=true}
  }else if(c==='plugin:app|version'){
   if(!canary||!eq(a,{}))return deny('canary-shape');canary=false;rule=v=>{if(v!=='0.11.10')bad('canary-result');else proofs++}
  }else if(background++>800||!allowed(c,a))return deny('unadmitted-'+(typeof c==='string'&&/^[a-z_]{1,48}$/.test(c)?c:'route'))
  pending++
  try{
   const reply=await Reflect.apply(fetch0,this,args)
   if(reply?.headers?.get('Tauri-Response')!==want)bad('native-ack')
   else if(rule){if(reply.headers.get('content-type')?.split(';')[0]!=='application/json')bad('native-type');else rule(await reply.clone().json())}
   return reply
  }catch(e){bad('native-dispatch');throw e}finally{pending--}
 }
 console.warn=warn;window.fetch=route;p.setItem=setter;p.removeItem=remover;p.clear=clearer
 const installed=()=>window.fetch===route&&console.warn===warn&&p.setItem===setter&&p.removeItem===remover&&p.clear===clearer&&p.getItem===get
 document.addEventListener('click',e=>{
  const b=e.target.closest?.('.saved-work-tabs-resume,.saved-work-tabs-remove');if(!b)return
  const i=[...document.querySelectorAll('.saved-work-tabs-list li')].indexOf(b.closest('li')),key=choices[i]?.key
  const want={cancel:['a','resume'],stale:['s','resume'],remove:['s','remove'],open:['b','resume'],focus:['b','resume']}[armed]
  if(!e.isTrusted||!document.hasFocus()||!want||!eq(want,[key,b.matches('.saved-work-tabs-remove')?'remove':'resume'])||gestures.includes(armed))bad('gesture')
  else{gestures.push(armed);if(armed==='focus'){focus++;armed=null}}
 },true)
 window.__sw613=Object.freeze({
  arm(v){if(fault||armed!==null||!installed()||actions[gestures.length]!==v)return false;armed=v;return true},
  test(){if(fault||canary||!installed()||proofs>=2)return false;canary=true;api.invoke('plugin:app|version').catch(()=>bad('canary'));return true},
  get(){return {installed:installed(),fault,pending,armed,proofs,background,dialog,dialogDone,removed,started,attach,reads,focus,trace,gestures,raw:raw()}}
 })
 return installed()
}


export function rows613(rows){
 const list=document.querySelectorAll('.saved-work-tabs-list li')
 if(list.length!==rows.length)return false
 const collapse=s=>s.normalize('NFC').trim().replace(/\s+/gu,' ')
 const n=new Map();for(const r of rows.filter(r=>r.key!=='h')){const k=JSON.stringify([collapse(r.title),collapse(r.cwd)]);n.set(k,(n.get(k)||0)+1)}
 return rows.every((r,i)=>{
  const li=list[i],open=li.querySelectorAll('.saved-work-tabs-resume'),remove=li.querySelectorAll('.saved-work-tabs-remove'),title=li.querySelector('.recent-copy strong'),small=li.querySelectorAll('.recent-copy small'),path=li.querySelectorAll('.recent-copy bdi')
  if(open.length!==1||remove.length!==1||!title||remove[0].disabled)return false
  if(r.key==='h')return open[0].disabled&&open[0].getAttribute('aria-label')===null&&title.textContent==='The session history is unavailable or has changed.'&&path.length===0&&small.length===0&&remove[0].getAttribute('aria-label')==='Remove from list: The session history is unavailable or has changed. ('+(i+1)+')'&&![r.title,r.cwd,r.filePath].some(v=>li.outerHTML.includes(v))
  const show=n.get(JSON.stringify([collapse(r.title),collapse(r.cwd)]))>1,position='List position: '+(i+1),description=r.title+' · '+r.cwd+(show?' · '+position+' · '+r.filePath:'')
  if(open[0].disabled||title.textContent!==r.title||small[0]?.textContent!==r.cwd||remove[0].getAttribute('aria-label')!=='Remove from list: '+description||open[0].getAttribute('aria-label')!==(r.running?'Go to open tab':'Open saved tab')+': '+description)return false
  if(show)return path.length===1&&path[0].textContent===r.filePath&&small[1]?.textContent===position+' · '+r.filePath&&small.length===(r.running?3:2)
  return path.length===0&&small.length===(r.running?2:1)&&!li.outerHTML.includes(r.filePath)
 })
}
export function phase1Complete613(v,raw){
 return v?.installed===true&&v.fault===null&&v.armed===null&&v.pending===0&&v.proofs===2&&v.dialog===1&&v.dialogDone===true&&v.removed===1&&v.started===null&&v.attach===0&&v.reads===0&&v.focus===0&&v.raw===raw&&JSON.stringify(v.trace)===JSON.stringify([{action:'cancel',result:'session_lease_stale'},{action:'stale',result:'reopen_session_unavailable'}])&&JSON.stringify(v.gestures)===JSON.stringify(['cancel','stale','remove'])
}
export function phase2Complete613(v,raw,owner){
 return v?.installed===true&&v.fault===null&&v.armed===null&&v.pending===0&&v.proofs===2&&v.dialog===0&&v.dialogDone===false&&v.removed===0&&v.started?.pid===owner.pid&&v.started?.terminalId===owner.terminalId&&v.attach===1&&Number.isSafeInteger(v.reads)&&v.reads>=0&&v.reads<=3&&v.focus===1&&v.raw===raw&&JSON.stringify(v.trace)===JSON.stringify([{action:'open',result:'started'}])&&JSON.stringify(v.gestures)===JSON.stringify(['open','focus'])
}
// Mark the precise document being replaced. The final strict old-page
// observation and location.reload() happen in one JS task, not two remote
// calls with an unobserved gap. A late fault prevents navigation entirely.
export function scheduleReload613(marker,raw,phase,complete){
 const k='omp-desktop:saved-work-tabs-v2'
 const good=()=>document.hasFocus()&&!document.querySelector('.terminal-tab')&&localStorage.getItem(k)===raw&&(
  phase===0?!window.__sw613&&!document.querySelector('.saved-work-tabs-list'):
  phase===1&&typeof window.__sw613?.get==='function'&&complete(window.__sw613.get(),raw))
 if(Object.hasOwn(window,'__sw613OldDocument')||!good()||typeof marker!=='string'||!/^[a-f0-9-]{36}$/.test(marker))return false
 const state={marker,phase:'scheduled'}
 Object.defineProperty(window,'__sw613OldDocument',{value:state})
 setTimeout(()=>{
  try{if(!good()){state.phase='refused';return}state.phase='reloading';location.reload()}
  catch{state.phase='refused'}
 },0)
 return true
}


export async function refresh592({host,root,settings,exe,receiver,record,fixture:f,bindOwned}){
 check(Number.isSafeInteger(host.pid)&&host.pid>0&&host.engine===(windows?'WebView2':'WebKitGTK'),'host')
 bringOwnedForeground(host,exe);await host.resize(1400,900)
 const E=s=>host.evaluate(s),W=(c,fn)=>until('refresh-592-'+c,fn),Q=JSON.stringify
 const waitHome=()=>W('surface',()=>E('('+origin+') && '+appTitle+' && document.hasFocus() && !!document.querySelector(".runtime-pill.is-ready") && !!document.querySelector(".workspace-continuation-actions button") && !document.querySelector(".terminal-tab")'))
 const show=async sel=>check(await E('(()=>{const a=document.querySelectorAll('+Q(sel)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});return true})()'),'show')
 const click=async sel=>{await show(sel);await W('click-target',()=>E('(()=>{const a=document.querySelectorAll('+Q(sel)+');if(a.length!==1)return false;const e=a[0],r=e.getBoundingClientRect();return !e.disabled&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'));await host.click(sel)}
 const paint=async(sel,text,focus=false,part='other',disabledTitle=false)=>{await show(sel);let last;try{await W('paint',async()=>{last=await E('(()=>{const d={reason:null};return {ok:('+visibleControl+')('+Q(sel)+','+Q(text)+','+Q(focus)+',d,null,'+Q(disabledTitle)+'),reason:d.reason}})()');return last?.ok===true})}catch(e){record('paint-refused-'+(/^(?:[absuh]-(?:title|cwd|path)|stale-toast|heading|other)$/.test(part)?part:'unknown')+'-'+(/^[a-z-]{1,60}$/.test(last?.reason??'')?last.reason:'unknown'));throw e}}
 const savedKey='omp-desktop:saved-work-tabs-v2',before=raw613(f.rows),remaining=f.rows.filter(r=>r.key!=='s'),after=raw613(remaining)
 const publicRows=rs=>rs.map(({key,id,cwd,filePath,createdAt,title,savedStamp,running=false})=>({key,id,cwd,filePath,createdAt,title,savedStamp,running}))
 const read=()=>E('window.__sw613.get()'),arm=async a=>check(await E('window.__sw613.arm('+Q(a)+')'),'arm')
 const reloadExact=async(phase,raw,count)=>{
  const marker=randomUUID()
  check(await E('('+scheduleReload613+')('+Q(marker)+','+Q(raw)+','+phase+',('+phase1Complete613+'))'),'reload-arm')
  await W('new-document',async()=>{
   let status
   try{status=await E('(()=>{const old=window.__sw613OldDocument;if(old)return old.marker==='+Q(marker)+'?(old.phase==="refused"?"refused":"old"):"wrong-marker";return ('+origin+') && '+appTitle+' && document.hasFocus() && document.visibilityState==="visible" && !!document.querySelector(".runtime-pill.is-ready") && !document.querySelector(".terminal-tab") && document.querySelectorAll(".saved-work-tabs-list li").length==='+count+' && localStorage.getItem('+Q(savedKey)+')==='+Q(raw)+'?"new":"waiting"})()')}
   catch(error){if(error.message==='webview-evaluation'||error.message==='driver-request'||(error.message==='cdp-command'&&error.proofCdpMethod==='Runtime.evaluate'))return false;throw error}
   check(status!=='refused'&&status!=='wrong-marker','reload-guard')
   return status==='new'
  })
 }
 const canary=async n=>{check(await E('window.__sw613.test()'),'canary');await W('canary',async()=>{const v=await read();check(v.installed&&!v.fault,'canary-observer-fault');return v.proofs===n})}
 const install=async(phase,rs,raw)=>{
  // Same reviewed quiescence gate as #612, distinct witness names.
  check(await E('('+admitAfterStartup612+')('+Q({windows,phase,rows:publicRows(rs),raw,remaining:after})+',('+startupSnapshot612+'),('+observe613+'),(()=>document.hasFocus()&&!document.querySelector(".terminal-tab")&&document.querySelectorAll(".saved-work-tabs-list li").length==='+rs.length+'))'),'startup-arm')
  let phaseResult
  try{await W('startup-ipc-idle',async()=>{phaseResult=await E('window.__sw613Startup?.phase');if(['startup-timeout','observer-false','snapshot-exception','observer-exception'].includes(phaseResult))throw Error('refresh-592-startup-'+phaseResult);return phaseResult==='installed'})}catch(e){record('startup-'+(phaseResult??'unknown'));throw e}
  await canary(1)
 }
 let measuredSettings=null
 const diskSettings=async()=>{const bytes=await readFile(settings);check(equal(JSON.parse(bytes.toString('utf8')),f.cfg),'settings');if(measuredSettings)check(bytes.equals(measuredSettings),'settings-bytes');await f.verify(false)}
 const noReceivers=async()=>check((await ownedReceiverPids(host.pid,receiver)).length===0&&!(await readdir(root)).some(x=>x.startsWith('refresh-592-terminal-')),'unexpected-pty')
 const li='.saved-work-tabs-list li',row=(i)=>li+':nth-child('+(i+1)+')',open=i=>row(i)+' .saved-work-tabs-resume',remove=i=>row(i)+' .saved-work-tabs-remove',heading='.saved-work-tabs .workspace-recent-heading h2'
 const normalize=v=>v.trim().replace(/\s+/gu,' ')
 let axSupport='not-observed',axCount=0
 const verifyRows=async(rs,observeAx=true)=>{
  await W('row-contract',()=>E('('+rows613+')('+Q(publicRows(rs))+')'))
  for(let i=0;i<rs.length;i++){
   const r=rs[i],colliding=rs.filter(x=>x.key!=='h'&&x.title.normalize('NFC').replace(/\s+/gu,' ')===r.title.normalize('NFC').replace(/\s+/gu,' ')&&x.cwd===r.cwd).length>1
   if(r.key==='h'){await paint(row(i)+' .recent-copy strong','The session history is unavailable or has changed.',false,'h-title',true);continue}
   await paint(row(i)+' .recent-copy strong',normalize(r.title),false,r.key+'-title');await paint(row(i)+' .recent-copy small:first-of-type',normalize(r.cwd),false,r.key+'-cwd')
   if(colliding){await paint(row(i)+' .recent-copy small:nth-of-type(2)','List position: '+(i+1)+' · '+normalize(r.filePath),false,r.key+'-path')
    if(observeAx){for(const selector of [open(i),remove(i)]){
     await show(selector)
     const a=await host.axName(selector)
     if(a?.unsupported===true){check(axCount===0,'ax-inconsistent');axSupport='unsupported';continue}
     check(axSupport!=='unsupported'&&a?.role==='button'&&typeof a.name==='string','ax-role')
     const expected=await E('document.querySelector('+Q(selector)+').getAttribute("aria-label")')
     check(normalize(a.name).normalize('NFC')===normalize(expected).normalize('NFC'),'ax-name')
     axSupport=windows?'webview2-cdp-engine':'webkit-webdriver-computed-label';axCount++
    }}
   }
  }
 }
 const state=async pred=>W('observer',async()=>{const v=await read();check(v?.installed&&!v.fault,'observer-'+(v?.fault??'unknown'));return pred(v)?v:false})
 await waitHome();await diskSettings();await noReceivers()
 // A single, explicitly identified fixture setup write, not a product action.
 check(await E('(()=>{const k='+Q(savedKey)+',r='+Q(before)+';if(localStorage.getItem(k)!==null||document.querySelector(".saved-work-tabs-list"))return false;localStorage.setItem(k,r);return localStorage.getItem(k)===r})()'),'seed-store')
 await reloadExact(0,before,f.rows.length);await waitHome();await install(1,f.rows,before);measuredSettings=await readFile(settings);await diskSettings();await verifyRows(f.rows);check((axSupport===(windows?'webview2-cdp-engine':'webkit-webdriver-computed-label')&&axCount===6)||(axSupport==='unsupported'&&axCount===0),'ax-coverage');record('engine-ax-'+axSupport+'-'+axCount)
 // Native stale lease warning, cancel it while only the isolated owning
 // Desktop dialog has focus. No force reclaim, no receiver and no V2 write.
 await arm('cancel');await click(open(0))
 await host.cancelLeaseDialog()
 await state(v=>v.dialogDone&&v.trace.length===1&&v.trace[0].result==='session_lease_stale'&&v.dialog===1&&v.pending===0&&v.raw===before&&v.removed===0)
 await W('dialog-focus-restored',()=>E('document.hasFocus()'));await noReceivers();await diskSettings();record('cancel-real-stale-lease-no-restore')
 await arm('stale');await click(open(2))
 await state(v=>v.trace.length===2&&v.trace[1].result==='reopen_session_unavailable'&&v.pending===0&&v.raw===before&&v.removed===0)
 await paint('.error-toast .toast-message','The saved session is missing or changed. Refresh the session list.',false,'stale-toast')
 await noReceivers();await diskSettings();record('native-stale-file-generation-rejected')
 // Activate the exact stale row's remove button with trusted keyboard input.
 // Do not infer identity or focus from a similarly named neighbour.
 await show(remove(2));let reached=false;for(let i=0;i<32;i++){if(await E('document.activeElement===document.querySelector('+Q(remove(2))+')')){reached=true;break}await host.key('Tab')}check(reached,'remove-key-focus');await paint(remove(2),null,true);await host.key('Enter')
 // Some WebViews focus a clicked button only on keyboard. The product restores
 // heading when the removed button owned focus. Require actual focus, not a
 // focus call made by this witness.
 await state(v=>v.gestures.length===3&&v.removed===1&&v.raw===after&&v.pending===0)
 await W('remove-heading-focus',()=>E('document.activeElement===document.querySelector('+Q(heading)+')'))
 await paint(heading,'Saved work tabs',false,'heading')
 await verifyRows(remaining,false);await noReceivers();await diskSettings();record('remove-exact-stale-row-focus-and-history-kept')
 // Actual canary and exact final old-page trace before navigation. The
 // scheduled reload rechecks the same predicate immediately before replacing
 // the document, so late forbidden IPC cannot disappear with the observer.
 await canary(2);const phase1=await state(v=>phase1Complete613(v,after));record('phase1-final-background-'+phase1.background)
 // True native same-profile reload while no terminal exists.
 await reloadExact(1,after,remaining.length);await waitHome();await install(2,remaining,after);await verifyRows(remaining,false);record('persisted-collision-rows-after-reload')
 const b=f.rows[1];await arm('open');await click(open(1))
 const receipts=await until('refresh-592-receiver',async()=>{
   const entries=(await readdir(root,{withFileTypes:true})).filter(e=>e.name.startsWith('refresh-592-terminal-'))
   check(entries.length<=1&&entries.every(x=>x.isFile()),'receipt-count');if(entries.length!==1)return false
   const entry=entries[0],body=await readFile(join(root,entry.name),'utf8'),m=/^([1-9]\d*) b1\r?\n$/.exec(body)
   if(!body.endsWith('\n'))return false
   check(!!m&&new RegExp('^refresh-592-terminal-'+host.pid+'-\\d+$').test(entry.name),'receipt-body')
   const p=Number(m[1]),actual=await ownedReceiverPids(host.pid,receiver)
   return actual.length===1&&actual[0]===p&&{pid:p,terminalId:entry.name.slice('refresh-592-'.length)}
 })
 await state(v=>v.started?.pid===receipts.pid&&v.started?.terminalId===receipts.terminalId&&v.trace.length===1&&v.trace[0].result==='started'&&v.attach===1&&v.pending===0&&v.raw===after)
 await W('active-pane',()=>E('document.querySelectorAll(".terminal-tab").length===1 && document.querySelector(".terminal-tab.is-active") && document.querySelector(".terminal-pane.is-active") && document.querySelector(".terminal-meta > span")?.textContent==="PID '+receipts.pid+'"'))
 const lease=await f.verify(true);await bindOwned(1,{b1:receipts.pid});record('native-selected-exact-history-pty')
 await click('.workspace-overview-button');const running=remaining.map(r=>({...r,running:r.key==='b'}));await verifyRows(running,false)
 await arm('focus');await click(open(1));await state(v=>v.focus===1&&v.trace.length===1&&v.attach===1&&v.raw===after&&v.pending===0)
 await W('focused-same-pane',()=>E('document.querySelectorAll(".terminal-tab").length===1 && document.querySelector(".terminal-tab.is-active") && document.querySelector(".terminal-pane.is-active") && document.querySelector(".terminal-meta > span")?.textContent==="PID '+receipts.pid+'"'))
 check(await W('terminal-key-focus',()=>E('!!document.activeElement?.closest(".terminal-pane.is-active")'))&&equal(await ownedReceiverPids(host.pid,receiver),[receipts.pid])&&await f.verify(true)===lease&&(await readFile(settings)).equals(measuredSettings),'unchanged-owned-disk')
 await bindOwned(2,{b1:receipts.pid});await canary(2);const phase2=await state(v=>phase2Complete613(v,after,receipts));record('phase2-final-background-'+phase2.background+'-answers-'+phase2.reads);record('focus-same-tab-no-extra-launch')
 return {status:axSupport==='unsupported'?'partial':'passed',functionalStatus:'passed',syntheticFixture:true,realDesktopIpc:true,actualPtys:1,exactNativeResumeIdentityAndGeneration:true,staleFileRejected:true,staleLeaseDialogCancelled:true,unchangedStorageOnRejections:true,removeExactOne:true,headingFocus:true,actualPersistedReload:true,focusOriginalPid:true,visibleExactCollisionPathsAndOrdinals:true,disabledUnavailableTitleComposited:true,hiddenAndUniquePathNotExposed:true,engineAccessibility:axSupport,engineAccessibleNamesChecked:axCount,phase1BackgroundIpc:phase1.background,phase2BackgroundIpc:phase2.background,phase2AnswerReads:phase2.reads,platformScreenReaderTree:false,officialCli:false,provider:false,installer:false}
}

