import {spawn,execFileSync} from 'node:child_process'
import {realpath,readFile,writeFile,lstat,copyFile,chmod,mkdir} from 'node:fs/promises'
import {constants} from 'node:fs'
import {createHash} from 'node:crypto'
import {basename,dirname,join,win32} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {release} from 'node:os'
export const H='9a537d902163c7bb400a4cf9fe657408c75aea3e',TREE='b3617a59988d8dfad23fae9cf15bdd5799ef363b',PRIOR='78bbe7a8bfb1c623ecd60f94972ce031e3cbbbc9',BRANCH='dot/proof-saved-restore-dialog-diag-once'
const win=process.platform==='win32',target=win?'Windows':'Linux',parentTitle='OMP 613 diagnostic parent',dialogTitle='Recover session ownership'
const check=(v,code)=>{if(!v)throw Error('dialog613-'+code)}
const cmd=(file,args)=>execFileSync(file,args,{timeout:12000,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()
const literal=v=>"'"+v.replaceAll("'","''")+"'"
export function admit613(env,platform){
 check(env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'&&env.RUNNER_ARCH==='X64'&&env.RUNNER_OS===platform&&env.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_REF==='refs/heads/'+BRANCH&&env.GITHUB_RUN_ATTEMPT==='1'&&/^[1-9]\d{0,15}$/.test(env.GITHUB_RUN_ID??'')&&/^[a-f0-9]{40}$/.test(env.GITHUB_SHA??'')&&env.SOURCE_SHA===H&&(platform==='Windows'||platform==='Linux'&&/^:\d+$/.test(env.DISPLAY??'')&&env.GDK_BACKEND==='x11'&&!env.WAYLAND_DISPLAY),'admission')
}
const x=(...a)=>cmd('/usr/bin/xdotool',a)
function search(pid,title){
 let out;try{out=x('search','--all','--onlyvisible','--pid',String(pid),'--name','^'+title+'$')}catch(e){if(e.status===1)return null;throw e}
 check(/^\d+$/.test(out),'gtk-owner-count')
 check(Number(x('getwindowpid',out))===pid&&x('getwindowname',out)===title,'gtk-owner-title')
 return out
}
export function admitGtkOwner(pid,parent,dialog,focus,transient,ownerPid,title){
 return /^\d+$/.test(parent)&&/^\d+$/.test(dialog)&&parent!==dialog&&dialog===focus&&transient===parent&&pid===ownerPid&&title===dialogTitle
}
function linuxDialog(pid,parent,record=null){
 const d=search(pid,dialogTitle);if(!d){if(record)record.gateMember='gtk-dialog-missing';return null}
 const prop=cmd('/usr/bin/xprop',['-id',d,'WM_TRANSIENT_FOR']),match=prop.match(/^WM_TRANSIENT_FOR\(WINDOW\): window id # (0x[0-9a-f]+)$/i)
 check(match,'gtk-transient-property')
 const transient=String(parseInt(match[1],16))
 check(admitGtkOwner(pid,parent,d,d,transient,Number(x('getwindowpid',d)),x('getwindowname',d)),'gtk-owner-transient')
 const focused=x('getwindowfocus')===d;if(record)record.gateMember=focused?'gtk-owned-dialog':'gtk-dialog-focus';return focused?d:null
}
const bounded=(x)=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,80}$/.test(x)?x:'unknown'
async function wait(code,fn,ms=12000){
 const end=Date.now()+ms;do{const x=await fn();if(x)return x;await delay(100)}while(Date.now()<end);throw Error('dialog613-'+code)
}
async function one(exe,mode,psText,oldTemplate,root){
 const keys=win?['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','ProgramFiles','ProgramFiles(x86)','PATH','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','USERNAME']:['DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','GDK_BACKEND','GDK_SCALE','GDK_DPI_SCALE','LANG','USER','LOGNAME','XDG_RUNTIME_DIR']
 const env={...Object.fromEntries(keys.filter(k=>process.env[k]).map(k=>[k,process.env[k]])),HOME:root,TEMP:root,TMP:root,TMPDIR:root};env.PATH=win?win32.join(process.env.SystemRoot,'System32')+';'+process.env.SystemRoot:'/usr/bin:/bin'
 const child=spawn(exe,[],{cwd:root,stdio:['pipe','pipe','ignore'],windowsHide:false,env})
 const lines=[],result={mode};let pending='',exited=false,closed=false,exitCode=null,spawnFault=false,pipeFault=false
 child.on('error',()=>{spawnFault=true});child.on('exit',c=>{exited=true;exitCode=c});child.on('close',()=>{closed=true});child.stdin.on('error',()=>{pipeFault=true});child.stdout.setEncoding('utf8');child.stdout.on('data',s=>{pending+=s;while(pending.includes('\n')){const i=pending.indexOf('\n');lines.push(pending.slice(0,i).trim());pending=pending.slice(i+1)}});
 const getResult=()=>lines.find(v=>['result-cancel','result-ok','result-other'].includes(v))??null
 const ready=async code=>wait(code,()=>{check(!spawnFault&&!pipeFault&&!exited&&!lines.some(v=>v.startsWith('failed-')),'probe-early-exit');return lines.includes(code)})
 const pid=child.pid;let parent=null,dialog=null
 const owned=async()=>{check(Number.isSafeInteger(pid)&&pid>0&&!exited,'child-owner');if(!win)check(await realpath('/proc/'+pid+'/exe')===exe,'child-exe')}
 const ps=(which)=>{
  check(win32.isAbsolute(exe)&&win32.isAbsolute(process.env.SystemRoot)&&basename(exe).toLowerCase()==='omp613-dialog-probe.exe','win-exe')
  const shell=win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const script='$pidWanted='+pid+';$exeWanted='+literal(exe)+';$mode='+literal(which)+';$parentWanted='+literal(parent??'')+';$dialogWanted='+literal(dialog??'')+';$expectedTitle='+literal(which==='wrong-title'?'Not the owned dialog':dialogTitle)+';\n'+psText
  let value;try{value=JSON.parse(cmd(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',script]))}catch{return {status:'error',member:'powershell-command'}}
  check(['ready','waiting','refused','delivered','error'].includes(value?.status)&&bounded(value.member)===value.member,'ps-receipt')
  if(/^5\.1\.\d+\.\d+$/.test(value.psVersion??''))result.windowsPowerShell=value.psVersion
  return value
 }
 const exactOldWin=async()=>{
  const shell=win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const script=oldTemplate.replaceAll('${app.pid}',String(pid)).replace('${exeLiteral}',()=>literal(exe))
  const deadline=Date.now()+15000;let attempts=0
  do{
   if(attempts){await owned();const current=ps('dialog');if(current.status!=='ready'||current.handle!==dialog)return {status:'waiting-exhausted',member:'exact-old-owner-changed',attempts};if(Date.now()>=deadline)break}
   attempts++
   try{
    const v=cmd(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',script])
    if(v==='cancelled')return {status:'delivered',member:'exact-old-uia-invoke',attempts}
    if(v!=='waiting')return {status:'error',member:'exact-old-output',attempts}
   }catch(e){return {status:'error',member:e.code==='ETIMEDOUT'?'exact-old-timeout':'exact-old-command',attempts,...(Number.isInteger(e.status)?{exitStatus:e.status}:{})}}
   await delay(120)
  }while(Date.now()<deadline)
  return {status:'waiting-exhausted',member:'exact-old-waiting',attempts}
 }
 const stableWin=async which=>wait('win-'+which,()=>{const v=ps(which);result.gateMember=v.member;if(v.status==='waiting')return null;check(v.status==='ready',v.member);check(/^\d+$/.test(v.handle??''),'win-owned-handle');return v.handle})
 const after=async()=>{await owned();if(win){const h=await stableWin('closed');check(h===parent,'win-parent-restored')}else await wait('gtk-closed-parent',()=>!search(pid,dialogTitle)&&x('getwindowfocus')===parent);return true}
 const action=async which=>{
  await owned()
  if(win){if(which==='old')return exactOldWin();const v=ps(which==='typed-old'?'old':which);return {status:v.status,member:v.member,...(typeof v.exception==='string'&&/^[A-Za-z0-9._]{1,100}$/.test(v.exception)?{exception:v.exception}:{}),...(Number.isInteger(v.hresult)?{hresult:v.hresult}:{}),...(Number.isInteger(v.count)?{count:v.count}:{})}}
  check(linuxDialog(pid,parent)===dialog,'gtk-action-owner')
  try{if(which==='old')x('key','--window',dialog,'Escape');else x('key','Escape')}
  catch(e){return {status:'error',member:which==='old'?'xdotool-directed-command':'xdotool-focused-command',...(Number.isInteger(e.status)?{exitStatus:e.status}:{})}}
  return {status:'delivered',member:which==='old'?'xdotool-directed':'xdotool-focused'}
 }
 const observe=async ms=>{const end=Date.now()+ms;do{const r=getResult();if(r)return r;if(exited||spawnFault||pipeFault||lines.some(v=>v.startsWith('failed-')))return 'probe-exit';await delay(100)}while(Date.now()<end);return 'pending'}
 try{
  await ready('parent-ready');await owned();result.engine=lines.find(v=>win?v==='COMCTL:6':v==='GTK:3.24.41')??null;check(result.engine,'engine-version')
  if(win)parent=await stableWin('parent')
  else {parent=await wait('gtk-parent',()=>search(pid,parentTitle));x('windowactivate','--sync',parent);check(x('getwindowfocus')===parent,'gtk-parent-focus')}
  child.stdin.write('show\n');await ready('dialog-scheduled');await owned()
  if(win)dialog=await stableWin('dialog');else dialog=await wait('gtk-dialog',()=>linuxDialog(pid,parent,result))
  result.ownedDialog=true
  // Wrong expected title/owner control is checked on this exact owned dialog;
  // no input is dispatched for it. No access to other windows.
  result.negative=win?(()=>{const v=ps('wrong-title');return v.status==='waiting'&&v.member==='native-title'})():!admitGtkOwner(pid,parent,dialog,dialog,parent,pid,'wrong-title')&&!admitGtkOwner(pid,parent,dialog,parent,parent,pid,dialogTitle)
  check(result.negative,'negative-owner-control')
  result.action=await action(mode);result.observed=await observe(mode==='old'?15000:5000)
  if(win&&mode==='old'&&result.observed==='pending'&&result.action.status!=='delivered'){
   // Original exact whole command failed/waited. Diagnose the same still
   // owned control with the same UIA operations and typed individual members.
   result.typed=await action('typed-old');result.typedObserved=await observe(3000)
  }
  if(mode==='old'&&(result.typedObserved??result.observed)==='pending'){
   // Same still-owned focused dialog. A genuine focused key is a controlled
   // positive, not an automatic production workaround.
   result.control=await action('focus');result.controlObserved=await observe(5000)
  }
  const last=result.controlObserved??result.typedObserved??result.observed
  check(last==='result-cancel','cancel-future')
  result.closedAndParentFocused=await after()
  child.stdin.write('finish\n');await wait('probe-exit-drained',()=>exited&&closed)
  check(exitCode===0&&!pipeFault&&lines.includes('owner-finished')&&lines.filter(v=>v.startsWith('result-')).length===1,'probe-exit-result')
  result.ownedClean=true
 }catch(e){
  result.failure=/^dialog613-[a-z0-9-]{1,90}$/.test(e?.message??'')?e.message:'dialog613-operation'
  const ownFault=lines.find(v=>/^failed-[a-z0-9-]{1,70}$/.test(v));if(ownFault)result.probeFault=ownFault
 }finally{
  if(!child.stdin.destroyed){if(exited||spawnFault)child.stdin.destroy();else child.stdin.end()}
  if(!exited&&!spawnFault){child.kill();try{await wait('owned-stop',()=>exited&&closed,4000)}catch{result.cleanupFailed=true}}
  if(!closed&&!spawnFault)try{await wait('owned-drain',()=>closed,2000)}catch{result.cleanupFailed=true}
  result.exited=exited;result.drained=closed;if(pipeFault)result.pipeFault=true
 }
 return result
}
export function classify613(old,control,platform){
 if(!['Windows','Linux'].includes(platform))return 'diagnostic-incomplete'
 const windows=platform==='Windows',engine=windows?'COMCTL:6':'GTK:3.24.41',focused=windows?'focused-sendinput':'xdotool-focused',original=windows?'exact-old-uia-invoke':'xdotool-directed'
 const strict=v=>v?.engine===engine&&(!windows||/^5\.1\.\d+\.\d+$/.test(v.windowsPowerShell??''))&&v.ownedDialog===true&&v.negative===true&&v.closedAndParentFocused===true&&v.ownedClean===true&&v.exited===true&&v.drained===true&&!v.failure&&!v.cleanupFailed&&!v.pipeFault
 const action=(a,status,members)=>a?.status===status&&members.includes(a.member)
 const oldDelivered=action(old?.action,'delivered',[original]),oldError=action(old?.action,'error',windows?['exact-old-command','exact-old-timeout','exact-old-output']:['xdotool-directed-command']),oldWaiting=windows&&action(old?.action,'waiting-exhausted',['exact-old-owner-changed','exact-old-waiting'])
 const typedMembers=['native-pinvoke','desktop-owner','foreground','native-title','native-dialog-parent','native-dialog-class','dialog-identity','assembly-client','assembly-types','uia-from-handle','uia-title','uia-offscreen','uia-owner','uia-window-type','uia-conditions','uia-find-all','uia-cancel-count','uia-cancel-enabled','uia-cancel-offscreen','uia-cancel-owner','uia-pattern','uia-foreground-recheck','uia-invoke','powershell-command']
 if(!strict(old)||!strict(control)||old.mode!=='old'||control.mode!=='focus'||!action(control.action,'delivered',[focused])||control.observed!=='result-cancel'||control.typed||control.control||!(oldDelivered||oldError||oldWaiting))return 'diagnostic-incomplete'
 if(old.observed==='result-cancel'){
   if(old.typed||old.control)return 'diagnostic-incomplete'
   return oldDelivered?'old-cancel-complete':oldWaiting?'old-waiting-exhausted-cancel-complete':'old-command-fault-cancel-complete'
 }
 if(old.observed!=='pending')return 'diagnostic-incomplete'
 if(windows&&!oldDelivered){
   const td=action(old.typed,'delivered',['uia-invoke']),tf=action(old.typed,'error',typedMembers)||action(old.typed,'refused',typedMembers)
   if(!(td||tf)||!['pending','result-cancel'].includes(old.typedObserved))return 'diagnostic-incomplete'
   if(old.typedObserved==='result-cancel')return td&&!old.control?(oldWaiting?'old-waiting-exhausted-typed-cancel-complete':'exact-old-command-fault-typed-cancel-complete'):'diagnostic-incomplete'
 }else if(old.typed||old.typedObserved)return 'diagnostic-incomplete'
 if(!action(old.control,'delivered',[focused])||old.controlObserved!=='result-cancel')return 'diagnostic-incomplete'
 if(oldDelivered)return 'old-delivery-pending-focused-cancel-complete'
 if(oldWaiting)return 'old-waiting-exhausted-focused-cancel-complete'
 if(windows&&['refused','error'].includes(old.typed.status)&&/^uia-|^assembly-/.test(old.typed.member))return 'old-member-refused-focused-cancel-complete'
 return 'old-command-fault-focused-cancel-complete'
}
async function main(){
 const env=process.env;admit613(env,target)
 const root=await realpath(env.DIAG_ROOT),temp=await realpath(env.RUNNER_TEMP)
 check(dirname(root)===temp&&basename(root)==='omp613-dialog-diag','root')
 const name=win?'omp613-dialog-probe.exe':'omp613-dialog-probe',expectedExe=join(root,'target','debug',name),built=await realpath(expectedExe),stat=await lstat(expectedExe)
 check((win?built.toLowerCase()===expectedExe.toLowerCase():built===expectedExe)&&stat.isFile(),'built-exe')
 // Cargo may hardlink its debug output. Run an exclusive byte-exact owned
 // regular copy, not a hardlink or path to another executable.
 const ownedDir=join(root,'owned');await mkdir(ownedDir,{mode:0o700});check(await realpath(ownedDir)===ownedDir,'owned-exe-dir')
 const exe=join(ownedDir,name);await copyFile(built,exe,constants.COPYFILE_EXCL);if(!win)await chmod(exe,0o700)
 const copy=await lstat(exe),binarySha256=createHash('sha256').update(await readFile(exe)).digest('hex')
 check(await realpath(exe)===exe&&copy.isFile()&&copy.nlink===1&&binarySha256===createHash('sha256').update(await readFile(built)).digest('hex'),'owned-exe')
 if(!win)check(await realpath(env.XDG_RUNTIME_DIR)===join(root,'runtime'),'owned-runtime')
 const script=await readFile(new URL('./windows-dialog.ps1',import.meta.url),'utf8'),oldTemplate=await readFile(new URL('./old-uia-template.txt',import.meta.url),'utf8')
 const old=await one(exe,'old',script,oldTemplate,root),control=await one(exe,'focus',script,oldTemplate,root)
 const classification=classify613(old,control,target)
 const receipt={binarySha256,osRelease:release(),node:process.version,status:classification==='diagnostic-incomplete'?'incomplete':'diagnostic-complete',classification,identity:{run:env.GITHUB_RUN_ID,attempt:env.GITHUB_RUN_ATTEMPT,proof:env.GITHUB_SHA,product:H,tree:TREE,priorProof:PRIOR,platform:target},cases:[old,control],productBuild:false,tauriIpc:false}
 await writeFile(join(root,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'})
 console.log(JSON.stringify({status:receipt.status,classification,platform:target}))
 if(classification==='diagnostic-incomplete')process.exitCode=1
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){try{await main()}catch(e){console.log(JSON.stringify({status:'blocked',reason:/^dialog613-[a-z0-9-]{1,90}$/.test(e?.message??'')?e.message:'dialog613-operation'}));process.exitCode=1}}
