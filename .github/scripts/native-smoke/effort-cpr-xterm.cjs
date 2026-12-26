// Diagnostic-only: real pinned xterm parser, no DOM, no user input.
// The sole optional asynchronous handler delays one actual CLI DSR query,
// returns false to the locked built-in handler, and never manufactures a reply.
const fs=require("node:fs"),readline=require("node:readline"),path=require("node:path")
const lib=process.argv[2],delayOrdinal=Number(process.argv[3]),cols=120,rows=42
if(!Number.isSafeInteger(delayOrdinal)||delayOrdinal<0||delayOrdinal>12)process.exit(2)
const packagePath=path.join(path.dirname(path.dirname(lib)),"package.json")
if(JSON.parse(fs.readFileSync(packagePath,"utf8")).version!=="6.0.0")process.exit(2)
const {Terminal}=require(lib),terminal=new Terminal({cols,rows,allowProposedApi:true})
const send=v=>process.stdout.write(JSON.stringify(v)+"\n")
let queryOrdinal=0,replyCount=0,chunkOrdinal=0,pending=null,failed=false,bytes=0
function fail(code){if(!failed){failed=true;send({kind:"fatal",code});process.exitCode=1}}
terminal.parser.registerCsiHandler({final:"n"},params=>{
 if(params.length!==1||params[0]!==6)return false
 if(failed||pending||queryOrdinal>=12){fail("query-overlap-or-limit");return false}
 const row=terminal.buffer.active.cursorY+1,col=terminal.buffer.active.cursorX+1
 if(!Number.isSafeInteger(row)||row<1||row>rows||!Number.isSafeInteger(col)||col<1||col>cols){fail("query-cursor");return false}
 const ordinal=++queryOrdinal,delayed=ordinal===delayOrdinal
 pending={ordinal,row,col,delayed,started:performance.now()}
 send({kind:"query",ordinal,row,col,delayed})
 // The actual xterm parser pauses at this real input sequence, preserves its
 // write queue ordering, then calls the native default handler after false.
 if(delayed)return new Promise(resolve=>setTimeout(()=>resolve(false),850))
 return false
})
terminal.onData(data=>{
 if(failed)return
 if(typeof data!=="string"||!data.length||data.length>4096||++replyCount>256){fail("reply-shape-or-limit");return}
 const match=/^\x1b\[(\d{1,5});(\d{1,5})R$/.exec(data)
 let cpr=null
 if(match){
  if(!pending||data!=="\x1b["+pending.row+";"+pending.col+"R"){fail("unmatched-cpr");return}
  cpr={ordinal:pending.ordinal,row:pending.row,col:pending.col,delayed:pending.delayed,elapsedMs:Math.round(performance.now()-pending.started)}
  pending=null
 }else if(pending){fail("non-cpr-during-query");return}
 // Raw bytes travel ONLY through this private pipe to the exact owned PTY.
 // No raw output or protocol payload enters a persisted receipt.
 send({kind:"reply",ordinal:replyCount,data:Buffer.from(data,"utf8").toString("base64"),cpr})
})
const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity})
input.on("line",line=>{
 if(failed)return
 try{
  if(line.length>70000)throw Error()
  const msg=JSON.parse(line)
  if(msg.kind!=="output"||msg.ordinal!==++chunkOrdinal||typeof msg.data!=="string"||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(msg.data))throw Error()
  const raw=Buffer.from(msg.data,"base64")
  if(!raw.length||raw.length>32768||raw.toString("base64")!==msg.data||(bytes+=raw.length)>4194304||chunkOrdinal>4096)throw Error()
  terminal.write(raw,()=>send({kind:"parsed",ordinal:msg.ordinal}))
 }catch{fail("output-shape-or-limit")}
})
input.on("close",()=>{if(pending)fail("pending-on-close");terminal.dispose()})
send({kind:"ready",version:"6.0.0",cols,rows,delayOrdinal})
