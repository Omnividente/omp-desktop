// Narrow existing #655 protocol + #642 native input; no AX, bridge hooks or CLI.
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {readFile,readdir,readlink,realpath,stat} from 'node:fs/promises'
import {join,win32} from 'node:path'
import {createServer} from 'node:net'
import {windows,ps,until,requireThat,request,createCdpSender,failAttach,cleanupFailed} from '../host.mjs'
import {cdpError} from '../transport-diagnostics.mjs'
export {windows,ps,until,cleanupFailed}
const command=(file,args,timeout=6000)=>execFileSync(file,args.map(String),{timeout,encoding:'utf8',stdio:['ignore','pipe','ignore'],maxBuffer:65536}).trim()
const DRIVER='/usr/bin/WebKitWebDriver'
const vanished=e=>['ENOENT','ESRCH'].includes(e?.code)
const lit=s=>"[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+Buffer.from(s).toString('base64')+"'))"
async function freePort(){
 const listener=createServer().listen(0,'127.0.0.1')
 await once(listener,'listening');const port=listener.address().port
 listener.close();await once(listener,'close');return port
}
async function proc(pid){
 let raw
 try{raw=await readFile('/proc/'+pid+'/stat','utf8')}catch(e){if(vanished(e))return null;throw e}
 const end=raw.lastIndexOf(') '),f=raw.slice(end+2).trim().split(/\s+/)
 requireThat(end>0&&raw.startsWith(pid+' (')&&f.length>19&&/^[1-9]\d*$/.test(f[19]),'proc-stat')
 return {pid:Number(pid),parent:Number(f[1]),group:Number(f[2]),session:Number(f[3]),start:f[19],live:!['Z','X','x'].includes(f[0])}
}
async function owned(p,image,parent,session){
 const r=await proc(p.pid)
 requireThat(r?.live&&r.start===p.start&&r.parent===parent&&r.session===session&&r.group===p.group&&
   (await stat('/proc/'+r.pid)).uid===process.getuid()&&await realpath('/proc/'+r.pid+'/exe')===image,'driver-owner')
 return r
}
// Exactly one IPv4 loopback LISTEN and no other v4/v6 listener at the same port.
export function listener(tcp,tcp6,port){
 requireThat(Number.isInteger(port)&&port>0&&port<=65535,'driver-listener')
 const match=port.toString(16).toUpperCase().padStart(4,'0'),hits=[]
 for(const [text,family] of [[tcp,4],[tcp6,6]]){
   const lines=text.trim().split('\n');requireThat(lines[0]?.includes('local_address'),'driver-listener')
   for(const line of lines.slice(1)){
     const row=line.trim().split(/\s+/)
     if(row[3]==='0A'&&row[1]?.split(':')[1]===match)hits.push({family,addr:row[1].split(':')[0],inode:row[9]})
   }
 }
 if(!hits.length)return null
 requireThat(hits.length===1&&hits[0].family===4&&hits[0].addr==='0100007F'&&/^[1-9]\d*$/.test(hits[0].inode),'driver-listener')
 return hits[0].inode
}
async function currentInode(port){return listener(await readFile('/proc/net/tcp','utf8'),await readFile('/proc/net/tcp6','utf8'),port)}
async function ownsFd(pid,inode){
 for(const fd of await readdir('/proc/'+pid+'/fd')){
   let r
   try{r=await readlink('/proc/'+pid+'/fd/'+fd)}catch(e){if(vanished(e))continue;throw e}
   if(r==='socket:['+inode+']')return true
 }
 return false
}
async function members(sid){
 for(const n of await readdir('/proc'))if(/^[1-9]\d*$/.test(n)){
   const r=await proc(n);if(r?.live&&r.session===sid)return true
 }
 return false
}
// #654 local R2 transport rule: no owner/listener rebind, exactly one request per action.
export function linuxTransport(owner,driverPath,port,io={owned,currentInode,ownsFd,request}){
 const base='http://127.0.0.1:'+port
 let inode=null,broken=false,statusUsed=false,ready=false,createUsed=false,session=null,deleted=false
 async function verify(){
   requireThat(!broken&&inode!==null,'driver-unbound')
   try{
     await io.owned(owner,driverPath,owner.parent,owner.session)
     requireThat(await io.currentInode(port)===inode&&await io.ownsFd(owner.pid,inode)&&await io.currentInode(port)===inode,'driver-listener')
     await io.owned(owner,driverPath,owner.parent,owner.session)
   }catch(e){broken=true;throw e}
 }
 async function exchange(path,method,body,operation){
   try{await verify();const reply=await io.request(base+path,method,body,operation);await verify();return reply}
   catch(e){broken=true;throw e}
 }
 return {
   async pin(){
     requireThat(inode===null&&!broken,'driver-rebind')
     try{await io.owned(owner,driverPath,owner.parent,owner.session)
       const i=await io.currentInode(port);if(i===null)return false
       inode=i;await verify();return true
     }catch(e){broken=true;throw e}
   },
   verify,
   async status(){requireThat(!statusUsed&&!createUsed,'driver-route');statusUsed=true
     const r=await exchange('/status','GET',undefined,'driver-status');requireThat(r?.value?.ready===true,'driver-not-ready');ready=true},
   async create(exe){requireThat(ready&&!createUsed&&!broken,'driver-route');createUsed=true
     const r=await exchange('/session','POST',{capabilities:{alwaysMatch:{'webkitgtk:browserOptions':{binary:exe,args:[]}}}},'session-create')
     const v=r?.value;requireThat(/^[a-zA-Z0-9-]{4,128}$/.test(v?.sessionId??'')&&v?.capabilities?.browserName==='wry','wry-session')
     session=v.sessionId
   },
   async post(path,body,operation){
     requireThat(session&&!deleted&&!broken&&(
       path==='/execute/sync'&&['element-lookup','execute-sync'].includes(operation)||
       path==='/execute/async'&&operation==='execute-async'||path==='/window/rect'&&operation==='window-rect'||
       /^\/element\/[a-zA-Z0-9._:-]+\/click$/.test(path)&&operation==='element-click'||
       /^\/element\/[a-zA-Z0-9._:-]+\/value$/.test(path)&&operation==='element-value'),'driver-route')
     return (await exchange('/session/'+session+path,'POST',body,operation)).value
   },
   async disconnect(){requireThat(session&&!deleted&&!broken,'driver-route');deleted=true;await exchange('/session/'+session,'DELETE',undefined,'session-delete')},
   canDisconnect:()=>Boolean(session&&!deleted&&!broken)
 }
}
export function probeWindowsListener(pid, port, shell = ps, expectedExecutable) {
  requireThat(typeof expectedExecutable==='string'&&win32.isAbsolute(expectedExecutable)&&win32.basename(expectedExecutable).toLowerCase()==='msedgewebview2.exe'&&!/[\r\n\0]/.test(expectedExecutable),'webview-browser-path')
  const bindPath="if ($p.ExecutablePath -ine '"+expectedExecutable.replaceAll("'","''")+"') { return 'webview-browser-path' }"
  requireThat(Number.isSafeInteger(pid) && pid > 0 && Number.isInteger(port) && port > 0 && port <= 65535, 'webview-probe-input')
  let verdict
  try {
    verdict = shell(`
      try {
        # MSFT_NetTCPConnection.State = 2 means Listen. An empty CIM result is not a provider error.
        $rows=@(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter 'State=2 AND LocalPort=${port}' -Property LocalAddress,OwningProcess)
        if (!$rows.Count) { return 'pending' }
        foreach ($r in $rows) {
          if ($r.LocalAddress -notin @('127.0.0.1','::1')) { return 'webview-listener-address' }
          $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.OwningProcess)
          if (!$p) { return 'webview-browser-missing' }
          if ($p.Name -ine 'msedgewebview2.exe') { return 'webview-browser-name' }
          ${bindPath}
          for ($i=0; $p -and $p.ProcessId -ne ${pid} -and $i -lt 12; $i++) {
            $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$p.ParentProcessId)
          }
          if (!$p -or $p.ProcessId -ne ${pid}) { return 'webview-listener-ancestry' }
        }
        'owned'
      } catch { 'webview-probe-query' }`)
  } catch (error) {
    // execFileSync errors can contain the script, stdout, executable and arguments.
    if (error.code === 'ETIMEDOUT') throw new Error('webview-probe-timeout')
    if (error.code === 'ENOENT' || error.code === 'EACCES') throw new Error('webview-probe-executable')
    throw new Error('webview-probe-command')
  }
  if (verdict === 'owned') return true
  if (verdict === 'pending') return false
  if (['webview-listener-address', 'webview-browser-missing', 'webview-browser-name', 'webview-browser-path',
    'webview-listener-ancestry', 'webview-probe-query'].includes(verdict)) throw new Error(verdict)
  throw new Error('webview-probe-result')
}


function winStart(pid,exe){
 const v=ps("$e="+lit(exe)+";"+'$p=Get-CimInstance Win32_Process -Filter "ProcessId='+pid+'" -Property ProcessId,ExecutablePath,CreationDate; if(!$p -or $p.ExecutablePath -cne $e -or !$p.CreationDate){throw "owner"}; [string]($p.CreationDate.ToUniversalTime().Ticks)')
 requireThat(/^[1-9]\d{0,18}$/.test(v),'driver-owner');return v
}
function winStop(pid,exe,start){
 ps('$e='+lit(exe)+';$p=[Diagnostics.Process]::GetProcessById('+pid+');try{$null=$p.Handle;$r=Get-CimInstance Win32_Process -Filter "ProcessId='+pid+'" -Property CreationDate;if(!$r -or !$r.CreationDate -or [string]($r.CreationDate.ToUniversalTime().Ticks) -cne "'+start+'" -or $p.Path -cne $e){throw "owner"};$p.Kill($true);if(!$p.WaitForExit(6000)){throw "shutdown"}}finally{$p.Dispose()}')
}
async function attachWindows(child,port,exe,browser,start,stop){
 const base='http://127.0.0.1:'+port
 const guard=()=>{requireThat(child.exitCode===null&&child.signalCode===null&&winStart(child.pid,exe)===start,'driver-owner')
   requireThat(probeWindowsListener(child.pid,port,ps,browser),'webview-listener')}
 await until('webview-listener',()=>{requireThat(child.exitCode===null&&winStart(child.pid,exe)===start,'driver-owner');return probeWindowsListener(child.pid,port,ps,browser)},45000)
 const page=await until('webview-page',async()=>{
   guard();const r=await request(base+'/json/list','GET',undefined,'webview-list');guard()
   const pages=r.filter(t=>t.type==='page'&&t.title==='OMP Desktop'&&/^http:\/\/tauri\.localhost\/(index\.html)?$/.test(t.url))
   requireThat(pages.length<=1,'ambiguous-page');return pages[0]
 })
 const ws=new URL(page.webSocketDebuggerUrl)
 requireThat(ws.origin==='ws://127.0.0.1:'+port&&/^[\w-]+$/.test(page.id)&&ws.pathname==='/devtools/page/'+page.id&&!ws.search&&!ws.hash,'webview-target')
 guard();const socket=new WebSocket(ws);stop.disconnect=()=>socket.close()
 await once(socket,'open',{signal:AbortSignal.timeout(6000)})
 guard()
 const sendRaw=createCdpSender(socket);let broken=false
 async function send(method,params={}){
   requireThat(!broken&&socket.readyState===1,'webview-target')
   try{return await sendRaw(method,params)}catch(e){broken=true;throw e}
 }
 async function evaluate(expression){
   const result=await send('Runtime.evaluate',{expression,returnByValue:true})
   if(result.exceptionDetails){broken=true;throw cdpError('webview-evaluation','Runtime.evaluate')}
   return result.result.value
 }
 const version=(await send('Browser.getVersion')).product.match(/^(?:Edg|Chrome)\/(\d+(?:\.\d+){1,3})$/)?.[1]
 requireThat(version,'webview-version')
 async function key(chord,checked=true){
   const char=/^[0-9]$/.test(chord),k=chord==='CtrlShiftP'?'P':chord==='ShiftTab'?'Tab':chord
   const vk=char?Number(chord)+48:{Enter:13,Escape:27,Tab:9,End:35,ArrowDown:40,ArrowUp:38,P:80}[k]
   requireThat(vk,'action-target');if(checked)guard()
   const code=char?'Digit'+chord:k==='P'?'KeyP':k
   for(const type of ['keyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key:k,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,
     modifiers:chord==='CtrlShiftP'?10:chord==='ShiftTab'?8:0,...(type==='keyDown'&&(char||k==='Enter')?{text:char?k:'\r'}:{})})
   if(checked)guard()
 }
 return {pid:child.pid,engine:'WebView2',version,evaluate,guard,key,
   async click(selector){
     guard()
     const point=await evaluate('(()=>{const a=document.querySelectorAll('+JSON.stringify(selector)+');if(a.length!==1)return null;const el=a[0];if(el.disabled||!el.getClientRects().length)return null;const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return el.contains(document.elementFromPoint(x,y))?{x,y}:null})()')
     requireThat(point&&Number.isFinite(point.x)&&Number.isFinite(point.y),'action-target')
     for(const type of ['mousePressed','mouseReleased'])await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1})
     guard()
   },
   async text(text){guard();await send('Input.insertText',{text});guard()},
   async date(){guard();for(const n of '03082026')await key(n,false);guard()},
   resize(width,height){guard();ps('Add-Type -Name Window -Namespace Smoke -MemberDefinition \'[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr z, int x, int y, int w, int hgt, uint flags);\';$h=(Get-Process -Id '+child.pid+').MainWindowHandle;if(!$h -or ![Smoke.Window]::SetWindowPos($h,0,0,0,'+width+','+height+',4)){throw "resize"}');guard()},
   async screenshot(){guard();const r=Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64');guard();return r}
 }
}
async function attachLinux(child,owner,driverPath,port,exe,stop){
 const t=linuxTransport(owner,driverPath,port)
 await until('webkit-listener',()=>t.pin());await t.status();await t.create(exe)
 stop.disconnect=async()=>{if(t.canDisconnect())await t.disconnect()}
 const post=(path,b,op)=>t.post(path,b,op)
 const evaluate=(expression,op='execute-sync')=>post('/execute/sync',{script:'return ('+expression+');',args:[]},op)
 const app=await until('desktop-child',async()=>{
   await t.verify()
   const children=(await readFile('/proc/'+child.pid+'/task/'+child.pid+'/children','utf8')).trim().split(/\s+/).filter(Boolean)
   const hit=[];for(const p of children){try{if(await realpath('/proc/'+p+'/exe')===exe)hit.push(Number(p))}catch(e){if(!vanished(e))throw e}}
   requireThat(hit.length<=1,'desktop-child');return hit.length===1?proc(hit[0]):null
 })
 requireThat(app?.parent===child.pid&&app.session===owner.session,'driver-owner')
 await owned(app,exe,child.pid,owner.session)
 requireThat((await readFile('/proc/'+app.pid+'/maps','utf8')).includes('libwebkit2gtk-4.1.so.'),'webkit-library')
 const x=(...args)=>command('/usr/bin/xdotool',args)
 await until('gtk-ready',()=>evaluate("document.title==='OMP Desktop'&&location.protocol==='tauri:'&&location.hostname==='localhost'"))
 const window=x('search','--all','--onlyvisible','--pid',app.pid,'--name','^OMP Desktop$')
 requireThat(/^[1-9]\d*$/.test(window)&&x('getwindowpid',window)===String(app.pid),'gtk-window')
 x('windowactivate','--sync',window)
 async function guard(){
   await t.verify();await owned(app,exe,child.pid,owner.session)
   requireThat(x('search','--all','--onlyvisible','--pid',app.pid,'--name','^OMP Desktop$')===window&&
     x('getwindowpid',window)===String(app.pid)&&x('getwindowfocus')===window,'gtk-foreground')
 }
 async function element(expression){
   const id=(await evaluate(expression,'element-lookup'))?.['element-6066-11e4-a52e-4f735466cecf']
   requireThat(typeof id==='string'&&/^[a-zA-Z0-9._:-]+$/.test(id),'gtk-element');return '/element/'+id
 }
 return {pid:app.pid,engine:'WebKitGTK',version:command('dpkg-query',['-W','-f=$'+'{Version}','libwebkit2gtk-4.1-0']),evaluate,guard,
   async click(selector){await guard();const p=await element('document.querySelector('+JSON.stringify(selector)+')');await guard();await post(p+'/click',{},'element-click');await guard()},
   async text(text){await guard();x('type','--clearmodifiers','--',text);await guard()},
   async date(){await guard();const p=await element('document.activeElement');await guard();await post(p+'/value',{text:'2026-03-08'},'element-value');await guard()},
   async key(key){
     await guard();const chord={Enter:'Return',Escape:'Escape',Tab:'Tab',ShiftTab:'shift+Tab',End:'End',ArrowDown:'Down',ArrowUp:'Up',CtrlShiftP:'ctrl+shift+p'}[key]
     requireThat(chord,'action-target');x('key',chord);await guard()
   },
   async resize(width,height){await guard();await post('/window/rect',{x:30,y:30,width,height},'window-rect');await guard()},
   async screenshot(){
     await guard();await post('/execute/async',{args:[],script:'const done=arguments[0];requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))'},'execute-async')
     await guard();const b=execFileSync('/usr/bin/import',['-silent','-window',window,'-strip','png24:-'],{timeout:10000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','ignore']})
     await guard();return b
   }
 }
}
export async function launch(root,env,exe,browser){
 const port=await freePort(),driverPath=windows?null:await realpath(DRIVER)
 const gate='IFS= read -r ack && [ "$ack" = start ] || exit 74; exec "$@"'
 const child=spawn(windows?exe:'/bin/sh',windows?[]:['-c',gate,'omp-owned',driverPath,'--host=127.0.0.1','--port='+port],{
  cwd:root,stdio:windows?'ignore':['pipe','ignore','ignore'],detached:!windows,
  env:windows?{...env,WEBVIEW2_USER_DATA_FOLDER:join(root,'wv-data'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-networking --disable-component-update --force-device-scale-factor=1 --lang=en-US --remote-debugging-port='+port}:
  {...env,TAURI_AUTOMATION:'true',TAURI_WEBVIEW_AUTOMATION:'true'}
 })
 child.stdin?.on('error',()=>{})
 let start,owner,started=windows,stopped=false,driverBound=false
 const stop=async()=>{
   if(stopped)throw Error('driver-close');stopped=true
   try{await stop.disconnect?.()}
   finally{
     if(child.exitCode===null&&child.signalCode===null){
       if(windows){requireThat(start&&winStart(child.pid,exe)===start,'driver-owner');winStop(child.pid,exe,start)}
       else if(!started){child.stdin.end()}
       else {
         // Only the recorded same-start child and detached session; never a global process kill.
         const r=await proc(owner.pid)
         requireThat(r?.live&&r.start===owner.start&&r.parent===process.pid&&r.group===owner.group&&r.session===owner.session&&
           (await stat('/proc/'+r.pid)).uid===process.getuid(),'driver-owner')
         const image=await realpath('/proc/'+r.pid+'/exe')
         requireThat(image===driverPath||!driverBound&&image===await realpath('/bin/sh'),'driver-owner')
         process.kill(-owner.pid,'SIGKILL')
       }
     }
     await until('shutdown',()=>child.exitCode!==null||child.signalCode!==null)
     if(owner)await until('driver-session-absence',async()=>!await members(owner.session),8000)
   }
 }
 try{
   await once(child,'spawn')
   if(windows){start=winStart(child.pid,exe)}
   else{
     owner=await proc(child.pid)
     requireThat(owner?.live&&owner.parent===process.pid&&owner.group===child.pid&&owner.session===child.pid&&
       (await stat('/proc/'+child.pid)).uid===process.getuid(),'driver-owner')
     started=true;child.stdin.end('start\n')
     await until('driver-owner',async()=>{const r=await proc(child.pid);requireThat(r?.live&&r.start===owner.start&&r.parent===process.pid,'driver-owner')
       try{return await realpath('/proc/'+child.pid+'/exe')===driverPath}catch(e){if(vanished(e))return false;throw e}})
     await owned(owner,driverPath,process.pid,owner.session);driverBound=true
   }
   const host=windows?await attachWindows(child,port,exe,browser,start,stop):await attachLinux(child,owner,driverPath,port,exe,stop)
   return {...host,stop}
 }catch(e){return failAttach(e,stop)}
}
