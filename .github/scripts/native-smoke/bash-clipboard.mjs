import {execFileSync,spawn} from 'node:child_process'
import {realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {windows,until,requireThat} from './host.mjs'
export const sentinel615='owned-clipboard-615-sentinel'
export function clipboardMatches615(value,expected,onWindows=windows){return value===expected||(onWindows&&value===expected.replaceAll('\n','\r\n'))}
const C=(v,c)=>requireThat(v,'bash-615-clipboard-'+c)
const opt={timeout:10000,maxBuffer:16384,encoding:'utf8',stdio:['ignore','pipe','pipe']}
const b64=s=>Buffer.from(s,'utf8').toString('base64')
// Only invoked on a fresh isolated hosted Windows desktop, or the new Xvfb
// display of the isolated hosted Linux job. No connected/local/user clipboard.
export async function ownedClipboard615(expected){
 C(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted'&&process.env.RUNNER_ARCH==='X64'&&(windows?process.env.RUNNER_OS==='Windows':process.env.RUNNER_OS==='Linux'&&/^:\d+$/.test(process.env.DISPLAY??'')),'admission')
 let owner=null,attempted=false,seeded=false,verified=false,restored=false
 let power
 if(windows){const path=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');power=await realpath(path);C(power.toLowerCase()===path.toLowerCase(),'powershell-path')}
 const win=(mode)=>{
  const script=`$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms
$expected=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(expected)}'))
$sentinel=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(sentinel615)}'))
function Formats { $o=[Windows.Forms.Clipboard]::GetDataObject(); if($null -ne $o){ $o.GetFormats($false) } }
function ReadText {
 $fs=@(Formats); if(!$fs.Count -or @($fs|Where-Object { $_ -notin @('UnicodeText','Text','OEMText','Locale','System.String') }).Count -or ![Windows.Forms.Clipboard]::ContainsText([Windows.Forms.TextDataFormat]::UnicodeText)){throw 'not owned text'}
 return [Windows.Forms.Clipboard]::GetText([Windows.Forms.TextDataFormat]::UnicodeText)
}
function MatchOwned([string]$v){return $v -ceq $sentinel -or $v -ceq $expected -or $v -ceq $expected.Replace("\`n","\`r\`n")}
${mode==='empty'?`if(@(Formats).Count){throw 'occupied'};[Console]::Write('empty')`:mode==='seed'?`if(@(Formats).Count){throw 'occupied'};[Windows.Forms.Clipboard]::SetText($sentinel,[Windows.Forms.TextDataFormat]::UnicodeText);if((ReadText) -cne $sentinel){throw 'seed mismatch'};[Console]::Write('seeded')`:mode==='read'?`$v=ReadText;[Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($v)))`:`$v=ReadText;if(!(MatchOwned $v)){throw 'unowned'};[Windows.Forms.Clipboard]::SetText($sentinel,[Windows.Forms.TextDataFormat]::UnicodeText);if((ReadText) -cne $sentinel){throw 'restore mismatch'};[Windows.Forms.Clipboard]::Clear();if(@(Formats).Count){throw 'not empty'};[Console]::Write('restored-empty')`}`
  try{return execFileSync(power,['-NoProfile','-NonInteractive','-STA','-Command',script],opt)}catch{throw Error('bash-615-clipboard-'+mode)}
 }
 const linuxRead=()=>{try{return execFileSync('/usr/bin/xclip',['-selection','clipboard','-out','-target','UTF8_STRING'],opt)}catch{throw Error('bash-615-clipboard-read')}}
 const linuxEmpty=()=>{
  // XGetSelectionOwner proves the absence of an owner, not simply a missing
  // TARGETS format. Run only on the already admitted isolated Xvfb display.
  const code=`import ctypes as c
x=c.CDLL('libX11.so.6')
x.XOpenDisplay.argtypes=[c.c_char_p];x.XOpenDisplay.restype=c.c_void_p
x.XInternAtom.argtypes=[c.c_void_p,c.c_char_p,c.c_int];x.XInternAtom.restype=c.c_ulong
x.XGetSelectionOwner.argtypes=[c.c_void_p,c.c_ulong];x.XGetSelectionOwner.restype=c.c_ulong
x.XCloseDisplay.argtypes=[c.c_void_p];x.XCloseDisplay.restype=c.c_int
d=x.XOpenDisplay(None)
if not d: raise SystemExit(2)
try:
 a=x.XInternAtom(d,b'CLIPBOARD',1)
 print('empty' if not a or x.XGetSelectionOwner(d,a)==0 else 'occupied')
finally: x.XCloseDisplay(d)`
  try{const v=execFileSync('/usr/bin/python3',['-c',code],opt).trim();C(['empty','occupied'].includes(v),'x-owner-shape');return v==='empty'}catch{throw Error('bash-615-clipboard-x-owner')}
 }
 const stopOwner=async()=>{if(!owner)return;const {child,done}=owner;owner=null;if(child.exitCode===null&&child.signalCode===null)child.kill();let timer;try{await Promise.race([done,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('bash-615-clipboard-owner-stop')),5000)})])}finally{clearTimeout(timer)}}
 const linuxSeed=async()=>{
  await stopOwner();const child=spawn('/usr/bin/xclip',['-selection','clipboard','-in','-quiet'],{stdio:['pipe','ignore','ignore']});const done=new Promise(resolve=>{child.once('close',resolve);child.once('error',resolve)});owner={child,done};child.stdin.on('error',()=>{});child.stdin.end(sentinel615)
  await until('bash-615-clipboard-sentinel',()=>{try{return linuxRead()===sentinel615}catch{return false}},5000)
 }
 return {
  async seed(){C(!attempted,'seed-once');C(windows?win('empty')==='empty':linuxEmpty(),'initial-empty');attempted=true;if(windows)C(win('seed')==='seeded','sentinel');else await linuxSeed();seeded=true},
  async verify(){C(seeded&&!verified,'verify-once');const value=windows?Buffer.from(win('read'),'base64').toString('utf8'):linuxRead();C(value!==sentinel615&&clipboardMatches615(value,expected),'exact-output');verified=true;return {exact:true,windowsCrlf:windows&&value!==expected}},
  async cleanup(){
   if(!attempted)return false
   if(restored)return true
   if(windows){C(win('restore')==='restored-empty','restore');restored=true;return true}
   try{const value=linuxRead();C(value===sentinel615||value===expected,'restore-owned-only');await linuxSeed();C(linuxRead()===sentinel615,'restore-sentinel');await stopOwner();await until('bash-615-clipboard-clear',()=>linuxEmpty(),5000);restored=true;return true}finally{await stopOwner()}
  }
 }
}
