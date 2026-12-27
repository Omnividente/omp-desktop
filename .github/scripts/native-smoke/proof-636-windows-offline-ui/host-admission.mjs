// Separate narrow hosted Windows proof admission. Not the R3 full isolation gate.
import {lstat,realpath} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {HEAD,TREE} from './witness.mjs';
export const REF='refs/heads/dot/proof-636-windows-offline-ui';
export const need=(v,code)=>{if(!v)throw new Error(code);};
export const absent=async p=>{try{await lstat(p);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}};
const same=(x,y)=>x.toLowerCase()===y.toLowerCase();
export async function direct(p,type){
  need(isAbsolute(p),'absolute-path');const real=await realpath(p),s=await lstat(p);
  need(same(resolve(p),real)&&!s.isSymbolicLink()&&(type==='dir'?s.isDirectory():s.isFile()),'direct-path');return real;
}
export async function admit(sourceArg){
  const ev=process.env;
  need(process.platform==='win32'&&ev.GITHUB_ACTIONS==='true'&&ev.RUNNER_ENVIRONMENT==='github-hosted'&&
    ev.RUNNER_OS==='Windows'&&ev.RUNNER_ARCH==='X64'&&ev.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&
    ev.GITHUB_REF===REF&&ev.GITHUB_EVENT_NAME==='push'&&ev.GITHUB_RUN_ATTEMPT==='1'&&!!ev.RUNNER_TEMP,'disposable-windows-hosted-only');
  const source=await direct(sourceArg,'dir');
  const git=(...args)=>execFileSync('git',['-C',source,...args],{stdio:['ignore','pipe','ignore'],encoding:'utf8',timeout:15000}).trim();
  need(git('rev-parse','HEAD')===HEAD&&git('rev-parse','HEAD^{tree}')===TREE&&git('status','--porcelain','--untracked-files=no')==='','exact-clean-source');
  const nativeHost=await import(pathToFileURL(join(source,'.github/scripts/native-smoke/host.mjs')));
  const facts=JSON.parse(nativeHost.ps(`
    if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) { throw 'not interactive' }
    $os=Get-CimInstance Win32_OperatingSystem -Property BuildNumber,ProductType
    [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData'); Build=[string]$os.BuildNumber; ProductType=[int]$os.ProductType; Existing=@(Get-Process -Name 'omp','omp-desktop','omp-636-offline' -ErrorAction SilentlyContinue).Count} | ConvertTo-Json -Compress`));
  need(facts.Build==='20348'&&facts.ProductType===3,'windows-server-2022');
  need(facts.Existing===0,'other-runtime-or-desktop');
  need(same(facts.Home,ev.USERPROFILE??'')&&same(facts.Roaming,ev.APPDATA??'')&&same(facts.Local,ev.LOCALAPPDATA??''),'known-folders');
  const home=await direct(facts.Home,'dir'),config=await direct(facts.Roaming,'dir'),local=await direct(facts.Local,'dir'),temp=await direct(ev.RUNNER_TEMP,'dir');
  // Never read or replace existing profile data.
  for(const p of [join(home,'.omp'),join(home,'.pi'),join(home,'.codex'),join(home,'.env'),
     join(config,'com.ompdesk.desktop'),join(local,'com.ompdesk.desktop'),join(local,'omp')]){
    need(await absent(p),'unfresh-profile');
  }
  return {source,home,config,local,temp,nativeHost,osBuild:facts.Build};
}
