// Private witness, not product code. Native input only; evaluation is read-only.
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join, win32, posix } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { until, windows, requireThat, ps } from './host.mjs'

const ck=(ok,name)=>requireThat(ok,'path-probe-'+name)
const at=(path)=>lstat(path,{bigint:true})
const meta=s=>({dev:s.dev,ino:s.ino,size:s.size,mode:s.mode,mtime:s.mtimeNs,ctime:s.ctimeNs})
const ordered=x=>[...x].sort()
export const sameRows=(got,want)=>Array.isArray(got)&&equal(ordered(got),ordered(want))
const lex=(p,win)=>{const k=p.replaceAll('\\','/').replace(/\/+$/,'');return win?k.toLowerCase():k}

export function plan(root,win) {
  const P=win?win32:posix, p=(...s)=>P.join(root,...s)
  const home=p('workspace'), folder=p('projects')
  const a=win?p('projects','Client A','App').replaceAll('\\','/')+'/':p('projects','A','literal\\name','App')
  const b=win?p('projects','Client A','App tools'):p('projects','B','literal','name','App')
  const c=win?p('projects','Client A','App','server'):p('projects','C','"Quoted"','App')
  const d=win?p('projects','Cafe\u0301'):null
  const quoted=u=>'"'+u.replaceAll('/','\\').replace(/[\\]+$/,'').toUpperCase()+'\\'+'"'
  const all=[home,a,b,c,...(d?[d]:[])]
  ck((win?/^[a-z]:[\\/]/i.test(root):root.startsWith('/'))&&new Set(all.map(v=>lex(v,win))).size===all.length,'fixture-identities')
  const checks=win?[
    ['quoted-target',quoted(a),[a],[]],
    ['quoted-sibling',quoted(b),[b],[]],
    ['nearby-fold','client a/app',[a,b,c],[a]], // base stores a with '/', other paths with '\'
    ['unicode-lookalike','"'+d.normalize('NFC')+'"',[],[]],
    ['unicode-exact','"'+d+'"',[d],[]],
  ]:[
    ['literal-backslash','literal\\name',[a],[a]],['directory-slash','literal/name',[b],[b]],
    ['literal-quotes','"Quoted"',[c],[c]],['common-name','App',[a,b,c],[a,b,c]],
    ['negative','absent-fixture-path',[],[]],
  ]
  return {home,folder,all,a,b,c,d,checks}
}

// Seed complete persisted wire fields; a Rust save may reformat JSON but cannot
// silently discard a key, change unrelated values, normalize the chosen spelling
// or modify recentWorkspaces. providerEnv is intentionally never serialized.
export async function makeFixture(root,receiver) {
  const f=plan(root,windows)
  await mkdir(f.folder,{mode:0o700})
  for(const path of f.all.slice(1)) await mkdir(path,{recursive:true,mode:0o700})
  const canonical=await Promise.all(f.all.map(async p=>{
    const clean=(windows?win32:posix).normalize(p).replace(/[\\/]+$/,'')
    ck((await at(clean)).isDirectory(),'fixture-directory')
    const r=await realpath(clean);ck(lex(r,windows).startsWith(lex(root,windows)+'/'),'fixture-boundary')
    return lex(r,windows)
  }))
  ck(new Set(canonical).size===f.all.length,'canonical-collision')
  if(windows) {
    ck(!(await readdir(f.folder)).includes('Café'),'unexpected-composed-directory')
    try{await lstat(f.d.normalize('NFC'));ck(false,'unicode-alias')}catch(e){if(e.code!=='ENOENT')throw e}
  }
  // Existing #593 synthetic receiver, with marker-before-failure for any terminal.
  for(const [suffix,body] of [['initial',{models:[]}],['next',{models:[]}],['usage',{generatedAt:Date.now(),reports:[]}]])
    await writeFile(join(root,'clock593-'+suffix+'.json'),JSON.stringify(body),{flag:'wx'})
  const seeded={ompExecutable:receiver,sessionRoot:join(root,'sessions'),recentWorkspaces:f.all,
    favoriteWorkspaces:[],lastWorkspace:f.home,workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],
    sessionTitlePins:{},primaryProviderPins:[],proxyProviders:[],railMode:'expanded',desktopTheme:'dark',
    desktopUpdatePrereleases:false,completedAnswersExpandFill:false,language:'en',
    appFontFamily:'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',appFontSize:16,
    terminalFontFamily:'"Cascadia Code", "Cascadia Mono", "JetBrains Mono", monospace',terminalFontSize:14,
    providerEnvKeys:[]}
  return {...f,seeded}
}
export const correctSettings=(s,seed,last)=>equal(s,{...seed,lastWorkspace:last})
async function snap(path){
  const first=await at(path);ck(first.isFile(),'regular-file')
  const bytes=await readFile(path),stat=meta(await at(path))
  ck(equal(meta(first),stat)&&BigInt(bytes.length)===stat.size,'unstable-snapshot')
  return {stat,bytes}
}
export function sameSettings(prior,next,boundary){
  if(boundary==='strict')return equal(prior,next)
  if(boundary!=='startup')return false
  // Only ctime may change in a NO-WRITE startup (reapplying permissions).
  return equal({...prior,stat:{...prior.stat,ctime:next.stat.ctime}},next)
}
async function hist(root){const d=join(root,'sessions'),ns=(await readdir(d)).sort();ck(ns.length===2&&ns.every(n=>n.endsWith('.jsonl')),'history-names');return Promise.all(ns.map(async n=>[n,await snap(join(d,n))]))}
async function receiverState(root){
  const names=(await readdir(root)).filter(n=>n.startsWith('clock593-')).sort()
  ck(equal(names,['clock593-initial.json','clock593-next.json','clock593-usage.json']),'receiver-state')
  ck(!(await readdir(root)).some(n=>/^(?:terminal-|resumed-|unexpected-clock-pty$)/.test(n))&&
    (await at(join(root,'agent'))).isDirectory()&&(await readdir(join(root,'agent'))).length===0,'terminal-or-agent')
  return Promise.all(names.map(async n=>[n,await snap(join(root,n))]))
}
export async function before(root,settings,f){
  const first=await snap(settings);ck(correctSettings(JSON.parse(first.bytes),f.seeded,f.home),'seed-settings')
  return {history:await hist(root),first,receiver:await receiverState(root)}
}
export async function disk(root,settings,f,b,last,prior=null,boundary='strict'){
  const s=await snap(settings)
  ck(correctSettings(JSON.parse(s.bytes),f.seeded,last),'saved-state')
  if(prior)ck(sameSettings(prior,s,boundary),'unexpected-settings-write')
  ck(equal(await hist(root),b.history),'history-mutated')
  ck(equal(await receiverState(root),b.receiver),'receiver-mutated')
  return s
}
// Strict check includes shutdown; never assign success until both resolve.
export async function stopAndRead(stop,read){await stop();return await read()}

// Serialized read-only observation in the specific host's top-level WebView.
// Require a rendered portion of the text, not the whole ellipsized path.
export function readSurface(surface,origin) {
  if(!['rail','switcher'].includes(surface)||!['http://tauri.localhost','tauri://localhost'].includes(origin)||
     window!==window.top||![origin+'/',origin+'/index.html'].includes(location.href)||
     !(document.title==='OMP Desktop'||document.title.endsWith(' — OMP Desktop'))||!document.hasFocus()||
     document.querySelector('.terminal-tab,.xterm')||!document.querySelector('.runtime-pill.is-ready'))return null
  const rail=surface==='rail',single=(parent,sel)=>{const a=parent?.querySelectorAll(sel);return a?.length===1?a[0]:null}
  const scope=single(document,rail?'#project-rail.project-rail.is-revealed':'.project-switcher[role="dialog"][aria-modal="true"]')
  if(!scope||(rail&&document.querySelector('.project-switcher')))return null
  const field=single(scope,rail?'.project-search input[type=search]':'input[type=search]')
  const list=single(scope,rail?'#project-rail-list.project-list':'.project-switcher-results')
  const count=single(rail?scope:list,rail?'.project-search .project-search-count':':scope > [aria-live]')
  if(!field||!list||!count||count.getAttribute('aria-live')!=='polite'||(rail&&count.getAttribute('aria-atomic')!=='true'))return null
  function paints(e,decoration=null){
    for(let n=e;n;n=n.parentElement){const s=getComputedStyle(n)
      if(n.hidden||n.inert||(n!==decoration&&n.getAttribute('aria-hidden')==='true')||s.display==='none'||s.visibility!=='visible'||
          s.contentVisibility==='hidden'||Number(s.opacity)<=0)return false}
    const s=getComputedStyle(e),clear=x=>x==='transparent'||/rgba\([^)]+,\s*0(?:\.0+)?\s*\)/i.test(x)
    return !clear(s.color)&&!clear(s.getPropertyValue('-webkit-text-fill-color'))
  }
  const pointerless=[...document.querySelectorAll('body *')].filter(n=>getComputedStyle(n).pointerEvents==='none'&&paints(n))
  function available(e,requireText=false,decoration=null){
    if(!e||!paints(e,decoration)||e.getClientRects().length===0)return false
    const box=e.getBoundingClientRect()
    let l=Math.max(0,box.left),t=Math.max(0,box.top),r=Math.min(innerWidth,box.right),b=Math.min(innerHeight,box.bottom)
    for(let n=e.parentElement;n;n=n.parentElement){const css=getComputedStyle(n),a=n.getBoundingClientRect()
      if(css.overflowX!=='visible'){l=Math.max(l,a.left+n.clientLeft);r=Math.min(r,a.left+n.clientLeft+n.clientWidth)}
      if(css.overflowY!=='visible'){t=Math.max(t,a.top+n.clientTop);b=Math.min(b,a.top+n.clientTop+n.clientHeight)}
    }
    let rects=e.getClientRects()
    if(requireText){const range=document.createRange();range.selectNodeContents(e);rects=range.getClientRects()}
    for(const a of rects){
      const x0=Math.max(l,a.left),y0=Math.max(t,a.top),w=Math.min(r,a.right)-x0,h=Math.min(b,a.bottom)-y0
      if(!(w>=1&&h>=1))continue
      for(const fy of [.5,.2,.8])for(const fx of [.5,.15,.85]){
        const x=x0+w*fx,y=y0+h*fy,hit=document.elementFromPoint(x,y)
        if(!hit||!e.contains(hit))continue
        // Noninteractive overlays are skipped by the browser's hit test. Reject
        // ambiguous samples, including CSS decorative layers with pointer-events:none.
        if(pointerless.some(n=>!e.contains(n)&&!n.contains(e)&&[...n.getClientRects()].some(q=>
          q.left<=x&&x<q.right&&q.top<=y&&y<q.bottom)))continue
        return true
      }
    }
    return false
  }
  if(!available(scope)||!available(field)||field.disabled)return null
  const label=count.textContent
  // The actual rail intentionally hides its EMPTY live region using :empty.
  // Nonempty counts and the dialog's no-match message must paint text.
  if(!(rail&&!field.value&&label==='')&&(!available(count,true)||count.innerText!==label))return null
  const all=[...list.querySelectorAll(rail?'button.project-item':'button.project-switcher-result')]
  const rows=[],current=[]
  for(const button of all){
    const strong=single(button,'strong'),small=single(button,rail?'.project-copy > small':'small')
    const path=rail?button.title.split('\n')[1]:small?.textContent
    if(!path||!available(button)||button.disabled||!strong?.textContent||!available(strong,true)||
       ((!rail||field.value)&&(!small||small.textContent!==path||!available(small,true))))return null
    if(rail&&button.title.split('\n')[0]!==strong.textContent)return null
    // ARIA exposes any non-empty value except 'false' as current (including location and unknown tokens).
    const token=rail?null:button.getAttribute('aria-current')
    const selected=rail?button.classList.contains('is-active'):!!token&&token.toLowerCase()!=='false'
    if(rail&&button.getAttribute('aria-expanded')!==String(selected))return null
    if(!rail){const marks=button.querySelectorAll(':scope > svg path[d="m5 12 4 4L19 6"]')
      if(marks.length!==(selected?1:0))return null
      if(selected){const glyph=marks[0].ownerSVGElement,css=getComputedStyle(marks[0]);
        // The actual check is an open, unfilled stroke. A positive SVG viewport and a paint color do not draw a zero-width stroke.
        const width=/^([\d.]+)(?:px)?$/.exec(css.strokeWidth),w=width?Number(width[1]):NaN
        if(!glyph||!available(glyph,false,glyph)||!paints(marks[0],glyph)||!Number.isFinite(w)||w<=0||css.stroke==='none'||Number(css.strokeOpacity)<=0||
           css.stroke==='transparent'||/rgba\([^)]+,\s*0(?:\.0+)?\s*\)/i.test(css.stroke))return null}

    }
    rows.push(path);if(selected)current.push(path)
  }
  return {value:field.value,focus:document.activeElement===field,rows,label,current}
}
export function fits(v,surface,term,want,total,last,focus=true){
  if(!v||typeof last!=='string'||!last||v.value!==term||(focus&&!v.focus)||!sameRows(v.rows,want)||
     !sameRows(v.current,want.includes(last)?[last]:[]))return false
  return v.label===(surface==='rail'?(term?'Projects shown: '+want.length:''):
    want.length?'Projects: '+want.length+' of '+total:'No matching projects')
}
const literal=s=>"'"+s.replaceAll("'","''")+"'"
export async function attachUI(host,exe){
  ck(host.engine===(windows?'WebView2':'WebKitGTK')&&Number.isSafeInteger(host.pid)&&host.pid>0,'engine')
  if (windows) {
    // Activate only the exact disposable Desktop window; never send OS input.
    try {
      ps(`Add-Type -Name Window -Namespace Clock593 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Clock593.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { [void][Clock593.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)
    } catch {
      throw new Error('path-probe-foreground')
    }
  }
  await host.resize(1320,900)
}
export async function exercise({getHost,stop,open,root,exe,settings,f,b,mode,record}){
  ck(mode==='candidate'||mode==='base','mode')
  const field=s=>s==='rail'?'.project-search input':'.project-switcher input[type=search]'
  const origin=windows?'http://tauri.localhost':'tauri://localhost'
  const read=s=>getHost().evaluate('('+readSurface+')('+JSON.stringify(s)+','+JSON.stringify(origin)+')')
  let last=f.home,stable=b.first
  const state=(s,t,w,focus=true)=>until('path-probe-'+s+'-rows',async()=>fits(await read(s),s,t,w,f.all.length,last,focus))
  const active=p=>until('path-probe-active',async()=>fits(await read('rail'),'rail','',f.all,f.all.length,p,false))
  const entry=async s=>{if(s==='switcher')await getHost().click('.project-switcher-trigger');else await getHost().click(field(s));await state(s,'',f.all)}
  const type=async(s,t,w)=>{await getHost().text(t);await state(s,t,w)}
  const liveDisk=()=>disk(root,settings,f,b,last,stable)
  const startup=async()=>{
    await attachUI(getHost(),exe)
    // The default rail scrollport is only 154px tall. Exercise the normal
    // resize control in the disposable WebView; never style or scroll the DOM.
    const inc='.project-rail-resize.is-height .project-rail-resize-actions button:last-child'
    for(let attempt=0;attempt<12;attempt++){
      const needs=await getHost().evaluate("(() => {const e=document.querySelector('#project-rail-list');return e&&e.scrollHeight>e.clientHeight+1})()")
      if(!needs)break
      await getHost().click(inc)
    }
    await active(last)
    stable=await disk(root,settings,f,b,last,stable,'startup')
  }
  await startup()
  for(const s of ['rail','switcher']){
    for(const [tag,t,pos,old] of f.checks){
      const want=mode==='candidate'?pos:old
      await entry(s);await type(s,t,want);await liveDisk()
      if(s==='switcher'&&want.length!==1){
        await getHost().key('Enter');await state(s,t,want);await disk(root,settings,f,b,last,stable)
      }
      await getHost().key('Escape');await active(last);await disk(root,settings,f,b,last,stable)
      record('path-'+s+'-'+tag)
    }
  }
  // In base controls use ordinary unique text so the same physical persistence
  // and restart route is independently proven even when quoted matching is absent.
  for(const [s,t,dst] of [
    ['switcher',windows?(mode==='candidate'?f.checks[0][1]:'App tools'):f.checks[0][1],windows&&mode==='base'?f.b:f.a],
    ['rail',windows?(mode==='candidate'?f.checks[1][1]:'server'):f.checks[1][1],windows&&mode==='base'?f.c:f.b],
  ]){
    ck(dst!==last,'distinct-selection')
    await entry(s);await type(s,t,[dst]);await liveDisk()
    if(s==='switcher')await getHost().key('Enter');else await getHost().click('.project-list button.project-item')
    await active(dst)
    await until('path-probe-rust-save',async()=>correctSettings(JSON.parse((await snap(settings)).bytes),f.seeded,dst))
    const after=await disk(root,settings,f,b,dst)
    ck(!after.bytes.equals(stable.bytes),'no-persisted-transition')
    last=dst;stable=after;record('path-'+s+'-verified-save')
    const old=getHost().pid;await stopAndRead(stop,liveDisk);await open();ck(old!==getHost().pid,'same-process')
    await startup()
    record('path-'+s+'-verified-restart')
  }
  await stopAndRead(stop,liveDisk);record('path-final-stopped-readback')
  return {status:'passed',postStopStrictReadbacks:3,expectation:mode,searchFields:2,casesPerField:f.checks.length,
    uniqueRealDirectories:f.all.length,distinctPersistedTransitions:2,freshProcessReadbacks:2,
    sessionBytesAndMetadataUnchanged:true,unexpectedTerminalReceipt:false,
    realCLI:false,clipboard:false,unc:false}
}
