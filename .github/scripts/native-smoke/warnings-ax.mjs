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
 const label='Some history could not be read: '+paths.length
 const expected=new Map(paths.map(p=>[p+' '+msg,p]))
 try{
  const scope=visible(descend(roots[0]));if(role(roots[0])!=='group'||name(roots[0])!==label)return false
  const toggles=scope.filter(n=>role(n)==='button'&&name(n)===label)
  if(toggles.length!==1||property(toggles[0],'expanded')!==expanded||property(toggles[0],'focusable')!==true)return false
  const lists=scope.filter(n=>role(n)==='list'),rows=scope.filter(n=>role(n)==='listitem'),buttons=scope.filter(n=>role(n)==='button')
  const globalReveal=nodes.filter(n=>!n.ignored&&role(n)==='button'&&name(n)==='Show in explorer')
  if(!expanded)return globalReveal.length===0&&lists.length===0&&rows.length===0&&buttons.length===1&&
    !nodes.some(n=>!n.ignored&&(paths.includes(name(n))||name(n)===msg||expected.has(name(n))||expected.has(n.description?.value)))
  if(globalReveal.length!==paths.length||lists.length!==1||rows.length!==paths.length||buttons.length!==paths.length+2||buttons.filter(n=>name(n)==='Retry').length!==1)return false
  seen.clear();const list=descend(lists[0]);if(rows.some(r=>!list.some(n=>n.nodeId===r.nodeId)))return false
  const owners=[]
  for(const row of rows){
   const path=expected.get(name(row));if(!path)return false
   seen.clear();const group=visible(descend(row)),b=group.filter(n=>role(n)==='button')
   if(b.length!==1||name(b[0])!=='Show in explorer'||property(b[0],'focusable')!==true||b[0].description?.value!==name(row))return false
   owners.push(path)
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
