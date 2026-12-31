// Owned-process proof only; retained identities are local, receipts are counts.
import {readdir,readFile,realpath,stat} from 'node:fs/promises'
import {basename,dirname} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {captureWindowsActors,sampleWindowsActors} from './windows-actors.mjs'
import {ps,until,windows} from './host.mjs'
import {need} from './contract.mjs'
const literal=s=>"[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+Buffer.from(s).toString('base64')+"'))"
const id=x=>x.pid+':'+x.start
const driverPath='/usr/bin/WebKitWebDriver'
const vanished=e=>['ENOENT','ESRCH'].includes(e.code)
async function proc(pid){
 let raw
 try {raw=await readFile('/proc/'+pid+'/stat','utf8')}catch(e){if(vanished(e))return null;throw e}
 const end=raw.lastIndexOf(') '),f=raw.slice(end+2).trim().split(/\s+/)
 need(end>0&&raw.startsWith(pid+' (')&&f.length>19&&/^\d+$/.test(f[19]),'proc-stat')
 return {pid:Number(pid),parent:Number(f[1]),group:Number(f[2]),session:Number(f[3]),start:f[19],live:!['Z','X'].includes(f[0])}
}
async function procRows(){
 const out=[]
 for(const n of await readdir('/proc'))if(/^[1-9]\d*$/.test(n)){
   const r=await proc(n);if(r?.live)out.push(r)
 }
 return out
}
async function executable(pid){
 try{return await realpath('/proc/'+pid+'/exe')}catch(e){if(vanished(e))return null;throw e}
}
// Refuse any pre-existing same-UID named Desktop/driver without opening
// every unrelated process image. This is a conservative name census, not
// a universal host process or transient-attempt claim.
async function linuxAbsent(exe){
 const names=new Set([basename(exe),basename(driverPath)])
 for(const p of await readdir('/proc'))if(/^[1-9]\d*$/.test(p)){
   let uid,name
   try{uid=(await stat('/proc/'+p)).uid;if(uid!==process.getuid())continue
     name=(await readFile('/proc/'+p+'/comm','utf8')).trim()
   }catch(e){if(vanished(e))continue;throw e}
   if(names.has(name)&&(await proc(p))?.live)return false
 }
 return true
}
function windowsAbsent(exe,browser){
 const v=ps("$exe="+literal(exe)+";$private="+literal(dirname(browser)+"\\")+String.raw`
 $rows=@(Get-CimInstance Win32_Process -Property ProcessId,Name,ExecutablePath -ErrorAction Stop)
 if ($rows.Count -lt 2 -or $rows.Count -gt 4096 -or @($rows|Where-Object ProcessId -eq $PID).Count -ne 1){throw 'process-query'}
 foreach($r in $rows){
   if($r.Name -ieq 'omp-desktop.exe' -and !$r.ExecutablePath){throw 'desktop-image-unknown'}
   if($r.ExecutablePath -and ($r.ExecutablePath -ieq $exe -or $r.ExecutablePath.StartsWith($private,[StringComparison]::OrdinalIgnoreCase))){return 'present'}
 }
 'absent'
 `)
 need(['absent','present'].includes(v),'process-query')
 return v==='absent'
}
export async function beforeAbsent(exe,browser){
 return windows?windowsAbsent(exe,browser):linuxAbsent(exe)
}
export function actorProof(exe,browser,names){
 const known=new Map()
 let root,driver
 function remember(a){
   const old=known.get(id(a))
   if(old)need(isDeepStrictEqual(old,a),'actor-changed')
   else known.set(id(a),a)
   need(known.size<=128,'actor-bound')
 }
 async function linuxCapture(pid){
   const rows=await procRows(),by=new Map(rows.map(r=>[r.pid,r]))
   const app=by.get(pid),d=by.get(app?.parent)
   need(app&&d&&d.parent===process.pid&&d.session===d.pid&&d.group===d.pid&&app.session===d.pid&&
      await executable(pid)===exe&&await executable(d.pid)===await realpath(driverPath),'linux-driver-owner')
   if(root)need(id(root)===id(app)&&id(driver)===id(d),'actor-root-changed')
   root=app;driver=d
   const ids=new Set([app.pid,d.pid,...rows.filter(r=>r.session===d.pid).map(r=>r.pid)])
   for(let i=0;i<128;i++){const size=ids.size;for(const r of rows)if(ids.has(r.parent)&&BigInt(r.start)>=BigInt(by.get(r.parent)?.start??r.start))ids.add(r.pid);need(ids.size<=128,'actor-bound');if(ids.size===size)break}
   const observed=[]
   for(const p of ids){
     const r=by.get(p),current=await proc(p)
     if(!current||!current.live)continue
     need(r&&id(r)===id(current)&&(await stat('/proc/'+p)).uid===process.getuid(),'linux-actor-owner')
     const image=await executable(p)
     need(image,'linux-actor-image')
     observed.push({...r,image,engine:/^WebKit(?:Web|Network|GPU)Process$/.test(basename(image))})
   }
   need(observed.some(a=>a.pid===app.pid)&&observed.some(a=>a.pid===d.pid)&&observed.some(a=>a.engine),'linux-engine-tree')
   for(const a of observed)remember(a)
 }
 return {
   async capture(pid){
     if(!windows)return linuxCapture(pid)
     const roster=captureWindowsActors(pid,exe,browser,names,ps)
     if(root)need(id(root)===id(roster.actors[0]),'actor-root-changed')
     root=roster.actors[0]
     for(const a of roster.actors)remember(a)
   },
   async absent(){
     need(root&&known.size>=2,'actor-not-bound')
     if(windows){
       await until('owned-actors-gone',()=>{
         const sample=sampleWindowsActors([...known.values()],browser,names,ps,12000)
         for(const a of sample.discovered)remember(a)
         return sample.remaining.length===0&&windowsAbsent(exe,browser)
       },18000)
     }else{
       await until('owned-actors-gone',async()=>{
         for(const a of known.values()){
           const live=await proc(a.pid)
           if(live?.live&&id(live)===id(a))return false
         }
         if((await procRows()).some(r=>r.session===driver.pid))return false
         return linuxAbsent(exe)
       },18000)
     }
     return {actors:known.size,engines:[...known.values()].filter(a=>windows?a.category==='engine':a.engine).length,observedAbsent:true,runtimeScopeAbsent:true}
   }
 }
}
