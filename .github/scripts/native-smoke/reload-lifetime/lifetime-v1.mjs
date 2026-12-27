// Witness only. This module has no imports from the CLI and no network/credential.
import {openSync, fstatSync, closeSync} from "node:fs"
let state
const check=(x,msg)=>{if(!x)throw Error(msg)}
export function start({entry,ctx,owner,wrap,handlePath}){
  if(!state){
    const sentinel=Object.freeze({})
    state={ctxManager:ctx.sessionManager,owner,id:ctx.sessionManager.getSessionId(),path:ctx.sessionManager.getSessionFile(),sentinel,original:sentinel,epoch:0,n:0,entries:new Set,live:false,closed:false,issued:0,oldAction:null,fd:openSync(handlePath,"wx",0o600)}
  }
  const s=state
  check(!s.live&&!s.closed&&s.n<3,"core-phase")
  check(s.ctxManager===ctx.sessionManager&&s.owner===owner&&s.id===ctx.sessionManager.getSessionId()&&s.path===ctx.sessionManager.getSessionFile(),"core-owner")
  check(!s.entries.has(entry)&&s.sentinel===s.original&&fstatSync(s.fd).isFile(),"core-identity")
  const old=s.oldAction,before=s.issued
  s.entries.add(entry);s.live=true;++s.n;const epoch=++s.epoch
  const allowed=()=>s.live&&!s.closed&&epoch===s.epoch
  const action=wrap(()=>allowed()&&++s.issued>0)
  if(old)check(old()===false&&s.issued===before,"stale-current")
  check(action()===true&&s.issued===before+1,"fresh-current")
  s.oldAction=action
  return {n:s.n,epoch,fenced:()=>allowed()&&s.sentinel===null, // synthetic pending fence; never cleared by reload
    end(reason){
      check(allowed(),"unexpected-end")
      s.live=false;++s.epoch
      const prior=s.issued;check(action()===false&&prior===s.issued,"stale-suspended")
      if(reason==="reload")check(s.n<3&&s.sentinel===s.original&&fstatSync(s.fd).isFile(),"reload-lifetime")
      else {
        check(reason==="shutdown"&&s.n===3&&!s.closed&&s.issued===3,"unexpected-close")
        closeSync(s.fd);s.closed=true;let invalid=false;try{fstatSync(s.fd)}catch(e){invalid=e.code==="EBADF"}
        check(invalid,"fd-not-closed")
      }
      return {epoch:s.epoch,closed:s.closed}
    }}
}
