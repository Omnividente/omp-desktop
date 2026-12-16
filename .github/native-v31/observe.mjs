// Passive snippets evaluated only in the owned exact-application WebView.
// No mock IPC, app values, resizing, clicks, focus changes or key synthesis.
export function installProbe(){
  if(window.__ompNative31)return false
  const $=(selector)=>document.querySelector(selector)
  const faults=[]
  const events=[]
  const grid=[]
  let watched
  let watchedElement
  let samples=0
  const rect=(el)=> {
    if(!el)return null
    const {x,y,width,height}=el.getBoundingClientRect()
    return [x,y,width,height].map(n=>Math.round(n*100)/100)
  }
  const action='.project-switcher-tab-project'
  const pane='.terminal-pane.is-active .xterm'
  const focus=()=>{
    const e=document.activeElement
    if(e?.matches('.project-switcher input[type=search]'))return 'search'
    if(e?.matches(action))return 'action'
    if(e?.matches('.project-switcher-result'))return 'result'
    if(e?.matches('#workspace-main'))return 'overview'
    if(e?.matches('.terminal-pane.is-active textarea.xterm-helper-textarea'))return 'pty'
    if(e?.matches('.project-switcher-trigger'))return 'trigger'
    if(e?.matches('.project-rail-resize.is-width [role=separator]'))return 'separator'
    return 'other'
  }
  const remember=(e)=>{
    if(events.length>=640){if(!faults.includes('event-overflow'))faults.push('event-overflow');return}
    if(e.type==='keydown'||e.type==='keyup') {
      // GTK can report ISO_Left_Tab as key 'Unidentified', with code 'Tab'.
      if(e.keyCode!==13&&!['KeyN','Tab','End','Enter','NumpadEnter','Space'].includes(e.code)&&!['Enter','Tab',' ','Escape','End','ArrowDown','ArrowUp'].includes(e.key))return
      events.push({type:e.type,k:e.key,code:e.code,keyCode:e.keyCode,documentFocus:document.hasFocus(),repeat:!!e.repeat,trusted:e.isTrusted,
        shift:!!e.shiftKey,ctrl:!!e.ctrlKey,alt:!!e.altKey,meta:!!e.metaKey,
        composing:!!e.isComposing,location:e.location,focus:focus(),at:performance.now(),
        targetActive:e.target===document.activeElement})
    } else {
      events.push({type:e.type,trusted:e.isTrusted,focus:focus(),at:performance.now(),
        target:e.target===window?"window":"element",documentFocus:document.hasFocus()})
    }
  }
  // App stops repeated Enter at Window capture. A passive listener on the
  // same EventTarget still observes it; document capture would miss it.
  for(const name of ['keydown','keyup'])
    window.addEventListener(name,remember,{capture:true,passive:true})
  document.addEventListener('focusin',remember,{capture:true,passive:true})
  for(const name of ['blur','focus'])
    window.addEventListener(name,remember,{capture:false,passive:true})
  function bind(){
    const elem=$(pane), hold=elem?.parentElement
    if(!elem||!hold)return false
    const key=Object.keys(hold).find(k=>k.startsWith('__reactFiber$'))
    if(!key)return false
    let matches=[]
    for(let depth=0,f=hold[key];f&&depth<32;f=f.return,depth++){
      if(typeof f.type!=='function')continue
      for(let limit=0,h=f.memoizedState;h&&limit<128;h=h.next,limit++){
        const t=h.memoizedState?.current
        if(t?.element===elem&&t?.buffer?.active&&typeof t.onResize==='function')matches.push(t)
      }
    }
    matches=[...new Set(matches)]
    if(matches.length!==1)return false
    if(watched)return watched===matches[0]&&watchedElement===elem
    watched=matches[0];watchedElement=elem
    watched.onResize(({cols,rows})=>{
      if(grid.length<128)grid.push({cols,rows,at:performance.now()})
      else if(!faults.includes('grid-overflow'))faults.push('grid-overflow')
    })
    return true
  }
  function textMetrics(el){
    const bounds=rect(el)
    if(!bounds)return null
    return {box:bounds,client:el.clientWidth,scroll:el.scrollWidth,
      overflow:getComputedStyle(el).overflowX,ellipsis:getComputedStyle(el).textOverflow}
  }
  function snapshot(){
    const dialog=$('.project-switcher'), cmd=$(action)
    const p=$('.project-item.is-active')
    const r=$('.project-rail-resize.is-width [role=separator]')
    const e=$('.terminal-pane.is-active .terminal-view')
    let state=null
    if(watched){
      const b=watched.buffer.active
      const line=i=>b.getLine(i)?.translateToString(true)??''
      const visible=watchedElement.isConnected&&$(pane)===watchedElement
      const row=line(b.viewportY).match(/^R(\d{6})\./)
      state={visible,domRetained:watchedElement.isConnected,focus:focus(),cols:watched.cols,rows:watched.rows,
        ratio:[b.viewportY,b.baseY],anchor:row?Number(row[1]):null,
        draft:line(b.baseY+b.cursorY).includes('DRAFT> v3-draft'),
        seeded:line(b.baseY+b.cursorY).startsWith('DRAFT> '),
        manual:!!e?.querySelector('.terminal-scroll-bottom'),
        measured:rect(e?.querySelector('.xterm-screen'))}
    }
    return {client:[innerWidth,innerHeight],dpi:devicePixelRatio,
      scale:getComputedStyle(document.documentElement).fontSize,lang:document.documentElement.lang,
      documentFocus:document.hasFocus(),focus:focus(),
      toolbar:rect($('.terminal-tabs')),stage:rect($('#workspace-main')),
      rows:state,rail:r?[+r.getAttribute('aria-valuenow'),+r.getAttribute('aria-valuemax')]:null,
      projectPath:p?.title.split('\n')[1]??null,overviewPath:$('.workspace-path > span')?.textContent??null,
      totalTabs:document.querySelectorAll('.terminal-tab').length,
      findings:[...faults],
      dialog:dialog?{
        box:rect(dialog),client:dialog.clientWidth,scroll:dialog.scrollWidth,
        cmd:cmd?{box:rect(cmd),client:cmd.clientWidth,scroll:cmd.scrollWidth,
          label:cmd.getAttribute('aria-label'),title:cmd.title,visiblePath:cmd.querySelector('small')?.textContent,
          head:textMetrics(cmd.querySelector('strong')),tail:textMetrics(cmd.querySelector('small')),
          withinResults:!!cmd.closest('.project-switcher-results'),
          clickable:!!hit(action)
        }:null,
        results:[...dialog.querySelectorAll('.project-switcher-result small')].map(e=>e.textContent),
        resultNames:[...dialog.querySelectorAll('.project-switcher-result strong')].map(e=>e.textContent),
        focusedResult:document.activeElement?.closest('.project-switcher-result')?.querySelector('small')?.textContent??null,
        current:dialog.querySelector('.project-switcher-result[aria-current=true] small')?.textContent??null
      }:null}
  }
  function hit(selector,path){
    const identity=s=>String(s??'').replaceAll('\\','/')
    const elems=[...document.querySelectorAll(selector)].filter(e=>!path||
      e.title?.split('\n').some(line=>identity(line)===identity(path))||
      identity(e.querySelector('small')?.textContent)===identity(path))
    if(elems.length!==1)return null
    const e=elems[0]
    if(e.disabled||e.closest('[inert]'))return null
    const r=e.getBoundingClientRect()
    if(r.width<=0 || r.height<=0)return null
    // Hit the visible portion. The long tab may be clipped by its own scroll rail.
    for(const fraction of [.5,.2,.08,.75]){
      const x=r.left+fraction*r.width,y=r.top+r.height/2
      if(e.contains(document.elementFromPoint(x,y)))return {x,y,physical:[Math.round(x*devicePixelRatio),Math.round(y*devicePixelRatio)]}
    }
    return null
  }
  function keyboardEvidence(since){
    const cursor=events.length
    const start=since??cursor
    return {cursor,sample:++samples,at:performance.now(),focus:focus(),documentFocus:document.hasFocus(),
      count:cursor-start,rows:events.slice(start,start+12),findings:[...faults]}
  }
  const projects=[]
  function readProject(){
    const path=$('.project-item.is-active')?.title.split('\n')[1]??null
    if(path&&projects.at(-1)!==path){
      if(projects.length<40)projects.push(path)
      else if(!faults.includes('project-overflow'))faults.push('project-overflow')
    }
    return projects
  }
  readProject()
  new MutationObserver(readProject).observe(document.documentElement,{
    subtree:true,childList:true,attributes:true,attributeFilter:['class','title']
  })
  window.__ompNative31={bind,snapshot,hit,events,grid,keyboardEvidence,readProject}
  return true
}
