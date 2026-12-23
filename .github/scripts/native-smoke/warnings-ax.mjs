import {isDeepStrictEqual as equal} from 'node:util'
const msg='Не найден распознаваемый заголовок сессии'
const property=(n,k)=>n?.properties?.find(p=>p.name===k)?.value?.value
const role=n=>n?.role?.value
const name=n=>n?.name?.value
export function axShape(nodes,backend,paths,expanded){
 if(!Array.isArray(nodes)||nodes.length>10000||!Number.isInteger(backend))return false
 const map=new Map(nodes.map(n=>[n.nodeId,n]));if(map.size!==nodes.length)return false
 const roots=nodes.filter(n=>n.backendDOMNodeId===backend)
 if(roots.length!==1)return false
 const seen=new Set()
 function descend(root,level=0){
  if(!root||level>64||seen.has(root.nodeId))throw Error('ax-shape')
  seen.add(root.nodeId)
  return [root,...(root.childIds??[]).flatMap(id=>descend(map.get(id),level+1))]
 }
 const visible=a=>a.filter(n=>!n.ignored)
 try{
  const scope=visible(descend(roots[0]));const toggles=scope.filter(n=>role(n)==='DisclosureTriangle')
  if(toggles.length!==1||name(toggles[0])!=='Some history could not be read: '+paths.length||property(toggles[0],'expanded')!==expanded||property(toggles[0],'focusable')!==true)return false
  const rows=scope.filter(n=>role(n)==='listitem'),buttons=scope.filter(n=>role(n)==='button')
  // The proof deliberately seeds the ordinary collapsed project rail, which
  // removes its unrelated same-named explorer control. An exact label on any
  // visible/accessible button elsewhere is not a valid warning disclosure.
  const globalReveal=nodes.filter(n=>!n.ignored&&role(n)==='button'&&name(n)==='Show in explorer')
  if(!expanded)return globalReveal.length===0&&rows.length===0&&buttons.length===0&&!nodes.some(n=>!n.ignored&&role(n)==='StaticText'&&(paths.includes(name(n))||name(n)===msg))
  if(globalReveal.length!==paths.length)return false
  if(rows.length!==paths.length||buttons.length!==paths.length+1||buttons.filter(n=>name(n)==='Retry').length!==1)return false
  const owners=[]
  for(const row of rows){
   seen.clear();const group=visible(descend(row)),p=group.filter(n=>role(n)==='StaticText'&&paths.includes(name(n))),m=group.filter(n=>role(n)==='StaticText'&&name(n)===msg),b=group.filter(n=>role(n)==='button')
   if(p.length!==1||m.length!==1||b.length!==1||name(b[0])!=='Show in explorer'||property(b[0],'focusable')!==true)return false
   owners.push(name(p[0]))
  }
  return equal([...owners].sort(),[...paths].sort())
 }catch{return false}
}

// Fixed diagnostic protocol. Only "ok" is a pass. Pending outcomes are observations.
export const axPending=Object.freeze(['pending-owned-app','pending-summary','pending-actions','pending-scope'])
export const axErrors=Object.freeze(['error-input','error-binding','error-desktop','error-text','error-tree','error-summary','error-scope','error-probe','error-subprocess','error-protocol','error-timeout'])
export const axTokens=Object.freeze(['ok',...axPending,...axErrors])
export const axPhases=Object.freeze(['closed-many','opened-five','closed-five'])
export const axToken=raw=>axTokens.includes(raw)?raw:'error-protocol'
export function axFailure(phase,token){
 return axPhases.includes(phase)&&[...axPending,...axErrors].includes(token)?'warnings-ax-'+phase+'-'+token:undefined
}
export function admitAxFailure(raw){
 return axPhases.some(phase=>[...axPending,...axErrors].some(token=>raw===axFailure(phase,token)))?raw:undefined
}
