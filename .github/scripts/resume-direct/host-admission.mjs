// Reused, not substituted: full witness independently reruns its own admission inside its fresh unit.
import { readFile, lstat, realpath, readlink } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { assert as check, netPair, UID } from './guards.mjs'
const E=process.env, run=promisify(execFile)
export async function verifyPrivateHost(pilot){
    const allowed=new Set(['PATH','HOME','TMPDIR','DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','GITHUB_RUN_ID','GITHUB_SHA','MAIN_NETNS','LANG','XDG_RUNTIME_DIR'])
    check(process.platform==='linux' && process.getuid()===UID && process.getgid()===UID &&
      Object.keys(E).every(k=>allowed.has(k)) && E.HOME==='/tmp/private-home' &&
      E.XDG_RUNTIME_DIR==='/tmp/user-runtime' && /^:\d+$/.test(E.DISPLAY??'') &&
      E.DBUS_SESSION_BUS_ADDRESS?.startsWith('unix:path=/tmp/user-runtime/session') &&
      E.XAUTHORITY?.startsWith('/tmp/'),'not admitted private GUI')
    const auth=await realpath(E.XAUTHORITY), as=await lstat(auth)
    check(auth.startsWith('/tmp/') && as.isFile() && as.uid===UID && !(as.mode&0o077),'nonprivate Xauthority')
    netPair(E.MAIN_NETNS,await readlink('/proc/self/ns/net'))
    const names=(await readFile('/proc/net/dev','utf8')).split('\n').slice(2).filter(s=>s.trim()).map(s=>s.split(':')[0].trim())
    const mount=(await readFile('/proc/self/mountinfo','utf8')).split('\n').map(l=>l.split(' '))
    const caseMount=mount.find(a=>a[4]==='/case'), fm=await lstat(pilot?'/case/pilot.json':'/case/build.json')
    const procStatus=await readFile('/proc/self/status','utf8')
    check(caseMount?.[5]?.split(',').includes('ro') && fm.isFile() && fm.uid===0 && !(fm.mode&0o022) &&
      names.length===1 && names[0]==='lo' && /NoNewPrivs:\s+1\b/.test(await readFile('/proc/self/status','utf8')) &&
      ['CapEff','CapPrm','CapAmb','CapInh','CapBnd'].every(k=>new RegExp(k+':\\s+0+\\b').test(procStatus)),'namespace or sealed build missing')
    for(const notMounted of ['/var/run/dbus/system_bus_socket','/run/dbus/system_bus_socket','/home/runner','/github','/run/docker.sock']){
      try{await lstat(notMounted);throw Error('host resource mounted')}catch(e){if(e.code!=='ENOENT')throw e}
    }
}
if(process.argv[2]==='--pilot' && process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  let phase='host-admission'
  try{
    await verifyPrivateHost(true)
    const manifest=JSON.parse(await readFile('/case/pilot.json','utf8'))
    check(manifest.kind==='facility-pilot' && manifest.witness===E.GITHUB_SHA && manifest.run===E.GITHUB_RUN_ID &&
      /^[a-f0-9]{40}$/.test(E.GITHUB_SHA) && /^[1-9]\d*$/.test(E.GITHUB_RUN_ID),'pilot manifest')
    for(const name of ['desktop','official-omp-v19.8.11','build.json','linux-direct.mjs','host.mjs']){
      try{await lstat('/case/'+name);throw Error('product present in pilot')}catch(e){if(e.code!=='ENOENT')throw e}
    }
    phase='private-x'
    const g=await run('/usr/bin/xdotool',['getdisplaygeometry'],{timeout:3000,maxBuffer:8192})
    check(g.stdout.trim()==='1680 1050','X display size')
    phase='private-bus'
    await run('/usr/bin/dbus-send',['--session','--print-reply','--reply-timeout=2000','--dest=org.freedesktop.DBus',
      '/org/freedesktop/DBus','org.freedesktop.DBus.Peer.Ping'],{timeout:3000,maxBuffer:8192})
    process.stdout.write(JSON.stringify({kind:'facility-pilot-only',run:E.GITHUB_RUN_ID,witness:E.GITHUB_SHA})+'\n')
  }catch{
    process.stdout.write(JSON.stringify({kind:'pilot-refused',phase})+'\n');process.exitCode=1
  }
}
