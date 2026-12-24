import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { appendFile, lstat, mkdir, readlink, open, readFile, readdir, realpath, utimes, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ps, requireThat, until, windows } from './host.mjs'

export const product592 = '2deb68eb35c73f12167dcce33d062a1d7bb63ad4'
export const tree592 = '5b115107d2f3ef7c696356dbdee96e7af770a0a2'
export const witness592 = 'dot/proof-saved-work-subset-native-r3'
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

export async function seedRefresh592(workspace,dir,settings,receiver) {
  const second=join(dirname(workspace),'workbench');await mkdir(second)
  const cfg={ompExecutable:receiver,sessionRoot:dir,recentWorkspaces:[workspace,second],favoriteWorkspaces:[],
    lastWorkspace:workspace,workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{},
    primaryProviderPins:[],proxyProviders:[],railMode:'expanded',desktopTheme:'dark',desktopUpdatePrereleases:false,
    completedAnswersExpandFill:false,language:'en',appFontFamily:'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
    appFontSize:16,terminalFontFamily:'"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, monospace',
    terminalFontSize:14,providerEnvKeys:[]}
  const cfgBytes=Buffer.from(JSON.stringify(cfg,null,2))
  await writeFile(settings,cfgBytes,{flag:'wx'})
  const rows=[],shared=randomUUID(),day=Date.UTC(2026,1,16,12)
  for(const [i,key] of ['a1','b1'].entries()){
    const cwd=i===0?workspace:second,id=shared,ms=day-i*60000,ts=new Date(ms).toISOString()
    const old='Work note',next=old,path=join(dir,key+'.jsonl')
    const bytes=title=>Buffer.from(JSON.stringify({type:'session',version:3,id,timestamp:ts,cwd,title,titleSource:'user'})+'\n'+
      JSON.stringify({type:'message',id:'msg-'+key,parentId:null,timestamp:ts,message:{role:'user',timestamp:ms,
        content:[{type:'text',text:old}]}})+'\n')
    const before=bytes(old),after=bytes(next);await writeFile(path,before,{flag:'wx'})
    await utimes(path,ms/1000,ms/1000)
    rows.push({key,id,cwd,path,old,next,ms,createdAt:ts,before,after,stamp:await fileStamp(path)})
  }
  return {workspace,second,dir,settings,cfg,cfgBytes,settingsSeed:await fileStamp(settings,false),rows}
}
export async function files592(f,n,changed=false){
  const ds=await readdir(f.dir,{withFileTypes:true}),leases=f.rows.slice(0,n).map(x=>x.key+'.jsonl.omp-desktop.lock')
  const expected=[...f.rows.map(x=>x.key+'.jsonl'),...leases].sort()
  check(ds.every(e=>e.isFile()) && equal(ds.map(e=>e.name).sort(),expected),'history-entries')
  for(const r of f.rows){
    check((await readFile(r.path)).equals(changed?r.after:r.before) &&
      await fileStamp(r.path)===(changed&&r.changedStamp?r.changedStamp:r.stamp),'history-changed')
  }
  // An active Windows lock may deny reading it. Never read or log owner tokens.
  return Promise.all(leases.map(async name=>{const stat=await info(join(f.dir,name));check(stat.isFile()&&stat.size>0n,'lease-empty');return stamp(stat)}))
}
async function receiptSet592(root,desktopPid,receiver,expected){
  const fs=(await readdir(root,{withFileTypes:true})).filter(e=>e.name.startsWith('refresh-592-terminal-'))
  check(fs.length<=expected.length && fs.every(e=>e.isFile()),'receipts')
  if(fs.length!==expected.length)return false
  const pids=new Map(), term={}
  for(const e of fs){
    const body=await readFile(join(root,e.name),'utf8')
    if(!body.endsWith('\n'))return false
    const id=/^refresh-592-terminal-([1-9]\d*)-\d+$/.exec(e.name),row=/^([1-9]\d*) (a1|b1)\r?\n$/.exec(body)
    check(id && Number(id[1])===desktopPid && row && expected.includes(row[2]) && !pids.has(row[2]),'owned-resume')
    pids.set(row[2],Number(row[1]));term[row[2]]=e.name.slice('refresh-592-'.length)
  }
  const actual=await ownedReceiverPids(desktopPid,receiver)
  return actual.length===pids.size && new Set(pids.values()).size===pids.size &&
    [...pids.values()].every(pid=>actual.includes(pid)) && {owners:Object.fromEntries(pids),term}
}
// CDP asks for a by-value result. Never return a React-owned DOM element.
export function ready592(){
  const q=selector=>document.querySelector(selector)
  return document.hasFocus() && !q('.terminal-tab') && q('button[title="Refresh list"]')?.disabled===false &&
    !!q('.project-item[aria-label^="workbench,"]') && !!q('.session-select[aria-label="Work note"]')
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


export function visibleControl(css,expected,focus=false,diagnostic=null,viewportBoundary=null){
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
 if(expected!==null){
   if(e.innerText!==expected)return fail('label-text')
   if(!glyph(e,true))return fail('glyph')
   const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
   for(let n=walker.nextNode();n;n=walker.nextNode()){
     if(!n.nodeValue.trim())continue;const p=n.parentElement,s=getComputedStyle(p),fg=cssColor(s.webkitTextFillColor||s.color)
     if(!fg||fg[3]!==1)return fail('actual-ink-format-or-alpha')
     if(!(parseFloat(s.fontSize)>=10))return fail('actual-font-size')
     for(let v=p;v;v=v.parentElement){const cs=getComputedStyle(v);if(Number(cs.opacity)!==1||!noEffect(cs.filter)||!noEffect(cs.maskImage)||!noEffect(cs.webkitMaskImage)||!noEffect(cs.clipPath)||!noEffect(cs.webkitClipPath)||cs.mixBlendMode!=='normal')return fail('actual-ancestor-effect')}
     const range=document.createRange();let offs=0
     for(const ch of n.nodeValue){const at=offs;offs+=ch.length;if(!ch.trim())continue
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
 if(!focus)return true
 if(document.activeElement!==e||!e.matches(':focus-visible'))return fail('focus-target')
 const ring=outline(e);if(!Object.values(ring).every(Boolean))return fail('outline-'+Object.keys(ring).find(k=>!ring[k]))
 return true
}

// Narrow admission of the stock native check indicators, including both
// unfocused states. DOM :checked and a keyboard outline alone do not prove
// that the platform is drawing distinct checked/unchecked controls. Refuse a
// CSS replacement, a suppressed native appearance, and non-ordinary geometry.
// This is a computed native-appearance witness, not a raster pixel assertion.
export function nativeCheckboxes612(expected,unfocused=false,viewportBoundary=null){
 const rows=[...document.querySelectorAll('.saved-work-tab-choice')]
 if(!document.hasFocus()||document.fonts.status!=='loaded'||rows.length!==2||expected.length!==2)return false
 const plain=v=>typeof v!=='string'||v.trim()===''||v.trim()==='none'
 const normalZoom=v=>typeof v!=='string'||v===''||v==='normal'||v==='1'
 const ordinaryClip=v=>typeof v!=='string'||v.trim()===''||v.trim()==='auto'
 const nativeAppearance=v=>['auto','checkbox'].includes(v.trim().toLowerCase())
 const clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x)
 return rows.every((r,i)=>{
  const choices=r.querySelectorAll('input'),e=choices[0]
  if(r.tagName!=='LABEL'||choices.length!==1||!(e instanceof HTMLInputElement)||e.type!=='checkbox'||e.disabled||e.hidden||e.indeterminate||e.checked!==expected[i]||e.matches(':checked')!==expected[i]||e.labels.length!==1||e.labels[0]!==r||e.closest('.saved-work-tab-choice')!==r||(unfocused&&document.activeElement===e))return false
  const boundary=typeof viewportBoundary==='function'?viewportBoundary(e):null
  const s=getComputedStyle(e)
  // Older WebKit can expose only the prefixed spelling. An exposed spelling
  // with 'none' or any other appearance is a rejection, never the fallback.
  const values=[s.getPropertyValue('appearance'),s.getPropertyValue('-webkit-appearance')].filter(v=>v.trim()!=='')
  if(!values.length||!values.every(nativeAppearance))return false
  // Stock chooser does not override the OS/engine checkbox accent. If this
  // engine implements accent-color, it must resolve to the stock system tint.
  // Never claim a sampled RGBA value for the platform-painted "auto" accent.
  const accent=s.getPropertyValue('accent-color').trim()
  if(accent!==''&&accent!=='auto')return false
  if(typeof CSS!=='undefined'&&CSS.supports?.('accent-color','auto')&&!accent)return false
  if(s.backgroundImage!=='none'||s.boxShadow!=='none'||s.pointerEvents==='none')return false
  const clip={left:0,top:0,right:innerWidth,bottom:innerHeight}
  for(let a=e;a;a=a.parentElement){
   const c=getComputedStyle(a)
   if(c.display==='none'||c.visibility!=='visible'||Number(c.opacity)!==1||c.mixBlendMode!=='normal'||
      [c.transform,c.scale,c.rotate,c.translate,c.filter,c.backdropFilter,c.webkitBackdropFilter,c.clipPath,c.webkitClipPath,c.maskImage,c.webkitMaskImage,c.perspective].some(v=>!plain(v))||
      !ordinaryClip(c.clip)||!normalZoom(c.zoom)||!['','visible','auto'].includes(c.contentVisibility??''))return false
   if(a===e||(boundary&&a!==boundary&&a.contains(boundary)))continue
   const x=clipped(c.overflowX),y=clipped(c.overflowY)
   if(x||y){const b=a.getBoundingClientRect(),l=b.left+a.clientLeft,t=b.top+a.clientTop
    if(x){clip.left=Math.max(clip.left,l);clip.right=Math.min(clip.right,l+a.clientWidth)}
    if(y){clip.top=Math.max(clip.top,t);clip.bottom=Math.min(clip.bottom,t+a.clientHeight)}
   }
  }
  const b=e.getBoundingClientRect()
  if(e.getClientRects().length!==1||![b.left,b.right,b.top,b.bottom,b.width,b.height].every(Number.isFinite)||b.width<11||b.height<11||b.left<clip.left||b.right>clip.right||b.top<clip.top||b.bottom>clip.bottom)return false
  // Ordinary unoccluded native control: the center and four interior samples
  // must hit the exact input itself (not its associated text or label).
  return [[.5,.5],[.2,.2],[.8,.2],[.2,.8],[.8,.8]].every(([fx,fy])=>document.elementFromPoint(b.left+b.width*fx,b.top+b.height*fy)===e)
 })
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
 if(window.__sw612Startup||window.__sw612)return false
 const state={phase:'waiting',frames:0,sample:null}
 window.__sw612Startup=state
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

// Forward only admitted requests; inspect native JSON via a response clone, never
// substitute a successful response, change a request or replay an IPC. An unadmitted
// operation remains unsent, latches a failure, and cannot trigger Tauri retry.
export function observe(f){
 const api=window.__TAURI_INTERNALS__,fetch0=window.fetch,warn0=console.warn,ls=localStorage,p=Storage.prototype,k='omp-desktop:saved-work-tabs-v2',set=p.setItem,remove=p.removeItem,clear=p.clear,get=p.getItem
 if(window.__sw612||!api?.convertFileSrc||!api?.invoke||typeof fetch0!=='function'||typeof warn0!=='function'||ls.getItem(k)!==null)return false
 const uri=api.convertFileSrc('sw612','ipc');if(!uri.endsWith('/sw612'))return false;const prefix=uri.slice(0,-5)
 const norm=v=>v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(norm):Object.fromEntries(Object.keys(v).sort().map(k=>[k,norm(v[k])]))
 const eq=(x,y)=>JSON.stringify(norm(x))===JSON.stringify(norm(y)),keys=(obj,x)=>obj&&eq(Object.keys(obj).sort(),x.split(' ').sort())
 const records=[],captures=[],writes=[],starts=[],attached=[],readPaths=[],gestures=[]
 let permits=null,fault=null,pending=0,background=0,projectSaves=0,proofs=0,receipts=null,canary=false,lastSelection=0
 const bad=c=>{fault??=c},deny=code=>{bad(code);return new Promise(()=>{})}
 const snapshot=()=>Reflect.apply(get,ls,[k])
 const handle=function(...args){
  if(args[0]===k){if(this!==ls||writes.length>=2||typeof args[1]!=='string'||args[1].length>12000){bad('storage-set');throw Error('refused storage')}writes.push(args[1])}return Reflect.apply(set,this,args)
 }
 const rm=function(...args){if(args[0]===k)bad('storage-remove');return Reflect.apply(remove,this,args)},cl=function(...args){bad('storage-clear');return Reflect.apply(clear,this,args)}
 const warn=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad('protocol-fallback');return Reflect.apply(warn0,this,a)}
 const eqp=(x,y)=>typeof x==='string'&&typeof y==='string'&&(f.windows?x.replaceAll('\\','/').toLowerCase()===y.replaceAll('\\','/').toLowerCase():x===y)
 const byId=id=>starts.find(x=>x.terminalId===id)
 const allowedEvent=ev=>ev==='pty-exit'||starts.some(x=>ev==='pty-output:'+x.terminalId)
 const knownArgs=(cmd,a)=>{
   if(cmd==='plugin:event|listen')return !receipts&&allowedEvent(a.event)&&Number.isSafeInteger(a.handler)&&a.handler>=0&&keys(a,'event target handler')&&eq(a.target,{kind:'Any'})
   if(cmd==='plugin:event|unlisten')return !receipts&&allowedEvent(a.event)&&Number.isSafeInteger(a.eventId)&&keys(a,'event eventId')
   if(cmd==='plugin:window|is_focused')return eq(a,{label:'main'})
   if(cmd==='plugin:window|set_progress_bar')return eq(a,{label:'main',value:{status:'none'}})
   if(['desktop_update_status','check_omp_update','load_omp_config'].includes(cmd))return eq(a,{}) && (cmd!=='load_omp_config'||!receipts)
   if(cmd==='sample_resource_health')return keys(a,'workspacePath') && (a.workspacePath===null||f.rows.some(x=>eqp(x.cwd,a.workspacePath)))
   if(cmd==='read_project_launch_declaration')return !receipts&&keys(a,'path workspaceKey')&&f.rows.some(x=>eqp(x.cwd,a.path)&&eqp(x.cwd,a.workspaceKey))
   if(cmd==='read_project_git_checkout')return !receipts&&keys(a,'workspacePath')&&f.rows.some(x=>eqp(x.cwd,a.workspacePath))
   if(cmd==='read_session_answers'){const r=f.rows.find(x=>eqp(x.filePath,a.path));if(receipts||!keys(a,'path')||!r||!starts.some(x=>x.key===r.key)||readPaths.length>=4)return false;readPaths.push(r.key);return true}
   if(cmd==='resize_terminal')return !receipts && keys(a,'terminalId cols rows')&&byId(a.terminalId)&&[a.cols,a.rows].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=1000)
   if(cmd==='attach_terminal'){const v=a.request;if(receipts||!keys(a,'request')||!keys(v,'terminalId attachmentId generation afterSeq')||!byId(v.terminalId)||attached.includes(v.terminalId)||v.generation!==null||v.afterSeq!==null||typeof v.attachmentId!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(v.attachmentId))return false;attached.push(v.terminalId);return true}
   return false
 }
 const route=async function(...args){
  const u=typeof args[0]==='string'?args[0]:args[0]?.url
  let c,a;try{if(typeof u!=='string'||!u.startsWith(prefix)||args[1]?.method!=='POST'||typeof args[1].body!=='string')return deny('transport-shape');c=decodeURIComponent(u.slice(prefix.length));a=JSON.parse(args[1].body)}catch{return deny('transport-json')}
  let rule=null
  if(c==='start_terminal'){
    const i=records.length,r=f.rows[i],v=a.request
    if(receipts||i>=2||permits!=='start-'+i||!r||!keys(a,'request')||!keys(v,'cwd resumePath cols rows args forceSessionLease')||!eqp(v.cwd,r.cwd)||!eqp(v.resumePath,r.filePath)||v.cols!==120||v.rows!==36||v.args!==null||v.forceSessionLease!==false)return deny('launch-shape')
    records.push(r.key);permits=null;rule=v=>{if(!v||!/^terminal-[1-9]\d*-\d+$/.test(v.terminalId)||byId(v.terminalId)||!eqp(v.cwd,r.cwd)||!Number.isSafeInteger(v.processId)||v.processId<1)return bad('launch-result');starts.push({key:r.key,terminalId:v.terminalId,pid:v.processId})}
  }else if(c==='save_workspace_selection'){
    if(receipts||permits!=='project'||!keys(a,'path')||!eqp(a.path,f.rows[1].cwd)||++projectSaves!==1)return deny('project-selection')
    permits=null
  }else if(c==='capture_saved_work_tab_stamps'){
    const i=captures.length,rows=i===0?f.rows:i===1?[f.rows[0]]:[],kind=i===0?'all':'subset'
    if(!receipts||!rows.length||permits!==kind||gestures.at(-1)!==kind||!keys(a,'requests')||!eq(a.requests,rows.map(r=>({terminalId:receipts[r.key],id:r.id,cwd:r.cwd,filePath:r.filePath,createdAt:r.createdAt}))))return deny('capture-shape')
    permits=null;const cap={kind,requests:a.requests,result:null};captures.push(cap)
    rule=v=>{if(!eq(v,rows.map(r=>r.native)))bad('capture-result');else cap.result=v}
  }else if(c==='plugin:app|version'){
    if(!canary||!eq(a,{}))return deny('canary-shape');canary=false;rule=v=>{if(v!=='0.11.10')bad('canary-result');else proofs++}
  }else if(background++>600||!knownArgs(c,a))return deny('unadmitted-'+(typeof c==='string'&&/^[a-z_]{1,48}$/.test(c)?c:'route'))
  pending++
  try{
    const reply=await Reflect.apply(fetch0,this,args)
    if(reply?.headers?.get('Tauri-Response')!=='ok')bad('native-error')
    else if(rule){if(reply.headers.get('content-type')?.split(';')[0]!=='application/json')bad('native-type');else rule(await reply.clone().json())}
    return reply
  }catch(e){bad('native-dispatch');throw e}finally{pending--}
 }
 console.warn=warn;window.fetch=route;p.setItem=handle;p.removeItem=rm;p.clear=cl
 const installed=()=>window.fetch===route&&console.warn===warn&&p.setItem===handle&&p.removeItem===rm&&p.clear===cl&&p.getItem===get
 document.addEventListener('click',e=>{const b=e.target.closest?.('button')
  if(!b||!b.matches('.saved-work-chooser-save,.saved-work-tabs-actions button:first-child'))return
  const kind=b.matches('.saved-work-chooser-save')?'subset':'all'
  if(!e.isTrusted||!document.hasFocus()||permits!==kind||gestures.length>=2)bad('untrusted-save');else gestures.push(kind)
 },true)
 window.__sw612=Object.freeze({
  arm(kind){if(fault||permits!==null||!installed()||!['start-0','start-1','project','all','subset'].includes(kind))return false;permits=kind;return true},
  own(v){if(receipts||!installed()||fault||starts.length!==2||attached.length!==2||projectSaves!==1||permits!==null||!starts.every(x=>v[x.key]===x.terminalId))return false;receipts=v;return true},
  test(){if(fault||canary||!installed()||proofs>=2)return false;canary=true;api.invoke('plugin:app|version').catch(()=>bad('canary'));return true},
  get(){return {installed:installed(),fault,pending,permits,proofs,starts,attached,captures,gestures,writes,raw:snapshot(),projectSaves}}
 })
 return installed()
}
export function rawFor(rows){return JSON.stringify(rows.map(r=>({id:r.id,filePath:r.filePath,cwd:r.cwd,createdAt:r.createdAt,fileStamp:r.native})))}
export function verifyState(v,rows,term,n){
 if(v?.installed!==true||v.fault!==null||v.pending!==0||v.permits!==null||v.proofs<1||v.projectSaves!==1||v.starts.length!==2||v.attached.length!==2||v.captures.length!==n||v.writes.length!==n||v.gestures.length!==n)return false
 if(!equal(v.starts.map(x=>[x.key,x.terminalId]),rows.map(r=>[r.key,term[r.key]]))||!equal(v.attached,rows.map(r=>term[r.key]))||!v.starts.every(x=>Number.isSafeInteger(x.pid)&&x.pid>0))return false
 const expected=[rows,rows.slice(0,1)].slice(0,n)
 return v.raw===(n?rawFor(expected.at(-1)):null)&&expected.every((set,i)=>v.gestures[i]===(i?'subset':'all')&&v.captures[i].kind===v.gestures[i]&&v.writes[i]===rawFor(set)&&equal(v.captures[i].result,set.map(r=>r.native))&&equal(v.captures[i].requests,set.map(({key,id,cwd,filePath,createdAt})=>({terminalId:term[key],id,cwd,filePath,createdAt}))))
}
function windowsGenerations(paths){
 check(windows&&paths.length===2&&paths.every((p,i)=>isAbsolute(p)&&p.endsWith(i?'b1.jsonl':'a1.jsonl')),'generation-paths')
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
 const stamps=result.split(/\r?\n/);check(stamps.length===2&&stamps.every(s=>/^windows:\d+:[1-9]\d*:[1-9]\d*$/.test(s)),'os-generation');return stamps
}

export async function refresh592({host,root,settings,exe,receiver,record,fixture:f,bindOwned}){
 check(Number.isSafeInteger(host.pid)&&host.pid>0&&host.engine===(windows?'WebView2':'WebKitGTK'),'host')
 bringOwnedForeground(host,exe);await host.resize(1400,880)
 const E=s=>host.evaluate(s),W=(code,fn)=>until('refresh-592-'+code,fn),Q=s=>JSON.stringify(s),ev=(fun,...v)=>'('+fun+')('+v.map(Q).join(',')+')'
 const show=async sel=>{check(await E('(()=>{const a=document.querySelectorAll('+Q(sel)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});return true})()'),'show')}
 const paint=async(sel,val,key=false)=>{
   const where=sel==='.saved-work-chooser h2'?'chooser-title':sel.includes('.saved-work-tab-choice')?'choice':sel.includes('.saved-work-chooser-save')?'save':sel.includes('.saved-work-chooser')?'chooser':sel.includes('.saved-work-tabs-list')?'saved-list':'opener'
   let last=null
   try{return await W('paint',async()=>{
     last=await E('(()=>{const d={reason:null};const ok=('+visibleControl+')('+Q(sel)+','+Q(val)+','+Q(key)+',d,('+viewportFixedBackdrop612+'));return {ok,reason:d.reason}})()')
     return last?.ok===true
   })}catch(error){
     const reason=typeof last?.reason==='string'&&/^[a-z-]{1,60}$/.test(last.reason)?last.reason:'unknown'
     record('paint-refused-'+where+'-'+reason);throw error
   }
 }
 const click=async sel=>{await show(sel);await W('click-target',()=>E('(()=>{const a=document.querySelectorAll('+Q(sel)+');if(a.length!==1)return false;const e=a[0],r=e.getBoundingClientRect();return !e.disabled&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'));await host.click(sel)}
 const read=()=>E('window.__sw612.get()'),arm=async kind=>check(await E('window.__sw612.arm('+Q(kind)+')'),'arm')
 const keyTo=async sel=>{for(let i=0;i<8;i++){if(await E('document.activeElement===document.querySelector('+Q(sel)+')')){await paint(sel,null,true);return}await host.key('Tab')}throw Error('refresh-592-key-target')}
 await W('shell',()=>E('('+origin+') && '+appTitle+' && ('+ready592+')()'))
 check((await readFile(settings)).equals(f.cfgBytes)&&await fileStamp(settings,false)===f.settingsSeed,'settings-seed');await files592(f,0)
 const win=windows?windowsGenerations(f.rows.map(r=>r.path)):null
 const rows=await Promise.all(f.rows.map(async (r,i)=>{const s=await info(r.path);check(s.isFile()&&s.nlink===1n&&(windows||s.ino>0n&&s.birthtimeNs>0n),'os-generation')
   const native=windows?win[i]:['unix',s.dev,s.ino,s.birthtimeNs].join(':')
   return {id:r.id,cwd:r.cwd,createdAt:r.createdAt,filePath:r.path,key:r.key,title:r.old,native}}))
 check(rows[0].id===rows[1].id&&rows[0].filePath!==rows[1].filePath&&rows[0].cwd!==rows[1].cwd&&rows[0].native!==rows[1].native,'distinct')
 // No native IPC is issued by the boundary; the existing ACL denies the
 // product's automatic startup updater check. Only after all persistent
 // registrations and zero transient callbacks can the strict observer start.
 const reportStartup=async()=>{
  const v=await E('window.__sw612Startup??null')
  const known=['waiting','installed','startup-timeout','observer-false','snapshot-exception','observer-exception']
  const phase=known.includes(v?.phase)?v.phase:'unknown',sample=v?.sample
  const n=key=>Number.isSafeInteger(sample?.[key])&&sample[key]>=0&&sample[key]<=128?sample[key]:'unknown'
  record('startup-'+phase+'-handlers-'+n('handlers')+'-callbacks-'+n('callbacks')+'-transient-'+n('transient'))
 }
 check(await E('('+admitAfterStartup612+')('+Q({windows,rows})+',('+startupSnapshot612+'),('+observe+'),('+ready592+'))'),'startup-boundary-arm')
 try{
  await W('startup-ipc-idle',async()=>{
   const v=await E('window.__sw612Startup?.phase')
   if(['startup-timeout','observer-false','snapshot-exception','observer-exception'].includes(v))throw Error('refresh-592-startup-'+v)
   return v==='installed'
  })
 }catch(error){await reportStartup();throw error}
 await reportStartup()
 const canary=async call=>{
  try{
   check(await E('window.__sw612.test()'),'canary')
   await W('canary',async()=>{const v=await read();check(v.installed&&!v.fault,'canary-observer-fault');return v.proofs===call})
  }catch(error){
   const f=await E('(()=>{const v=window.__sw612?.get();return {installed:v?.installed===true,fault:v?.fault??null}})()')
   const code=typeof f?.fault==='string'&&/^[a-z0-9_-]{1,64}$/.test(f.fault)?f.fault:f?.installed?'none':'not-installed'
   record('canary-refused-'+code);throw error
  }
 }
 await canary(1)
 const session='.session-item:has(.session-select[aria-label="Work note"]) button[title="Resume session"]',overview='.workspace-overview-button',choose='.saved-work-tabs-choose',ordinary='.saved-work-tabs-actions button:first-child',modal='.saved-work-chooser',row='.saved-work-tab-choice',save='.saved-work-chooser-save'
 let ids
 const owned=async count=>receiptSet592(root,host.pid,receiver,rows.slice(0,count).map(x=>x.key))
 for(let i=0;i<2;i++){
  if(i===1){await arm('project');await click('.project-item[aria-label^="workbench,"]');await W('second-project',async()=>{const v=JSON.parse(await readFile(settings,'utf8'));return equal(v,{...f.cfg,lastWorkspace:v.lastWorkspace})&&comparablePath(v.lastWorkspace,windows)===comparablePath(f.second,windows)})}
  await arm('start-'+i);await click(session);ids=await W('owned-pids',()=>owned(i+1))
  await W('owned-launches',async()=>{const v=await read();check(!v.fault,'observer-'+(v.fault||'unknown'));return v.starts.length===i+1&&v.attached.length===i+1&&v.starts.every(x=>ids.owners[x.key]===x.pid&&ids.term[x.key]===x.terminalId)})
  await files592(f,i+1)
 }
 await click(overview);await show(choose);await paint(choose,'Choose tabs to save')
 const st=await fileStamp(settings),bytes=await readFile(settings),leases=await files592(f,2)
 const disk=async()=>{check(equal(await owned(2),ids),'live-pids');check(await fileStamp(settings)===st&&(await readFile(settings)).equals(bytes),'settings');check(equal(await files592(f,2),leases),'leases')}
 await W('pending-ready',async()=>{const v=await read();check(!v.fault,'observer-'+(v.fault||'unknown'));return v.pending===0});check(await E('window.__sw612.own('+Q(ids.term)+')'),'bind');await bindOwned(1,ids.owners)
 const state=async n=>W('storage-'+n,async()=>{const v=await read();check(!v.fault,'observer-'+(v.fault||'unknown'));return verifyState(v,rows,ids.term,n)})
 await state(0);await arm('all');await click(ordinary);await state(1);await disk();record('both-live-baseline-rust-stamps-stored')
 const input=i=>row+':nth-child('+(i+1)+') input',label=(i,which)=>row+':nth-child('+(i+1)+') '+which
 const checked=(a,b,unfocused=false)=>W('native-checkbox-indicator',()=>E('('+nativeCheckboxes612+')('+Q([a,b])+','+Q(unfocused)+',('+viewportFixedBackdrop612+'))'))
 for(let cycle=0;cycle<2;cycle++){
  await click(choose);await W('modal',()=>E('document.activeElement===document.querySelector('+Q(modal)+') && document.querySelector('+Q(modal)+')?.getAttribute("aria-modal")==="true"'))
  await paint(modal+' h2','Choose tabs to save');await checked(false,false,true)
  for(const [i,r] of rows.entries()){await paint(label(i,'strong'),r.title);await paint(label(i,'small:nth-of-type(1)'),r.cwd);await paint(label(i,'small:nth-of-type(2)'),r.filePath)}
  await keyTo(input(cycle===0?1:0));await host.key('Space');await checked(cycle!==0,cycle===0);await paint(input(cycle===0?1:0),null,true)
  await paint(modal+' [role=status]','Selected: 1 of 16');await state(1)
  if(cycle===0){await keyTo(modal+' footer button.secondary');await checked(false,true,true);await host.key('Escape');await W('cancel',()=>E('!document.querySelector('+Q(modal)+')'));await paint(choose,'Choose tabs to save',true);await state(1);await disk();record('choose-b-cancel-old-bytes-unchanged')}
 }
 await keyTo(save);await paint(save,'Replace list (1)',true);await checked(true,false,true);await arm('subset');await host.key('Enter')
 await W('committed',()=>E('!document.querySelector('+Q(modal)+')'));await state(2);await paint(choose,'Choose tabs to save',true)
 const list='.saved-work-tabs-list li';check(await E('document.querySelectorAll('+Q(list)+').length===1'),'saved-count')
 await show(list+' .recent-copy strong');await paint(list+' .recent-copy strong',rows[0].title);await paint(list+' .recent-copy small:first-of-type',rows[0].cwd)
 await canary(2);await state(2);await disk();await bindOwned(2,ids.owners)
 record('select-a-real-single-request-generation-result-both-live')
 return {status:'passed',realDesktopIpc:true,actualPtys:2,sameSyntheticSessionIdAcrossTwoProjects:true,independentBothFileGenerations:true,saveAllBaselineCaptures:1,selectedOnlyCaptures:1,savedTabs:1,omittedB:true,nativeCheckboxAppearanceAndUnfocusedSelection:true,oldBytesPreservedOnCancel:true,initialAndFinalLeasesAndReceiversMatched:true,syntheticReceiver:true,realOfficialCli:false,provider:false,installer:false}
}
