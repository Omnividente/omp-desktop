import { lstat,readFile,readdir,realpath,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { requireThat,until,windows,ps } from './host.mjs'

export async function readStamp(p){const s=await lstat(p,{bigint:true});if(!s.isFile())throw Error('steering-not-file');return [s.dev,s.ino,s.size,s.mtimeNs].join(':')}
const ck=(b,c)=>requireThat(b,'steering-'+c)
export const mark='# isolated synthetic steering contract\n'
const name={steer:'Directly to the agent',aside:'To a side conversation'}
const field='#operation-steeringTarget',label='label[for="operation-steeringTarget"]',row='.settings-operation-row',
  save='.workspace-settings-footer .settings-actions .primary',reset=row+' .settings-operation-actions button:first-child',
  status='.settings-save-status[role=status]',success='Submitted settings changes were saved. Later edits are not included.'
const q=s=>'document.querySelector('+JSON.stringify(s)+')'
// The CDP transport returns by value: never ask it to serialize a React-owned DOM element.
export const targetPresent=s=>q(s)+' !== null'
export function receipts(log,phase,old,next){
  if(log.length>65536||!log.endsWith('\n'))return false
  const lines=log.trim().split('\n')
  if(lines.some(s=>!/^(?:list|text|get|set|reset) (?:steer|aside)$/.test(s)))return false
  if(phase==='open')return lines.includes('list '+old)&&lines.includes('text '+old)&&lines.every(s=>s==='list '+old||s==='text '+old)
  const i=lines.indexOf(phase+' '+next)
  if(i<0||lines.filter(s=>s.startsWith('get ')).length!==1||lines.filter(s=>/^(set|reset) /.test(s)).length!==1)return false
  const pre=lines.slice(0,i),post=lines.slice(i+1)
  return pre.includes('list '+old)&&pre.includes('text '+old)&&pre.at(-1)==='get '+old &&
    pre.every(s=>s==='list '+old||s==='text '+old||s==='get '+old) &&
    post.includes('list '+next)&&post.includes('text '+next)&&post.every(s=>s==='list '+next||s==='text '+next)
}
export function observeSteering(){
  const api=window.__TAURI_INTERNALS__,original=window.fetch,warn=window.console.warn,trace=[],tag='steering-native-observer'
  if(typeof original!=='function'||typeof warn!=='function'||typeof api?.convertFileSrc!=='function'||window.__steeringRead)return false
  const base=api.convertFileSrc(tag,'ipc');if(!base.endsWith('/'+tag))return false
  const prefix=base.slice(0,-tag.length)
  let bad=0,pending=0
  const add=s=>{if(trace.length<16)trace.push(s);else bad++}
  const guard=function(...a){if(a[0]==='IPC custom protocol failed, Tauri will now use the postMessage interface instead')bad++;return Reflect.apply(warn,this,a)}
  // Only 100% synthetic controls are observed. No request headers, keys or response bodies are inspected.
  document.addEventListener('change',e=>{if(e.target.matches('#operation-steeringTarget')){
    if(!e.isTrusted||!document.hasFocus())bad++;else add('change:'+e.target.value)
  }},true)
  document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return
    const action=b.matches('.workspace-settings-footer .settings-actions .primary')?'save':
      b.matches('.settings-operation-row .settings-operation-actions button:first-child')?'reset':null
    if(action){if(!e.isTrusted||b.disabled||!document.hasFocus())bad++;else add('click:'+action)}
  },true)
  const safe=new Set(['load_omp_config','check_omp_update','desktop_update_status','sample_resource_health','read_project_launch_declaration',
    'read_project_git_checkout','plugin:event|listen','plugin:event|unlisten','plugin:app|version','plugin:window|is_focused','plugin:window|set_progress_bar'])
  const observed=function(...a){
    let track=false
    try{const u=typeof a[0]==='string'?a[0]:a[0]?.url
      if(typeof u==='string'&&u.startsWith(prefix)){const cmd=decodeURIComponent(u.slice(prefix.length))
        if(cmd==='save_settings_bundle'){
          track=true
          const x=a[1];if(x?.method!=='POST'||typeof x.body!=='string')throw Error('unreadable')
          const req=JSON.parse(x.body).request, conf=req.ompConfig
          if(!req.update || Object.hasOwn(req.update,'providerEnv') || Object.keys(conf).sort().join()!=='customProviderUpserts,operationalChanges,removedCustomProviders,roles' ||
            !conf.roles||Object.keys(conf.roles).length||!Array.isArray(conf.customProviderUpserts)||conf.customProviderUpserts.length||
            !Array.isArray(conf.removedCustomProviders)||conf.removedCustomProviders.length)throw Error('other settings operation')
          const c=conf.operationalChanges
          const d=c.steeringTarget
          if(Object.keys(c).join()!=='steeringTarget'||!d||Object.keys(d).sort().join()!=='expectedValue,reset,value'||typeof d.reset!=='boolean'||
             !['steer','aside'].includes(d.expectedValue)|| (d.reset?d.value!==null:!['steer','aside'].includes(d.value)))throw Error('shape')
          add('send:'+d.expectedValue+':'+(d.reset?'reset':d.value))
        }else if(!safe.has(cmd))bad++
      }
    }catch{bad++}
    const p=Reflect.apply(original,this,a)
    if(track){pending++;p.then(r=>{pending--;if(r?.headers?.get('Tauri-Response')==='ok')add('ok');else bad++},()=>{pending--;bad++})}
    return p
  }
  window.console.warn=guard;window.fetch=observed
  window.__steeringRead=()=>({installed:window.fetch===observed&&window.console.warn===guard,events:trace.slice(),bad,pending})
  return window.__steeringRead().installed
}
export function traceOk(t,events){return t?.installed===true&&t.pending===0&&t.bad===0&&Array.isArray(t.events)&&JSON.stringify(t.events)===JSON.stringify(events)}
export function draftPairEqual(before,after){
  return ['settings','config'].every(k=>before[k].stamp===after[k].stamp&&before[k].bytes.equals(after[k].bytes))
}
async function draftPair(settings,config){
  const capture=async p=>{
    const stamp=await readStamp(p),bytes=await readFile(p)
    ck(await readStamp(p)===stamp,'draft-snapshot-race')
    return {stamp,bytes}
  }
  return {settings:await capture(settings),config:await capture(config)}
}
// A closed native select has no DOM text range for its selected option. Require
// the product's unshifted layout and fit measured glyphs within the actual text
// area, reserving room for both platform-native arrows and the configured padding.
// The canvas is detached and only measures the two fixed English fixture labels.
export function selected(value,ink){
  const n=document.querySelector('#operation-steeringTarget'),opt=n?.selectedOptions?.[0],lbl=n?.labels?.[0]
  const label={steer:'Directly to the agent',aside:'To a side conversation'}[value]
  if(!label||document.querySelectorAll('#operation-steeringTarget').length!==1||!opt||!lbl||n.labels.length!==1||n.disabled||n.value!==value||
    opt.hidden||opt.disabled||opt.textContent!==label||[...n.options].map(x=>x.value+':'+x.textContent).join('|')!=='steer:Directly to the agent|aside:To a side conversation'||
    !ink('label[for="operation-steeringTarget"]','While OMP is working, where does Enter send a plain message? (steeringTarget)'))return false
  const opaque=c=>/^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i.test(c)||/^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*1(?:\.0+)?\s*\)$/i.test(c)
  const metric=document.createElement('canvas').getContext('2d')
  if(!metric)return false
  let glyphWidth=0,glyphHeight=0,fontSize=0
  for(const node of [n,opt]){
    const s=getComputedStyle(node),fill=s.getPropertyValue('-webkit-text-fill-color').trim().toLowerCase()
    if(!opaque(s.color)||(fill!==''&&fill!=='currentcolor'&&!opaque(fill))||parseFloat(s.fontSize)<=0)return false
    // A native popup's option can use a differently resolved font from the
    // collapsed select. Accept only the normal, unshifted English label.
    if(!['0px','0%'].includes(s.textIndent)||!['start','left'].includes(s.textAlign)||
      s.direction!=='ltr'||s.writingMode!=='horizontal-tb'||!['normal','0px'].includes(s.letterSpacing)||
      !['normal','0px'].includes(s.wordSpacing)||s.textTransform!=='none')return false
    const px=parseFloat(s.fontSize);fontSize=Math.max(px,fontSize)
    metric.font=s.fontStyle+' '+s.fontWeight+' '+s.fontSize+' '+s.fontFamily
    const m=metric.measureText(label)
    const w=Math.max(m.width,m.actualBoundingBoxLeft+m.actualBoundingBoxRight),h=m.actualBoundingBoxAscent+m.actualBoundingBoxDescent
    if(!Number.isFinite(w)||w<=0||!Number.isFinite(h)||h<=0)return false
    glyphWidth=Math.max(glyphWidth,w);glyphHeight=Math.max(glyphHeight,h)
    for(let a=node;a;a=a.parentElement){const v=getComputedStyle(a);if(v.display==='none'||v.visibility!=='visible'||v.filter!=='none'||Number(v.opacity)!==1||v.transform!=='none')return false}
  }
  const r=n.getBoundingClientRect(),s=getComputedStyle(n)
  const px=k=>parseFloat(s[k])
  const textLeft=r.left+px('borderLeftWidth')+px('paddingLeft'),textRight=r.right-px('borderRightWidth')-px('paddingRight')-Math.max(18,1.5*fontSize)
  const textTop=r.top+px('borderTopWidth')+px('paddingTop'),textBottom=r.bottom-px('borderBottomWidth')-px('paddingBottom')
  if(!(r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&
    glyphWidth+2<=textRight-textLeft&&glyphHeight<=textBottom-textTop))return false
  // Probe the expected label area, not just three points across the box.
  // Reserve two px for rounding and sample the glyph strip across its full width.
  const y=(textTop+textBottom)/2
  for(let dx=1;dx<glyphWidth;dx+=2)
    if(!n.contains(document.elementFromPoint(textLeft+dx,y)) ||
       !n.contains(document.elementFromPoint(textLeft+dx,y-glyphHeight*.25)) ||
       !n.contains(document.elementFromPoint(textLeft+dx,y+glyphHeight*.25)))return false
  return [[.15,.5],[.5,.5],[.85,.5]].every(([fx,fy])=>n.contains(document.elementFromPoint(r.left+r.width*fx,r.top+r.height*fy)))
}
export async function one({host,root,exe,settings,version,record,get,baseline}){
  const old=version==='19.8.11'?'steer':'aside',other=old==='steer'?'aside':'steer'
  ck(host.pid>0&&host.engine===(windows?'WebView2':'WebKitGTK'),'host')
  await foreground(host,exe)
  await host.resize(1320,900)
  const origin=windows?"location.origin==='http://tauri.localhost'":"location.protocol==='tauri:' && location.hostname==='localhost'"
  const wait=(tag,e)=>until('steering-'+tag,()=>host.evaluate('('+origin+') && (document.title==="OMP Desktop"||document.title.endsWith(" — OMP Desktop")) && !document.querySelector(".terminal-tab,.xterm") && ('+e+')'))
  const view=async s=>{await wait('target',targetPresent(s));await host.evaluate('('+q(s)+'.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"}),true)')}
  const see=async v=>{await view(field);await wait('selected','('+selected+')('+JSON.stringify(v)+','+visibleText593+')')}
  const painted=async(s,word)=>{await view(s);await wait('paint','('+visibleText593+')('+JSON.stringify(s)+','+JSON.stringify(word)+')')}
  const trace=async es=>ck(traceOk(await host.evaluate('window.__steeringRead()'),es),'transport')
  const cfg=join(root,'agent','config.yml'),bytes=()=>readFile(cfg,'utf8'),log=()=>readFile(join(root,'receipt.log'),'utf8')
  const log0=baseline.receipts;const before=baseline.settings
  const initialPair={settings:{bytes:before,stamp:baseline.stamp},config:{bytes:Buffer.from(mark),stamp:baseline.configStamp}}
  await wait('focus','document.hasFocus()&&!!'+q('.topbar-settings'))
  await wait('instrument','('+observeSteering+')()')
  // Opening cannot grant any write. Read each independent result before arming.
  await host.click('.topbar-settings');await host.click('#settings-tab-operations')
  await see(old);await painted(row+' .settings-operation-effective','Effective value: '+name[old])
  await wait('unchanged',q(save)+'.disabled');await trace([])
  ck((await readFile(settings)).equals(before)&&await readStamp(settings)===baseline.stamp&&
    await readStamp(join(root,'agent/config.yml'))===baseline.configStamp&&await bytes()===mark&&receipts((await log()).slice(log0.length),'open',old),'open-files')
  const es=[];const first=await log()
  // Move focus, not the value. Only a trusted OS/browser key changes the real select.
  await host.evaluate('('+q(field)+'.focus(),true)')
  await wait('field-focus','document.activeElement==='+q(field));await host.key(other==='aside'?'End':'Home')
  es.push('change:'+other);await see(other);await wait('dirty','!'+q(save)+'.disabled');await trace(es)
  ck(draftPairEqual(initialPair,await draftPair(settings,cfg))&&await log()===first,'draft-wrote')
  const mutate=async(action,from,to)=>{
    const start=await log()
    await writeFile(join(root,'one-save'),version+' '+action+' '+from+' '+to,{flag:'wx'})
    await host.click(save);es.push('click:save','send:'+from+':'+(action==='set'?to:'reset'),'ok')
    await wait('save-complete',q(save)+'.disabled && !'+q('.settings-save-error')+' && '+q(status)+'.innerText==='+JSON.stringify(success))
    await trace(es);await see(to);await painted(row+' .settings-operation-effective','Effective value: '+name[to])
    ck(receipts((await log()).slice(start.length),action,from,to),'cli-transaction')
    ck(await bytes()===(action==='set'?mark+'steeringTarget: '+to+'\n':mark),'config-on-disk')
    const extra=await log(),fresh=JSON.parse(get(['config','get','steeringTarget','--json']))
    ck(fresh.key==='steeringTarget'&&fresh.value===to&&(await log()).slice(extra.length)==='get '+to+'\n','fresh-read')
    ck(!(await readdir(root)).includes('one-save')&&(await readdir(join(root,'agent'))).join()==='config.yml','bound-files')
    record('steering-'+version+'-'+action+'-readback')
  }
  await mutate('set',old,other)
  const resetPair=await draftPair(settings,cfg),resetLog=await log()
  await host.click(reset);es.push('click:reset')
  await wait('reset-draft','!'+q(save)+'.disabled && '+q(reset)+'.disabled')
  await trace(es);ck(draftPairEqual(resetPair,await draftPair(settings,cfg))&&await log()===resetLog,'reset-draft-wrote')
  await mutate('reset',other,old);await trace(es)
  return {version,initial:old,explicit:other,reset:old,actualSettingsTransport:true,syntheticCli:true,settingsSaveCalls:2}
}

const literal=s=>"'"+s.replaceAll("'","''")+"'"
async function foreground(host,exe){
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
      throw new Error('steering-foreground')
    }
  }
}
export function visibleText593(selector, expected, dimmed=false) {
  if (!document.hasFocus() || document.fonts.status !== 'loaded') return false
  const hits=[...document.querySelectorAll(selector)].filter(n=>n.innerText===expected)
  if(hits.length!==1 || (!!hits[0].disabled && !dimmed))return false
  const el=hits[0]
  // The shipped fixture uses solid sRGB theme colors. Accept only an opaque
  // resolved ink color on the actual text container. A transparent inline code
  // still owns hit tests and a text rect, even when all of its glyphs disappear.
  const opaque = s => /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i.test(s) ||
    /^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*1(?:\.0+)?\s*\)$/i.test(s)
  const show = (node) => {
    const walk = document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
    let text, seen = false
    while ((text = walk.nextNode())) {
      if (!text.textContent.trim()) continue
      const style = getComputedStyle(text.parentElement)
      const fill = style.getPropertyValue('-webkit-text-fill-color').trim().toLowerCase()
      if (!opaque(style.color) || (fill !== '' && fill !== 'currentcolor' && !opaque(fill))) return false
      for (let ancestor = text.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const css = getComputedStyle(ancestor)
        if (css.visibility !== 'visible' || (Number(css.opacity) !== 1 && !(dimmed && ancestor===el && el.disabled && Number(css.opacity)===0.48)) || css.display === 'none' || css.filter !== 'none') return false
      }
      const range = document.createRange()
      let offset=0
      // Test printed glyph centers, not just the edges of a text container.
      for (const ch of text.textContent) {
        const start=offset; offset+=ch.length
        if(!ch.trim())continue
        range.setStart(text,start);range.setEnd(text,offset)
        const rects=[...range.getClientRects()]
        if(!rects.length)return false
        for(const r of rects){
          if(r.width<=0 || r.height<=0 || r.left<0 || r.top<0 || r.right>innerWidth || r.bottom>innerHeight ||
            !text.parentElement.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)))return false
        }
      }
      seen = true
    }
    return seen
  }
  return show(el)
}
