import {lstat,mkdir,readFile,readdir,realpath,writeFile} from 'node:fs/promises'
import {join,normalize} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {ps,requireThat,until,windows} from './host.mjs'
export const product614='324a4ec0f125559ad02d3953c40ae1f1124cecfa',tree614='90d1a96c9c0e756025970480164423ce60d5c347',witness614='dot/proof-role-selector-native-r4'
const literal=value=>"'"+value.replaceAll("'","''")+"'"
const origin=windows?"location.origin === 'http://tauri.localhost'":"location.protocol === 'tauri:' && location.hostname === 'localhost'"
const appTitle="(document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop'))"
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
const check=(condition,code)=>requireThat(condition,'role-614-'+code)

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
export function viewportFixedBackdrop612(owner){
 const boundary=owner?.closest('.settings-backdrop:has(> .workspace-settings)')
 if(!boundary||document.querySelectorAll('.settings-backdrop:has(> .workspace-settings)').length!==1||
    !boundary.isConnected||!boundary.contains(owner)||!boundary.querySelector(':scope > .workspace-settings')?.contains(owner))return null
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


export function visibleControl(css,expected,diagnostic=null,viewportBoundary=null){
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
   if(e.innerText!==expected)return fail('label-text')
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
     const range=document.createRange();let offs=0
     if(typeof Intl.Segmenter!=='function')return fail('grapheme-support');for(const {segment:ch} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(n.nodeValue)){const at=offs;offs+=ch.length;if(!ch.trim())continue
       range.setStart(n,at);range.setEnd(n,offs);const rects=[...range.getClientRects()]
       if(!rects.length)return fail('actual-char-range')
       for(const r of rects){const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,hit=document.elementFromPoint(x,y)
         if(r.width<1||r.height<8)return fail('actual-char-size')
         if(r.left<0||r.right>innerWidth||r.top<0||r.bottom>innerHeight)return fail('actual-char-viewport')
         if(!hit||!p.contains(hit))return fail('actual-char-hit')
         const bg=background(hit,x,y),a=luminance(fg),b=bg&&luminance(bg);if(!bg)return fail('actual-background')
         if((Math.max(a,b)+.05)/(Math.min(a,b)+.05)<4.5)return fail('actual-contrast')
       }
     }
   }
 }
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
 if(window.__role614Startup||window.__role614)return false
 const state={phase:'waiting',frames:0,sample:null}
 window.__role614Startup=state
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


// Six independent roles in one actual Rust snapshot. Model list order is
// deliberately opposite for the two duplicate IDs; load_models preserves it.
export const cases614=[
 {role:'default',selector:'gpt-6.1-sol',status:'ambiguous',name:'Custom selector',passport:null},
 {role:'smol',selector:'gpt-5.5',status:'ambiguous',name:'Custom selector',passport:null},
 {role:'slow',selector:'anthropic/claude-opus-5:high',status:'runtime',name:'Custom selector',passport:null},
 {role:'plan',selector:'openai/ModelA',status:'exhausted',name:'Exact uppercase model',passport:'openai/ModelA'},
 {role:'vision',selector:'openai-codex/gpt-6.1-sol',status:'ok',name:'Codex Sol',passport:'openai-codex/gpt-6.1-sol'},
 {role:'commit',selector:'absent/model',status:'missing',name:'Custom selector',passport:null},
]
export const labels614={ambiguous:'multiple catalog matches',runtime:'Resolved by OMP',exhausted:'limit exhausted',ok:'available',missing:'not in catalog'}
export const modelList614=[['openai','gpt-6.1-sol','API Sol'],['openai-codex','gpt-6.1-sol','Codex Sol'],['openai-codex','gpt-5.5','Codex 5.5'],['openai','gpt-5.5','API 5.5'],['my-proxy','anthropic/claude-opus-5','Proxy Opus'],['openai','modela','Exact lowercase model'],['openai','ModelA','Exact uppercase model']].map(([provider,id,name])=>({provider,id,name,kind:'chat',reasoning:true,thinking:['medium','high']}))
export function usage614(now){return {generatedAt:now,reports:[['openai','exhausted',1],['openai-codex','ok',.2],['my-proxy','ok',.1]].map(([provider,status,usedFraction])=>({provider,fetchedAt:now,limits:[{id:'slot',label:'Fixture quota',status,amount:{usedFraction},window:{label:'5h',resetsAt:now+3600000}}]}))}}
export function audit614(log){
 const lines=log.endsWith('\n')?log.trimEnd().split('\n'):[];const count=k=>lines.filter(x=>x===k).length
 if(lines.length>64||!lines.every(x=>['version','path','update-check','config-json','config-text','models-refresh','usage','agents-empty'].includes(x)))return null
 if(!['config-json','config-text','models-refresh','usage','agents-empty'].every(k=>count(k)===1)||count('version')<1||count('path')<1)return null
 return Object.fromEntries(['version','path','update-check','config-json','config-text','models-refresh','usage','agents-empty'].map(k=>[k,count(k)]))
}
// The exact product load_settings hardens settings.json before reading it.
// A single startup-only ctime admission is justified by both OS measurements;
// other members and the other four files are never rebased.
const kinds614=['settings','config','roles','models','usage']
const members614=['dev','ino','size','mtimeNs','birthtimeNs','mode','uid','gid','nlink','rdev','blksize','blocks','ctimeNs']
const stat614=s=>Object.fromEntries(members614.map(k=>[k,s[k]]))
export async function fixtureFileSnapshot614(p,kind){
 check(kinds614.includes(kind),'fixture-file-kind')
 const code='fixture-file-'+kind+'-',read=async(fn,label)=>{try{return await fn(p)}catch{throw Error('role-614-'+code+label)}}
 const s=await read(info,'stat-read')
 check(s.isFile(),code+'type');check(s.nlink===1n,code+'links');check(s.ino>0n,code+'inode')
 check(members614.every(k=>typeof s[k]==='bigint'),code+'stat-shape')
 check(s.size>=0n&&s.size<=1048576n,code+'size-bound')
 check(comparablePath(await read(realpath,'realpath-read'),windows)===comparablePath(p,windows),code+'alias')
 if(!windows&&kind==='settings'){
  check((s.mode&0o7777n)===0o600n,code+'private-mode')
  check(typeof process.getuid==='function'&&s.uid===BigInt(process.getuid()),code+'private-owner')
 }
 const bytes=await read(readFile,'bytes-read'),next=await read(info,'stat-read')
 check(next.isFile(),code+'type');check(bytes.length===Number(s.size),code+'read-size')
 for(const k of members614)check(s[k]===next[k],code+'during-read-'+k.toLowerCase())
 check(comparablePath(await read(realpath,'realpath-read'),windows)===comparablePath(p,windows),code+'alias')
 return {stat:stat614(s),bytes}
}
export function fixtureIdentityFailure614(original,next,startup=false){
 if(!Array.isArray(original)||!Array.isArray(next)||original.length!==kinds614.length||next.length!==kinds614.length)return 'raw-file-shape'
 for(const [i,kind] of kinds614.entries()){
  const a=original[i],b=next[i],code='raw-file-'+kind+'-'
  if(!a?.stat||!b?.stat||!Buffer.isBuffer(a.bytes)||!Buffer.isBuffer(b.bytes))return code+'shape'
  if(!equal(a.bytes,b.bytes))return code+'bytes'
  for(const k of members614){
   if(typeof a.stat[k]!=='bigint'||typeof b.stat[k]!=='bigint')return code+'shape'
   if(startup===true&&i===0&&k==='ctimeNs')continue
   if(a.stat[k]!==b.stat[k])return code+k.toLowerCase()
  }
 }
 return null
}
export function privateSettingsDaclFailure614(v){
 if(!v||typeof v!=='object'||typeof v.present!=='boolean'||typeof v.protected!=='boolean'||typeof v.distinct!=='boolean'||!Number.isSafeInteger(v.count)||v.count<0||!Array.isArray(v.entries)||typeof v.digest!=='string'||!/^[a-f0-9]{64}$/.test(v.digest))return 'shape'
 if(v.present!==true)return 'present'
 if(v.protected!==true)return 'protected'
 if(v.distinct!==true)return 'trustees'
 if(v.count!==3||!Array.isArray(v.entries)||v.entries.length!==3)return 'count'
 for(const x of v.entries){
  if(x?.common!==true||x.callback!==false||x.type!==0||x.qualifier!==0)return 'ace-type'
  if(x.flags!==0)return 'inheritance'
  if(x.mask!==0x001f01ff)return 'access-mask'
 }
 if(!equal(v.entries.map(x=>x.role).sort(),['administrators','system','user']))return 'trustees'
 return null
}
export async function readPrivateSettingsDacl614(p){
 if(!windows)return null
 // Read the raw DACL, not a filtered list of access rules. No SIDs, paths,
 // permission changes, elevation, or native response substitution are exposed.
 let v
 try{v=JSON.parse(ps(`
$acl=Get-Acl -LiteralPath ${literal(p)}
$binary=[byte[]]$acl.GetSecurityDescriptorBinaryForm()
$raw=[System.Security.AccessControl.RawSecurityDescriptor]::new($binary,0)
$digest=[Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData($binary)).ToLowerInvariant()
$current=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$system='S-1-5-18'; $administrators='S-1-5-32-544'
$present=($null -ne $raw.DiscretionaryAcl -and (([int]$raw.ControlFlags -band 4) -ne 0))
$protected=(([int]$raw.ControlFlags -band 4096) -ne 0)
$distinct=($current -ne $system -and $current -ne $administrators -and $system -ne $administrators)
$count=0; $entries=@()
if ($present) {
 $count=$raw.DiscretionaryAcl.Count
 if ($count -le 8) { foreach ($ace in $raw.DiscretionaryAcl) {
  if ($ace -is [System.Security.AccessControl.CommonAce]) {
   $sid=$ace.SecurityIdentifier.Value
   $role=if ($sid -eq $current) {'user'} elseif ($sid -eq $system) {'system'} elseif ($sid -eq $administrators) {'administrators'} else {'other'}
   $entries+= [pscustomobject]@{common=$true; callback=[bool]$ace.IsCallback; type=[int]$ace.AceType; qualifier=[int]$ace.AceQualifier; flags=[int]$ace.AceFlags; mask=[int]$ace.AccessMask; role=$role}
  } else { $entries+= [pscustomobject]@{common=$false} }
 } }
}
[pscustomobject]@{present=$present; protected=$protected; distinct=$distinct; count=$count; entries=@($entries); digest=$digest} | ConvertTo-Json -Compress -Depth 4`))}catch{throw Error('role-614-settings-acl-read')}
 const fault=privateSettingsDaclFailure614(v);check(fault===null,'settings-acl-'+(fault??'unknown'));return v.digest
}
export async function seed614(root,settings,receiver){
 const workspace=join(root,'workspace'),sessions=join(root,'sessions'),agent=join(root,'agent'),cfg=join(agent,'config.yml'),audit=join(root,'audit.log')
 await mkdir(join(workspace,'.omp'));await mkdir(join(workspace,'.omp','agents'))
 const data={ompExecutable:receiver,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:[workspace],language:'en',railMode:'expanded',desktopTheme:'dark',appFontSize:20,completedAnswersExpandFill:false,providerEnv:{}}
 const values=[['roles.json',JSON.stringify({modelRoles:{type:'record',value:Object.fromEntries(cases614.map(r=>[r.role,r.selector]))}})],['models.json',JSON.stringify({models:modelList614})],['usage.json',JSON.stringify(usage614(Date.now()))]]
 await writeFile(settings,JSON.stringify(data),{flag:'wx',...(!windows&&{mode:0o600})});await writeFile(cfg,'# isolated synthetic role fixture\n',{flag:'wx'});await writeFile(audit,'',{flag:'wx'})
 for(const [name,value] of values)await writeFile(join(root,name),value,{flag:'wx'})
 const files=[settings,cfg,...values.map(([n])=>join(root,n))]
 const snapshot=()=>Promise.all(files.map((p,i)=>fixtureFileSnapshot614(p,kinds614[i])))
 const original=await snapshot()
 let baseline=null,attempted=false,settingsCtimeChanged=false,privateAclDigest=null
 const identity=(a,b,startup=false)=>{const fault=fixtureIdentityFailure614(a,b,startup);check(fault===null,fault??'raw-file-unknown')}
 const auditState=async()=>{
  check(equal(await readdir(sessions),[])&&equal(await readdir(agent),['config.yml'])&&equal(await readdir(workspace),['.omp'])&&equal(await readdir(join(workspace,'.omp')),['agents'])&&!(await readdir(join(workspace,'.omp','agents'))).length,'profile-tree')
  const st=await info(audit);check(st.isFile()&&st.nlink===1n&&st.size<=4096n,'audit-file')
  const raw=await readFile(audit,'utf8'),counts=audit614(raw);check(counts,'metadata-audit');return {raw,counts}
 }
 const admitStartup=async()=>{
  check(!attempted&&baseline===null,'startup-identity-once');attempted=true
  const next=await snapshot();identity(original,next,true)
  const digest=await readPrivateSettingsDacl614(settings);const audit=await auditState()
  // Verify again after the read-only ACL/audit checks; never hide a concurrent
  // file change. Only the settings ctime slot may differ from the seed.
  identity(next,await snapshot())
  settingsCtimeChanged=original[0].stat.ctimeNs!==next[0].stat.ctimeNs
  const admitted=original.map((v,i)=>i===0?{stat:{...v.stat,ctimeNs:next[0].stat.ctimeNs},bytes:v.bytes}:v)
  identity(admitted,next);baseline=admitted;privateAclDigest=digest
  return {...audit,settingsCtimeChanged}
 }
 const verify=async()=>{
  check(baseline!==null,'startup-identity-required')
  identity(baseline,await snapshot());check(await readPrivateSettingsDacl614(settings)===privateAclDigest,'settings-acl-identity');const audit=await auditState();identity(baseline,await snapshot())
  return {...audit,settingsCtimeChanged}
 }
 return {admitStartup,verify,workspace}
}

// Install only when the actual loaded Settings snapshot and native callback
// registry are idle. No response substitution or output-content manipulation.
export function observe614(f){
 const api=window.__TAURI_INTERNALS__,fetch0=window.fetch,warn0=console.warn
 if(window.__role614||typeof api?.convertFileSrc!=='function'||typeof api?.invoke!=='function'||typeof fetch0!=='function')return false
 const uri=api.convertFileSrc('role614','ipc');if(!uri.endsWith('/role614'))return false;const prefix=uri.slice(0,-7)
 let fault=null,pending=0,proofs=0,canary=false,keys=0
 const counts=Object.create(null),bad=c=>{fault??=c},deny=c=>{bad(c);return new Promise(()=>{})},same=(a,b)=>a===b||f.windows&&typeof a==='string'&&typeof b==='string'&&a.replaceAll('\\','/').toLowerCase()===b.replaceAll('\\','/').toLowerCase()
 const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b),keysAre=(a,n)=>a&&Object.keys(a).sort().join(' ')===n
 const allow=(c,a)=>{
  if(['desktop_update_status','check_omp_update'].includes(c))return eq(a,{})
  if(c==='sample_resource_health')return keysAre(a,'workspacePath')&&(a.workspacePath===null||same(a.workspacePath,f.workspace))
  if(c==='read_project_launch_declaration')return keysAre(a,'path workspaceKey')&&same(a.path,f.workspace)&&same(a.workspaceKey,f.workspace)
  if(c==='read_project_git_checkout')return keysAre(a,'workspacePath')&&same(a.workspacePath,f.workspace)
  if(c==='plugin:window|is_focused')return eq(a,{label:'main'})
  if(c==='plugin:window|set_progress_bar')return eq(a,{label:'main',value:{status:'none'}})
  // Startup Workspace selection is a no-op on exactly the already persisted path.
  if(c==='save_workspace_selection')return keysAre(a,'path')&&same(a.path,f.workspace)
  return false
 }
 const warn=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad('protocol-fallback');return Reflect.apply(warn0,this,a)}
 const route=async function(...args){
  const u=typeof args[0]==='string'?args[0]:args[0]?.url;let c,a
  try{if(typeof u!=='string'||!u.startsWith(prefix)||args[1]?.method!=='POST'||typeof args[1].body!=='string')return deny('transport-shape');c=decodeURIComponent(u.slice(prefix.length));a=JSON.parse(args[1].body)}catch{return deny('transport-json')}
  const version=c==='plugin:app|version'
  if(version){if(!canary||proofs>=2||!eq(a,{}))return deny('canary-shape');canary=false}
  else if(!allow(c,a))return deny('unadmitted-'+(/^[a-z_]{1,48}$/.test(c)?c:'route'))
  counts[c]=(counts[c]??0)+1;if(Object.values(counts).reduce((a,b)=>a+b,0)>300)return deny('ipc-count')
  pending++
  try{const response=await Reflect.apply(fetch0,this,args);if(version){if(response?.headers?.get('Tauri-Response')!=='ok'||response.headers.get('content-type')?.split(';')[0]!=='application/json'||await response.clone().json()!=='0.11.10')bad('canary-result');else proofs++}return response}
  catch(e){bad('native-dispatch');throw e}finally{pending--}
 }
 document.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target?.matches('.role-row[data-role="slow"] .model-picker-search input')){if(!e.isTrusted||document.activeElement!==e.target||!document.hasFocus()||e.repeat||keys!==0)bad('keyboard-gesture');else keys++}},true)
 console.warn=warn;window.fetch=route
 const installed=()=>window.fetch===route&&console.warn===warn
 window.__role614=Object.freeze({test(){if(fault||canary||!installed()||proofs>=2)return false;canary=true;api.invoke('plugin:app|version').catch(()=>bad('canary'));return true},get(){return {installed:installed(),fault,pending,proofs,keys,counts:{...counts}}}})
 return installed()
}

// Contract checks literal owner, independent of painted ink and AX.
export function roleRow614(r,label){
 const rows=document.querySelectorAll('.role-row[data-role="'+r.role+'"]');if(rows.length!==1)return false
 const e=rows[0],button=e.querySelector('.model-picker-trigger'),head=e.querySelector('.role-status'),badge=button?.querySelector('.model-picker-status'),title=button?.querySelector('.model-picker-copy strong'),sel=button?.querySelector('.model-picker-copy small'),p=e.querySelectorAll('.model-passport')
 return !!button&&!button.disabled&&button.getAttribute('aria-expanded')==='false'&&head?.classList.contains('is-'+r.status)&&head.textContent===label&&badge?.classList.contains('is-'+r.status)&&badge.textContent===label&&title?.textContent===r.name&&sel?.textContent===r.selector&&p.length===(r.passport?1:0)&&(!r.passport||p[0].querySelector('dd')?.textContent===r.passport)
}
export function warningRows614(){
 const items=[...document.querySelectorAll('.settings-secret-warning[role="status"] small')].map(e=>e.textContent).filter(v=>v.startsWith('model-role: '))
 return items.length===2&&items.some(v=>v==='model-role: Роль plan: Provider: 0/1')&&items.some(v=>v==='model-role: Роль commit: Model not found in catalog: absent/model')
}
export function axFailure614(a,expected){
 if(a?.unsupported===true)return 'unsupported'
 if(a?.role!=='button')return 'role'
 if(typeof a.name!=='string'||a.name.trim().replace(/\s+/gu,' ')!==expected)return 'name'
 return null
}
// The isolated fixture intentionally has zero session histories. The
// continuation card exists only when a session is selected/present; Settings
// entry instead requires the actual unique, enabled native home opener.
export function homeSurface614(onWindows){
 const fail=reason=>({ok:false,reason})
 if(onWindows?location.origin!=='http://tauri.localhost':location.protocol!=='tauri:'||location.hostname!=='localhost')return fail('origin')
 if(document.title!=='OMP Desktop'&&!document.title.endsWith(' — OMP Desktop'))return fail('title')
 if(document.querySelector('.terminal-tab,.xterm,[aria-labelledby="settings-title"]'))return fail('not-empty-home')
 const visible=(e,part)=>{
  if(!e.isConnected)return part+'-connected'
  if(!(e instanceof HTMLButtonElement)||e.disabled||e.getAttribute('aria-disabled')==='true'||e.closest('[hidden],[inert]'))return part+'-disabled'
  for(let a=e;a;a=a.parentElement){const s=getComputedStyle(a);if(s.display==='none'||s.visibility!=='visible'||Number(s.opacity)!==1)return part+'-style'}
  const r=e.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2
  if(![r.left,r.right,r.top,r.bottom,r.width,r.height].every(Number.isFinite)||r.width<=0||r.height<=0||r.left<0||r.top<0||r.right>innerWidth||r.bottom>innerHeight)return part+'-bounds'
  if(!e.contains(document.elementFromPoint(x,y)))return part+'-hit'
  return null
 }
 const ready=document.querySelectorAll('.runtime-pill.is-ready');if(ready.length!==1)return fail('runtime-count')
 const runtimeFailure=visible(ready[0],'runtime');if(runtimeFailure)return fail(runtimeFailure)
 const opener=document.querySelectorAll('.topbar-settings');if(opener.length!==1)return fail('opener-count')
 if(opener[0].getAttribute('title')!=='Settings'||opener[0].getAttribute('type')!=='button')return fail('opener-identity')
 const openerFailure=visible(opener[0],'opener');return openerFailure?fail(openerFailure):{ok:true,reason:null}
}
export async function role614({host,root,settings,exe,receiver,record,fixture,bindOwned}){
 const E=s=>host.evaluate(s),Q=JSON.stringify,W=(code,fn)=>until('role-614-'+code,fn),C=(v,c)=>requireThat(v,'role-614-'+c)
 bringOwnedForeground(host,exe);await host.resize(1400,900)
 const surface=()=>E('('+origin+')&&'+appTitle+'&&document.hasFocus()&&!!document.querySelector(".runtime-pill.is-ready")&&!document.querySelector(".terminal-tab,.xterm")')
 await W('home',surface)
 const show=async sel=>C(await E('(()=>{const a=document.querySelectorAll('+Q(sel)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});return true})()'),'show')
 const click=async sel=>{await show(sel);await W('click-target',()=>E('(()=>{const e=document.querySelector('+Q(sel)+'),r=e.getBoundingClientRect();return !e.disabled&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'));await host.click(sel)}
 const panel='[aria-labelledby="settings-title"]',row=r=>'.role-row[data-role="'+r.role+'"]',trigger=r=>row(r)+' .model-picker-trigger'
 // Await the normal App startup config read *before* opening Settings, preventing a second load.
 await W('initial-metadata',async()=>{const text=await readFile(join(root,'audit.log'),'utf8');return audit614(text)&&await E('('+startupSnapshot612+')().ready')})
 const baseline=await fixture.admitStartup();record(baseline.settingsCtimeChanged?'startup-settings-ctime-only':'startup-settings-stamp-unchanged');record('actual-metadata-config-once')
 const open=async()=>{await click('.topbar-settings');await W('settings-open',()=>E('!!document.querySelector('+Q(panel)+')'));await click('#settings-tab-models');await W('models-loaded',()=>E('!document.querySelector(".settings-loading-banner,.settings-state.is-error")&&'+Q(cases614.map(row))+'.every(s=>document.querySelector(s))'))}
 await open();await bindOwned(1)
 C(await E('('+admitAfterStartup612+')('+Q({windows,workspace:fixture.workspace})+',('+startupSnapshot612+'),('+observe614+'),(()=>document.hasFocus()&&!!document.querySelector("#settings-tab-models[aria-selected=true]")&&!document.querySelector(".terminal-tab,.settings-loading-banner")))'),'startup-arm')
 let phase;try{await W('startup-observer',async()=>{phase=await E('window.__role614Startup?.phase');if(['startup-timeout','observer-false','snapshot-exception','observer-exception'].includes(phase))throw Error('role-614-startup-'+phase);return phase==='installed'})}catch(e){record('startup-'+(phase??'unknown'));throw e}
 const read=()=>E('window.__role614.get()'),state=async pred=>W('observer',async()=>{const v=await read();C(v?.installed&&!v.fault,'observer-'+(v?.fault??'unknown'));return pred(v)?v:false})
 const canary=async n=>{C(await E('window.__role614.test()'),'canary');await state(v=>v.proofs===n&&v.pending===0)}
 await canary(1);record('observer-canary-one')
 const paint=async(sel,text,part)=>{await show(sel);let reason;try{await W('paint-'+part,async()=>{const r=await E('(()=>{const d={reason:null};return {ok:('+visibleControl+')('+Q(sel)+','+Q(text)+',d,('+viewportFixedBackdrop612+')),reason:d.reason}})()');reason=r?.reason;return r?.ok===true})}catch(e){record('paint-refused-'+part+'-'+(/^[a-z-]{1,64}$/.test(reason??'')?reason:'unknown'));throw e}}
 let axCount=0
 const ax=async(r,label)=>{await show(trigger(r));const a=await host.axName(trigger(r)),fault=axFailure614(a,`${r.name} ${r.selector} ${label}`);C(fault===null,'ax-'+(fault??'unknown')+'-'+r.role);axCount++}
 const verifyRow=async(r,engine=true)=>{const label=labels614[r.status];C(await E('('+roleRow614+')('+Q(r)+','+Q(label)+')'),'row-'+r.role)
  for(const [part,sub,text] of [['role','.role-status',label],['badge','.model-picker-status',label],['title','.model-picker-copy strong',r.name],['selector','.model-picker-copy small',r.selector]])await paint(row(r)+' '+sub,text,r.role+'-'+part)
  if(r.passport){await paint(row(r)+' .model-passport summary','Selected model passport',r.role+'-passport');await click(row(r)+' .model-passport summary');await W('passport-open',()=>E('document.querySelector('+Q(row(r)+' .model-passport')+').open'));await paint(row(r)+' .model-passport dd:first-of-type',r.passport,r.role+'-passport-id');await click(row(r)+' .model-passport summary');await W('passport-closed',()=>E('!document.querySelector('+Q(row(r)+' .model-passport')+').open'))}
  if(engine)await ax(r,label)
 }
 const all=async engine=>{for(const r of cases614)await verifyRow(r,engine);C(await E('('+warningRows614+')()'),'warning-contract')
  const w='.settings-secret-warning[role="status"] small',texts=await E('[...document.querySelectorAll('+Q(w)+')].map((e,i)=>({i,text:e.textContent})).filter(x=>x.text.startsWith("model-role: "))')
  C(texts.length===2&&texts.every(x=>Number.isSafeInteger(x.i)&&x.i>=0&&x.i<32&&x.text.length<200),'warning-matrix');for(const t of texts)await paint(w+':nth-of-type('+(t.i+1)+')',t.text,'warning-'+(t.text.includes('Роль plan:')?'plan':'commit'))
 }
 await all(true);C(axCount===6,'ax-count');record('six-native-role-paints-and-ax')
 // The unresolved raw :high selector can explicitly pick its qualified, healthy route.
 const slow=cases614.find(r=>r.role==='slow'),sel=row(slow),search=sel+' .model-picker-search input',option=sel+' .model-picker-options [role=option]'
 await click(trigger(slow));await W('picker-search-focus',()=>E('document.activeElement===document.querySelector('+Q(search)+')'));await host.text('my-proxy/anthropic/claude-opus-5')
 await W('picker-exact-option',()=>E('(()=>{const a=document.querySelectorAll('+Q(option)+');return a.length===1&&a[0].querySelector("small")?.textContent==="my-proxy/anthropic/claude-opus-5"&&a[0].getAttribute("aria-selected")==="false"})()'))
 for(const [part,sub,text] of [['option-name','strong','Proxy Opus'],['option-selector','small','my-proxy/anthropic/claude-opus-5'],['option-status','.model-picker-option-status','available']])await paint(option+' '+sub,text,part)
 C(await E('document.activeElement===document.querySelector('+Q(search)+')'),'picker-key-focus');await host.key('Enter')
 await W('explicit-draft',()=>E('document.querySelector('+Q(trigger(slow)+' .model-picker-copy small')+')?.textContent==="my-proxy/anthropic/claude-opus-5:high"&&document.querySelector('+Q(trigger(slow)+' .model-picker-status')+')?.textContent==="available"&&document.querySelector('+Q(sel+' .role-status')+')?.textContent==="Resolved by OMP"&&document.querySelector('+Q(sel+' .model-passport dd')+')?.textContent==="my-proxy/anthropic/claude-opus-5"'))
 await paint(trigger(slow)+' .model-picker-copy small','my-proxy/anthropic/claude-opus-5:high','draft-selector');await paint(trigger(slow)+' .model-picker-status','available','draft-badge');await state(v=>v.keys===1&&v.pending===0);record('explicit-qualified-draft-preserved-effort')
 await click(panel+' .settings-actions button.secondary');await W('settings-cancelled',()=>E('!document.querySelector('+Q(panel)+')&&document.hasFocus()'));C(equal(await fixture.verify(),baseline),'cancel-disk-audit')
 await open();await all(true);C(axCount===12,'ax-count');record('reopen-original-six-native-roles')
 await canary(2);C(equal(await fixture.verify(),baseline)&&!(await ownedReceiverPids(host.pid,receiver)).length&&await E('!document.querySelector(".terminal-tab,.xterm")'),'final-disk-audit')
 await bindOwned(2);const final=await state(v=>v.proofs===2&&v.keys===1&&v.pending===0);record('no-writes-or-pty')
 return {status:'passed',actualRustSettingsSnapshot:true,roleCases:6,oppositeDuplicateOrder:true,engineAccessibility:windows?'webview2-cdp-engine':'webkit-webdriver-computed-label',engineNamesChecked:axCount,platformScreenReaderTree:false,explicitDraft:true,rawSettingsAndConfigUnchanged:true,startupPrivateSettingsVerified:true,startupSettingsCtimeChanged:baseline.settingsCtimeChanged,metadataReads:baseline.counts,observedIpc:final.counts,actualPtys:0,officialCli:false,provider:false,offlineNetwork:true,offlineColdLoadTested:false,installer:false}
}
