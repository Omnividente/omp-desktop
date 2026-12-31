// Private known-folder profile, no live OMP/Codex/Desktop directories.
import {spawnSync} from 'node:child_process'
import {lstat,mkdir,realpath} from 'node:fs/promises'
import {join,dirname,relative,isAbsolute,sep} from 'node:path'
import {windows,ps} from './host.mjs'
import {need} from './contract.mjs'
const env=process.env
const key=p=>windows?p.replaceAll('\\','/').replace(/^\/\/\?\//,'').toLowerCase():p
const b64=v=>Buffer.from(v).toString('base64')
const plainWin=p=>ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+b64(p)+"')); if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){'link'}else{'plain'}")==='plain'
export async function absent(p){try{await lstat(p)}catch(e){if(e.code==='ENOENT')return;throw e}throw Error('unexpected-path')}
export async function plainFile(p){
 const m=await lstat(p)
 need(m.isFile()&&!m.isSymbolicLink()&&key(await realpath(p))===key(p)&&(!windows||plainWin(p)),'plain-file')
 return p
}
export async function plainDir(p){
 const m=await lstat(p)
 need(m.isDirectory()&&!m.isSymbolicLink()&&key(await realpath(p))===key(p)&&(!windows||plainWin(p)),'plain-dir')
 return p
}
const inRoot=(root,p)=>{const r=relative(root,p);return r!==''&&r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r)}
async function checkedDir(root,p){
 need(inRoot(root,p),'fixture-scope');await mkdir(p,{mode:0o700});return plainDir(p)
}
function boundedChild(file,args,root,childEnv){
 const x=spawnSync(file,args,{cwd:root,env:childEnv,stdio:['ignore','pipe','pipe'],windowsHide:true,maxBuffer:8192,timeout:30000})
 need(!x.error&&x.status===0&&x.signal===null&&Buffer.isBuffer(x.stdout)&&Buffer.isBuffer(x.stderr)&&x.stderr.length===0,'known-folder-child')
 return x.stdout.toString('utf8')
}
function knownFolderVerdict(value){
 const keys=(obj,expected)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).sort().join('|')===expected.slice().sort().join('|')
 need(keys(value,['roaming','local','profile']),'known-folder-shape')
 for(const name of ['roaming','local','profile']){
   const pair=value[name];need(keys(pair,['verified','dontVerify']),'known-folder-shape')
   for(const v of [pair.verified,pair.dontVerify]){
     need(keys(v,['hresult','pathClass','exists','reparse'])&&v.hresult===0&&v.exists===true,'known-folder-verdict')
     need(v.pathClass==='fixture-expected'&&v.reparse===false||name==='profile'&&v.pathClass==='ordinary-host'&&v.reparse===null,'known-folder-verdict')
   }
   for(const k of ['hresult','pathClass','exists','reparse'])need(pair.verified[k]===pair.dontVerify[k],'known-folder-flags')
 }
 return true
}
export async function profile(root,here,missing,browser){
 const p=n=>join(root,n),keys=windows?['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PATHEXT','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','USERNAME']:['DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','USER','LOGNAME']
 const proxy='http://127.0.0.1:1'
 const appEnv={...Object.fromEntries(keys.filter(k=>env[k]).map(k=>[k,env[k]])),PATH:windows?env.SystemRoot+'\\System32;'+env.SystemRoot:'/usr/bin:/bin',
  HOME:p('home'),TEMP:p('tmp'),TMP:p('tmp'),TMPDIR:p('tmp'),PI_CODING_AGENT_DIR:p('agent'),CODEX_HOME:p('codex'),OMP_EXECUTABLE:missing,
  HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy,NO_PROXY:'127.0.0.1,localhost',OMP_OFFLINE:'1',NO_UPDATE_NOTIFIER:'1'}
 await plainDir(root)
 for(const name of ['home','tmp','agent','codex','workspace','sessions','config','data','cache'])await checkedDir(root,p(name))
 await absent(missing)
 for(const d of appEnv.PATH.split(windows?';':':'))for(const n of windows?['omp.exe','omp.cmd','omp.bat','omp','oh-my-pi.exe','oh-my-pi.cmd']:['omp','oh-my-pi'])await absent(join(d,n))
 let settings,protectedPaths=[]
 if(windows){
   const f=JSON.parse(ps(`if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) { throw 'not interactive' }
     [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')} | ConvertTo-Json -Compress`))
   need(f.Home===env.USERPROFILE&&f.Local===env.LOCALAPPDATA&&f.Roaming===env.APPDATA,'ordinary-known-folders')
   protectedPaths=[join(f.Roaming,'com.ompdesk.desktop'),join(f.Local,'com.ompdesk.desktop'),join(f.Home,'.omp'),join(f.Home,'.codex')]
   for(const path of protectedPaths)await absent(path)
   const home=p('home'),match=home.match(/^([A-Za-z]:)(\\.*)$/)
   need(match,'fixture-home')
   const appData=await checkedDir(root,join(home,'AppData'))
   const roaming=await checkedDir(root,join(appData,'Roaming')),local=await checkedDir(root,join(appData,'Local'))
   Object.assign(appEnv,{HOME:home,USERPROFILE:home,HOMEDRIVE:match[1],HOMEPATH:match[2],APPDATA:roaming,LOCALAPPDATA:local})
   const compilerHome=await checkedDir(root,p('compiler-home')),cm=compilerHome.match(/^([A-Za-z]:)(\\.*)$/)
   need(cm,'compiler-home')
   const compilerData=await checkedDir(root,join(compilerHome,'AppData'))
   const compilerRoaming=await checkedDir(root,join(compilerData,'Roaming')),compilerLocal=await checkedDir(root,join(compilerData,'Local'))
   const csc=join(env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),probe=p('workset-known-folder-probe.exe')
   await plainFile(csc);await absent(probe)
   const compilerEnv={...appEnv,HOME:compilerHome,USERPROFILE:compilerHome,HOMEDRIVE:cm[1],HOMEPATH:cm[2],APPDATA:compilerRoaming,LOCALAPPDATA:compilerLocal}
   boundedChild(csc,['/nologo','/target:exe','/platform:x64','/out:'+probe,join(here,'workset-known-folder-probe.cs')],root,compilerEnv)
   await plainFile(probe)
   knownFolderVerdict(JSON.parse(boundedChild(probe,[root,home,f.Roaming,f.Local,f.Home],root,appEnv)))
   for(const path of protectedPaths)await absent(path)
   settings=join(await checkedDir(root,join(roaming,'com.ompdesk.desktop')),'settings.json')
   await plainFile(browser)
   appEnv.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=dirname(browser)
 }else{
   need(/^:[1-9]\d{0,4}$/.test(env.DISPLAY??'')&&!env.WAYLAND_DISPLAY&&env.DBUS_SESSION_BUS_ADDRESS?.startsWith('unix:'),'private-x11')
   const h=env.HOME
   need(h&&isAbsolute(h),'ordinary-home')
   protectedPaths=[join(h,'.omp'),join(h,'.codex'),join(env.XDG_CONFIG_HOME||join(h,'.config'),'com.ompdesk.desktop'),
     join(env.XDG_DATA_HOME||join(h,'.local','share'),'com.ompdesk.desktop'),join(env.XDG_CACHE_HOME||join(h,'.cache'),'com.ompdesk.desktop')]
   for(const path of protectedPaths)await absent(path)
   Object.assign(appEnv,{XDG_CONFIG_HOME:p('config'),XDG_DATA_HOME:p('data'),XDG_CACHE_HOME:p('cache'),XDG_RUNTIME_DIR:p('tmp'),
    GDK_BACKEND:'x11',GDK_SCALE:'1',GDK_DPI_SCALE:'1',LANG:'C.UTF-8',LC_ALL:'C.UTF-8',GTK_USE_PORTAL:'0',GSETTINGS_BACKEND:'memory',
    DBUS_SYSTEM_BUS_ADDRESS:'unix:path='+p('no-system-bus'),LIBGL_ALWAYS_SOFTWARE:'1',WEBKIT_DISABLE_DMABUF_RENDERER:'1'})
   settings=join(await checkedDir(root,p('config/com.ompdesk.desktop')),'settings.json')
 }
 const verify=async()=>{for(const path of protectedPaths)await absent(path);await absent(missing);await plainFile(settings)}
 return {appEnv,settings,verify}
}
