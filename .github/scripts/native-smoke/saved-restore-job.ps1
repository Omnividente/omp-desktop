# One disposable Windows witness, not a general launcher. The supervisor alone
# owns the unnamed Job handle. The bounded worker cannot start Node before admission.
param([ValidateSet('Supervisor','Worker','Test')][string]$Mode='Supervisor')
$ErrorActionPreference='Stop'
function Check($ok,[string]$code){ if(!$ok){throw $code} }
function Admit($assign,$contains,$release){ Check (& $assign) 'assignment'; Check (& $contains) 'membership'; & $release }
function Capture([int[]]$ids,[int[]]$members,$lookup){
  Check ($ids.Count -eq 4 -and @($ids|Sort-Object -Unique).Count -eq 4) 'identity-count'
  foreach($id in $ids){ Check ($id -gt 0 -and $members -contains $id) 'missing-member' }
  for($i=0;$i -lt $ids.Count;$i++){ & $lookup $ids[$i] $i }
}
function Drain($count,$terminate,[int]$tries=100,[int]$pause=50,[hashtable]$trace=@{}){
  $n=& $count; Check ($n -ge 0 -and $n -le 128) 'accounting'
  $trace.before=$n;$trace.method=$(if($n){'owned-job-terminate'}else{'already-empty'})
  if($n -ne 0){$trace.terminate=(& $terminate);if(!$trace.terminate){$trace.after=(& $count);throw 'terminate'}}
  for($i=0;$i -lt $tries;$i++){
    $left=& $count; Check ($left -ge 0 -and $left -le 128) 'accounting'
    $trace.after=$left;if($left -eq 0){return $trace}
    if($pause){[Threading.Thread]::Sleep($pause)}
  }
  throw 'surviving-member'
}
function Accept($exitCode,$pending,$proof,$drained){
  Check ($exitCode -eq 0 -and $pending -and $proof -and $drained.after -eq 0) 'incomplete-witness'
}
if($Mode -ne 'Test'){
  Check ($IsWindows -and $env:GITHUB_ACTIONS -ceq 'true' -and $env:RUNNER_ENVIRONMENT -ceq 'github-hosted' -and
    $env:RUNNER_OS -ceq 'Windows' -and $env:RUNNER_ARCH -ceq 'X64' -and $env:GITHUB_RUN_ATTEMPT -ceq '1' -and
    $env:GITHUB_EVENT_NAME -ceq 'push' -and $env:GITHUB_REPOSITORY -ceq 'Omnividente/omp-desktop' -and
    $env:GITHUB_REF -ceq 'refs/heads/dot/proof-saved-restore-collision-native-r4' -and $env:SCENARIO -ceq 'SavedRestoreCollision' -and
    $env:SOURCE_SHA -ceq '9a537d902163c7bb400a4cf9fe657408c75aea3e' -and $env:NATIVE_592_WV2) 'admission'
}
if($Mode -eq 'Worker'){
  # No process creation before the parent confirms this very worker's kernel handle.
  $d=$env:NATIVE_592_CONTROL
  Check ([IO.Path]::GetDirectoryName($d) -ieq $env:RUNNER_TEMP -and [IO.Path]::GetFileName($d) -cmatch '^job592-[0-9a-f]{32}$') 'control-dir'
  $gate=Join-Path $d admitted
  for($i=0;$i -lt 100 -and ![IO.File]::Exists($gate);$i++){[Threading.Thread]::Sleep(100)}
  Check ([IO.File]::Exists($gate)) 'admission'
  Check ([IO.File]::ReadAllText($gate) -ceq [string]$PID) 'admission'
  & node .github/scripts/native-smoke/run.mjs --saved-restore-collision
  exit $LASTEXITCODE
}
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
public static class J592 {
 [StructLayout(LayoutKind.Sequential)] struct Basic { public long a,b; public uint flags; public UIntPtr min,max; public uint limit; public UIntPtr mask; public uint priority,scheduling; }
 [StructLayout(LayoutKind.Sequential)] struct Extended { public Basic basic; public ulong o1,o2,o3,t1,t2,t3; public UIntPtr proc,job,peakProc,peakJob; }
 [StructLayout(LayoutKind.Sequential)] struct Accounting { public long u,k,du,dk; public uint faults,total,active,terminated; }
 [DllImport("kernel32",CharSet=CharSet.Unicode,ExactSpelling=true)] static extern IntPtr CreateJobObjectW(IntPtr sa,string name);
 [DllImport("kernel32")] static extern bool SetInformationJobObject(IntPtr j,int cls,ref Extended e,uint size);
 [DllImport("kernel32")] static extern bool QueryInformationJobObject(IntPtr j,int cls,IntPtr data,uint size,IntPtr returned);
 [DllImport("kernel32",EntryPoint="QueryInformationJobObject")] static extern bool GetLimits(IntPtr j,int cls,out Extended e,uint size,IntPtr returned);
 [DllImport("kernel32",EntryPoint="QueryInformationJobObject")] static extern bool GetAccounting(IntPtr j,int cls,out Accounting a,uint size,IntPtr returned);
 [DllImport("kernel32")] public static extern bool AssignProcessToJobObject(IntPtr j,IntPtr p);
 [DllImport("kernel32")] static extern bool IsProcessInJob(IntPtr p,IntPtr j,out bool value);
 [DllImport("kernel32")] static extern IntPtr OpenProcess(uint rights,bool inherit,int id);
 [DllImport("kernel32",CharSet=CharSet.Unicode,ExactSpelling=true)] static extern bool QueryFullProcessImageNameW(IntPtr p,uint flags,StringBuilder name,ref int length);
 [DllImport("kernel32")] static extern bool GetProcessTimes(IntPtr p,out long born,out long exit,out long kernel,out long user);
 [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr p,uint ms);
 [DllImport("kernel32")] public static extern bool TerminateJobObject(IntPtr j,uint code);
 [DllImport("kernel32")] public static extern bool CloseHandle(IntPtr h);
 public static bool Layout(){return IntPtr.Size==8 && Marshal.SizeOf(typeof(Extended))==144 && Marshal.SizeOf(typeof(Accounting))==48;}
 public static IntPtr Create(){
   if(!Layout())throw new Exception("layout");
   var j=CreateJobObjectW(IntPtr.Zero,null); if(j==IntPtr.Zero) throw new Exception("create");
   var e=new Extended(); e.basic.flags=0x2000; // KILL_ON_JOB_CLOSE; neither breakaway flag.
   if(!SetInformationJobObject(j,9,ref e,(uint)Marshal.SizeOf(e))){CloseHandle(j);throw new Exception("limits");} return j;
 }
 public static bool Sealed(IntPtr j){Extended e;return GetLimits(j,9,out e,(uint)Marshal.SizeOf(typeof(Extended)),IntPtr.Zero)&&(e.basic.flags&0x3800)==0x2000;}
 public static bool Contains(IntPtr j,IntPtr p){bool yes;if(!IsProcessInJob(p,j,out yes))throw new Exception("membership");return yes;}
 public static int Count(IntPtr j){Accounting a;if(!GetAccounting(j,1,out a,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero))throw new Exception("accounting");return checked((int)a.active);}
 public static int[] Members(IntPtr j){
   int size=8+128*IntPtr.Size; var b=Marshal.AllocHGlobal(size);try{
     if(!QueryInformationJobObject(j,3,b,(uint)size,IntPtr.Zero))throw new Exception("membership");
     int n=Marshal.ReadInt32(b,4);if(n<0||n>128||n!=Marshal.ReadInt32(b))throw new Exception("membership");
     var ids=new int[n];for(int i=0;i<n;i++)ids[i]=Marshal.ReadIntPtr(b,8+i*IntPtr.Size).ToInt32();return ids;
   }finally{Marshal.FreeHGlobal(b);}
 }
 // A successful query is provisional until its own query handle is closed.
 public static string ReadAndClose(Func<string> read,Func<bool> close){
   Exception primary=null;
   try{return read();}catch(Exception e){primary=e;throw;}
   finally{if(!close()){if(primary==null)throw new Exception("identity-close");primary.Data["identity-close"]=true;}}
 }
 // Query only. Never signal a PID (not even one observed in this Job).
 public static string Identity(IntPtr j,int id,string expected){
   var p=OpenProcess(0x101000,false,id); if(p==IntPtr.Zero)throw new Exception("identity");
   return ReadAndClose(()=>{int n=32768;var image=new StringBuilder(n);long born,x,y,z;
     if(!Contains(j,p)||!QueryFullProcessImageNameW(p,0,image,ref n)||!String.Equals(expected,image.ToString(),StringComparison.OrdinalIgnoreCase)||
       !GetProcessTimes(p,out born,out x,out y,out z)||WaitForSingleObject(p,0)!=258)throw new Exception("identity");
     return id.ToString()+":"+born.ToString("x16");
   },()=>CloseHandle(p));
 }
}
'@
if($Mode -eq 'Test'){
  Check ([J592]::Layout()) 'layout'
  function Rejected($fn,$why){try{& $fn|Out-Null}catch{if($_.Exception.Message -ceq $why){return};throw};throw 'false green'}
  $attempt=@{reads=0;closes=0};$token=$null
  try{$token=[J592]::ReadAndClose({$attempt.reads++;'17:synthetic'},{$attempt.closes++;$false});throw 'false green'}
  catch{Check ($_.Exception.GetBaseException().Message -ceq 'identity-close') 'query-close-not-rejected'}
  Check ($null -eq $token -and $attempt.reads -eq 1 -and $attempt.closes -eq 1) 'query-close-count'
  $ids=11..14
  Check (@(Capture $ids $ids {param($n,$i);"$n"}).Count -eq 4) 'positive'
  Rejected {Capture @(11,12,13,99) $ids {throw 'looked up foreign PID'}} 'missing-member'
  Rejected {Capture $ids (11..13) {throw 'looked up missing PID'}} 'missing-member'
  Rejected {Admit {$false} {$true} {throw 'started despite failed assignment'}} 'assignment'
  Rejected {Admit {$true} {$false} {throw 'started without membership'}} 'membership'
  $failed=@{};Rejected {Drain {2} {$false} 1 0 $failed} 'terminate'
  Check ($failed.after -eq 2 -and $failed.terminate -eq $false) 'nonzero-with-survivor'
  Rejected {Drain {1} {$true} 2 0} 'surviving-member'
  Rejected {Drain {throw 'accounting'} {$true} 1 0} 'accounting'
  $empty=Drain {0} {throw 'killed empty job'} 1 0;Check ($empty.method -ceq 'already-empty') 'empty'
  $q=[Collections.Generic.Queue[int]]::new([int[]]@(3,1,0));$stopped=Drain {$q.Dequeue()} {$true} 2 0
  Check ($stopped.method -ceq 'owned-job-terminate' -and $stopped.before -eq 3) 'drained'
  Accept 0 $true $true $stopped
  Rejected {Accept 7 $true $true $stopped} 'incomplete-witness'
  Rejected {Accept 0 $true $false $stopped} 'incomplete-witness'
  'job592 policy controls passed';return
}
# No application or worker is started until all private state and the Job are available.
$phase='create';$ok=$false;$worker=$null;$j=[IntPtr]::Zero;$baseline=@();$bound=0;$drained=@{before=$null;after=$null;method='not-attempted';terminate=$null};$workerExit='not-confirmed'
$out=Join-Path $env:RUNNER_TEMP native-evidence
$resultFile=Join-Path $out result.json
try{
  $d=Join-Path $env:RUNNER_TEMP ('job592-'+[guid]::NewGuid().ToString('N'));New-Item -ItemType Directory -Path $d|Out-Null
  $env:NATIVE_592_CONTROL=$d
  $j=[J592]::Create();Check ([J592]::Sealed($j)) 'job-limits'
  $si=[Diagnostics.ProcessStartInfo]::new((Join-Path $PSHOME 'pwsh.exe'));$si.UseShellExecute=$false;$si.WorkingDirectory=(Get-Location).ProviderPath
  foreach($arg in @('-NoLogo','-NoProfile','-NonInteractive','-File',$PSCommandPath,'-Mode','Worker')){$si.ArgumentList.Add($arg)}
  $phase='assignment';$worker=[Diagnostics.Process]::Start($si);$handle=$worker.SafeHandle.DangerousGetHandle()
  Admit {[J592]::AssignProcessToJobObject($j,$handle)} {([J592]::Contains($j,$handle)) -and ![J592]::Contains($j,[Diagnostics.Process]::GetCurrentProcess().Handle) -and [J592]::Count($j) -eq 1} {[IO.File]::WriteAllText((Join-Path $d admit-tmp),[string]$worker.Id);[IO.File]::Move((Join-Path $d admit-tmp),(Join-Path $d admitted))}
  $exe=(Resolve-Path 'product/src-tauri/target/debug/omp-desktop.exe').Path;$rx=(Resolve-Path "$env:RUNNER_TEMP/receiver.exe").Path
  $nodeExe=(Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
  $images=@($nodeExe,$exe,$rx,$env:NATIVE_592_WV2);$timer=[Diagnostics.Stopwatch]::StartNew()
  while(!$worker.WaitForExit(80)){
    Check ($timer.Elapsed.TotalSeconds -lt 300) 'worker-timeout'
    if($bound -ge 2){continue};$step=$bound+1;$req=Join-Path $d "request-$step"
    if(![IO.File]::Exists($req)){continue};$phase="capture-$step"
    $r=Get-Content -Raw -LiteralPath $req|ConvertFrom-Json
    Check ($r.port -gt 0 -and $r.port -le 65535 -and @($r.receivers).Count -eq 1) 'identity'
    $listeners=@(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter "State=2 AND LocalPort=$([int]$r.port)" -Property LocalAddress,OwningProcess)
    $owners=@($listeners.OwningProcess|Sort-Object -Unique)
    Check ($listeners.Count -gt 0 -and $owners.Count -eq 1 -and !@($listeners|Where-Object LocalAddress -notin @('127.0.0.1','::1')).Count) 'listener'
    $wanted=@($r.node,$r.desktop)+@($r.receivers)+@($owners[0])
    $actual=@(Capture $wanted ([J592]::Members($j)) {param($n,$i);[J592]::Identity($j,$n,$images[$i])})
    if($step -eq 1){$baseline=$actual}else{Check (($actual -join '|') -ceq ($baseline -join '|')) 'changed-identity'}
    $bound=$step;[IO.File]::WriteAllText((Join-Path $d "ack-$step"),'bound')
    $phase='worker'
  }
  $workerExit=$(if($worker.ExitCode -eq 0){'zero'}else{'nonzero'})
  $phase='worker-result';$result=Get-Content -Raw -LiteralPath $resultFile|ConvertFrom-Json
  Check ($workerExit -ceq 'zero' -and $result.status -ceq 'awaiting-owned-cleanup' -and $result.scenarios.SavedRestoreCollision.status -ceq 'passed' -and
    $result.desktopStop -in @('original-handle','already-exited','exit-confirmed') -and $bound -eq 2) 'worker-result'
  Check ([J592]::Sealed($j)) 'job-limits';$ok=$true
}catch{$ok=$false
  if($phase -in @('capture-1','capture-2') -and $_.Exception.GetBaseException().Message -ceq 'identity-close'){$phase+='-identity-close'}
}finally{
  $failedPhase=$phase
  if($j -ne [IntPtr]::Zero){
    try{$phase='job-drain';$null=Drain {[J592]::Count($j)} {[J592]::TerminateJobObject($j,1)} 100 50 $drained
      Check ([J592]::Members($j).Length -eq 0) 'surviving-member'
    }catch{$ok=$false;$failedPhase='job-drain'}
    if(![J592]::CloseHandle($j)){$ok=$false;$failedPhase='job-handle'}
  }
  # If assignment failed before admission, the blocked bootstrap worker exits itself without spawning Node.
  if($worker){if(!$worker.WaitForExit(12000)){$ok=$false;$failedPhase='worker-exit'};$worker.Dispose()}
}
if($ok){try{Accept $(if($workerExit -ceq 'zero'){0}else{1}) ($result.status -ceq 'awaiting-owned-cleanup') ($bound -eq 2) $drained}catch{$ok=$false;$failedPhase='incomplete-witness'}}
$receipt=@{phase=$(if($ok){'complete'}else{$failedPhase});workerExit=$workerExit;identityCaptures=$bound;identitiesPerCapture=4;drain=$drained}
[IO.File]::WriteAllText((Join-Path $out 'owned-teardown.json'),($receipt|ConvertTo-Json -Depth 4))
if([IO.File]::Exists($resultFile)){
  $result=Get-Content -Raw -LiteralPath $resultFile|ConvertFrom-Json
  if($result.status -ceq 'awaiting-owned-cleanup'){
    $result.status=$(if($ok){'passed'}else{'failed'});if(!$ok){$result|Add-Member -NotePropertyName failure -NotePropertyValue 'owned-cleanup' -Force}
    [IO.File]::WriteAllText($resultFile,($result|ConvertTo-Json -Depth 16))
  }
}
if(!$ok){throw 'owned Windows witness did not complete'}
