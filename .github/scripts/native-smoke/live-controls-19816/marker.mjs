// Test-witness helpers only. Publish the exact completed marker, never a partial file.
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {dirname,join} from "node:path"
import {open,link,unlink} from "node:fs/promises"

export async function publishMarker(path,payload,fs={open,link,unlink}){
 const tmp=join(dirname(path),".gui-stop-"+randomUUID()+".tmp")
 const handle=await fs.open(tmp,"wx",0o600)
 try{
  try{await handle.writeFile(payload)}finally{await handle.close()}
  // Hard link is atomic and refuses an existing marker. Observer may consume
  // the final link immediately; the temporary name remains private until cleanup.
  await fs.link(tmp,path)
 }finally{await fs.unlink(tmp)}
}

export function assertFocusPreserved(before,focused){
 if(focused.pid!==before.pid||focused.id!==before.id||focused.path!==before.path||
    focused.model!==before.model||focused.configured!==before.configured||focused.effective!==before.effective||
    focused.inputCount!==before.inputCount||focused.messageCount!==before.messageCount||
    focused.messages!==before.messages||before.editor!=="empty"||focused.editor!=="empty")throw Error("focus-input-or-binding")
 assert.deepEqual(focused.models,before.models)
 assert.deepEqual(focused.effort,before.effort)
}
