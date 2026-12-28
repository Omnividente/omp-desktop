// Independent validation of actual Xlib/XTest receipts. No display/input access.
import {isDeepStrictEqual} from "node:util"
const EXPECTED=['window','pid','x','y','width','height','xdotoolWindow','rootX','rootY','screen','xdotoolFocus','xdotoolRawFocus','xdotoolOwner']
const POINTER=['window','root','child','sameScreen','rootX','rootY','x','y','mask']
const must=(v,code)=>{if(!v)throw Error('x11-proof-'+code)}
const keys=(v,k)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x))
const ui=(v,m=0xffffffff)=>Number.isInteger(v)&&v>=0&&v<=m
const xid=v=>ui(v)&&v>0
const si=v=>Number.isInteger(v)&&v>=-32768&&v<=32767
const same=(a,b,k)=>k.every(x=>a[x]===b[x])
const pick=(v,k)=>Object.fromEntries(k.map(x=>[x,v[x]]))

export function parseX11Location(raw){
  must(typeof raw==='string'&&raw.length<=256,'location-shape')
  const rows=raw.trim().split(/\r?\n/),v={}
  must(rows.length===4,'location-shape')
  for(const row of rows){
    const m=/^(X|Y|SCREEN|WINDOW)=(\d{1,10})$/.exec(row)
    must(m&&!Object.hasOwn(v,m[1]),'location-shape')
    v[m[1]]=Number(m[2])
  }
  must(keys(v,['X','Y','SCREEN','WINDOW'])&&xid(v.WINDOW)&&ui(v.X,8192)&&ui(v.Y,8192)&&v.SCREEN===0,'location-values')
  return {xdotoolWindow:v.WINDOW,rootX:v.X,rootY:v.Y,screen:v.SCREEN}
}

function expectedShape(e){
  must(keys(e,EXPECTED)&&xid(e.window)&&xid(e.pid)&&xid(e.xdotoolWindow)&&
    ['x','y','width','height','rootX','rootY','screen'].every(k=>ui(e[k],8192))&&
    e.screen===0&&e.x<e.width&&e.y<e.height&&e.xdotoolFocus===e.window&&e.xdotoolOwner===e.pid&&xid(e.xdotoolRawFocus)&&e.xdotoolRawFocus>1,'expected')
}
function pointer(p,e,root,pending=false){
  must(keys(p,POINTER)&&xid(p.window)&&ui(p.child)&&p.root===root&&p.sameScreen===true&&
    p.rootX===e.rootX&&p.rootY===e.rootY&&si(p.x)&&si(p.y)&&(pending?[0,256].includes(p.mask):p.mask===0),'pointer')
}
function transition(s,p,e,chain){
  must(keys(s,['client','root','focus','owner']),'transition-shape')
  const fixed=POINTER.filter(k=>k!=='mask')
  pointer(s.client,e,p.root,true);pointer(s.root,e,p.root,true)
  must(same(s.client,p.client,fixed)&&same(s.root,chain[0],fixed)&&
    s.focus===p.focus&&isDeepStrictEqual(s.owner,p.owner),'transition-identity')
  return s.client.mask===0&&s.root.mask===0
}
export function validateX11PressProof(r,externalExpected){
  must(keys(r,['schema','ok','events','ungrabbed','closed','prepress','prepressMs','postGrab','grabMs','settle','final','xErrors'])&&
    r.schema===3&&r.ok===true&&r.ungrabbed===true&&r.closed===true&&Array.isArray(r.xErrors)&&r.xErrors.length===0,'result')
  const p=r.prepress,e=p?.expected
  expectedShape(e)
  if(externalExpected!==undefined){expectedShape(externalExpected);must(same(e,externalExpected,EXPECTED),'expected-mismatch')}
  must(keys(p,['expected','root','screen','screens','xtest','chain','client','geometry','origin','point','reverse','owner','focus','buttonMap','focusChild'])&&
    xid(p.root)&&p.screen===0&&p.screens===1,'screen')
  const root=p.root,c=p.chain
  must(Array.isArray(c)&&c.length>=2&&c.length<=16,'chain-depth')
  const seen=new Set()
  for(let i=0;i<c.length;i++){
    const v=c[i]
    must(keys(v,[...POINTER,'parent','treeRoot','childListed']),'chain-shape')
    pointer(pick(v,POINTER),e,root)
    must(!seen.has(v.window),'chain-duplicate')
    seen.add(v.window)
    must(v.treeRoot===root&&v.childListed===true&&v.parent===(i?c[i-1].window:0),'chain-parent')
    if(i)must(c[i-1].child===v.window,'chain-edge')
    else must(v.window===root&&v.x===e.rootX&&v.y===e.rootY,'chain-root')
  }
  must(c.at(-1).child===0,'chain-leaf')
  must(e.window!==root&&e.xdotoolWindow!==root&&seen.has(e.window)&&seen.has(e.xdotoolWindow),'chain-owner-missing')
  const o=c.find(v=>v.window===e.window)
  pointer(p.client,e,root)
  must(same(p.client,o,POINTER)&&p.client.x===e.x&&p.client.y===e.y,'client-point')
  const g=p.geometry
  must(keys(g,['root','width','height','border','depth'])&&g.root===root&&g.width===e.width&&g.height===e.height&&ui(g.border,128)&&ui(g.depth,64)&&g.depth>0,'geometry')
  for(const t of [p.origin,p.point,p.reverse])must(keys(t,['sameScreen','x','y','child'])&&t.sameScreen===true&&si(t.x)&&si(t.y)&&ui(t.child),'translation')
  must(p.point.x===e.rootX&&p.point.y===e.rootY&&p.origin.x+e.x===p.point.x&&p.origin.y+e.y===p.point.y&&
    p.point.child===c[0].child&&p.reverse.x===e.x&&p.reverse.y===e.y&&p.reverse.child===p.client.child,'translation-point')
  must(keys(p.owner,['value','type','format','items','remaining'])&&p.owner.value===e.pid&&p.owner.type===6&&
    p.owner.format===32&&p.owner.items===1&&p.owner.remaining===0,'owner')
  const raw=p.focus,f=p.focusChild
  must(xid(raw)&&raw>1&&raw!==root&&raw===e.xdotoolRawFocus,'focus')
  if(raw===e.window)must(f===null,'focus-self-shape')
  else{
    must(!seen.has(raw),'focus-child-pointer-overlap')
    must(keys(f,['tree','clientTree','property','geometry'])&&keys(f.tree,['treeRoot','parent'])&&
      f.tree.treeRoot===root&&f.tree.parent===e.window&&keys(f.clientTree,['treeRoot','parent','childListed'])&&
      f.clientTree.treeRoot===root&&f.clientTree.parent===o.parent&&f.clientTree.childListed===true,'focus-child-tree')
    const fp=f.property,fg=f.geometry
    must(keys(fp,['value','type','format','items','remaining'])&&fp.value===raw&&fp.type===33&&
      fp.format===32&&fp.items===1&&fp.remaining===0,'focus-child-property')
    must(keys(fg,['root','x','y','width','height','border','depth'])&&fg.root===root&&fg.x===-1&&fg.y===-1&&
      fg.width===1&&fg.height===1&&fg.border===0&&fg.depth===0,'focus-child-geometry')
  }
  must(keys(p.buttonMap,['count','first'])&&ui(p.buttonMap.count,32)&&p.buttonMap.count>0&&p.buttonMap.first===1&&
    keys(p.xtest,['major','minor'])&&ui(p.xtest.major,255)&&p.xtest.major>=2&&ui(p.xtest.minor,255),'xtest-mapping')
  must(ui(r.prepressMs,499)&&ui(r.grabMs,500)&&r.grabMs>=r.prepressMs&&
    keys(r.events,['down','up','synced'])&&r.events.down===1&&r.events.up===1&&r.events.synced===true,'events')
  // The immediate sample is diagnostic only; Button1 may still be
  // logically frozen until the WM can replay events after synchronized ungrab.
  transition(r.postGrab,p,e,c)
  const z=r.settle
  must(keys(z,['deadlineMs','samples','elapsedMs','finalGrabMs','finalUngrabbed'])&&z.deadlineMs===500&&
    Array.isArray(z.samples)&&z.samples.length>=1&&z.samples.length<=12&&ui(z.elapsedMs,500)&&
    ui(z.finalGrabMs,500)&&z.finalUngrabbed===true,'settle')
  let previous=0
  for(let i=0;i<z.samples.length;i++){
    const a=z.samples[i]
    must(keys(a,['elapsedMs','client','root','focus','owner'])&&ui(a.elapsedMs,500)&&
      a.elapsedMs>=previous&&a.elapsedMs<=z.elapsedMs,'settle-sample')
    previous=a.elapsedMs
    const {elapsedMs,...s}=a
    const cleared=transition(s,p,e,c)
    must(cleared===(i===z.samples.length-1),'settle-final-release')
  }
  must(z.elapsedMs+1>=previous+z.finalGrabMs,'settle-chronology')
  // Independently validated prepress above had exact full chain, geometry,
  // owner, focus and mask0. Actual final read-only full capture must equal
  // every one of those fields, not just match the cursor or a success flag.
  must(isDeepStrictEqual(r.final,p),'final-identity')
  return true
}
