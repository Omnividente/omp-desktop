# Executed only by the caller for its own exact disposable process and foreground
# window. No global input or UI Automation query of another process.
$ErrorActionPreference='Stop'
$stage='native-pinvoke'
function Receipt([string]$status,[string]$member,[hashtable]$extra=@{}) {
    $out=[ordered]@{status=$status;member=$member;psVersion=$PSVersionTable.PSVersion.ToString()};foreach($k in $extra.Keys){$out[$k]=$extra[$k]}
    [pscustomobject]$out | ConvertTo-Json -Compress
    exit 0
}
try {
    Add-Type -Name Window -Namespace Restore613 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h,uint c);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,System.Text.StringBuilder s,int n);
[System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern int GetClassName(IntPtr h,System.Text.StringBuilder s,int n);
[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)] public struct KEYBDINPUT {public ushort wVk,wScan;public uint flags,time;public UIntPtr extra;}
[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)] public struct MOUSEINPUT {public int dx,dy;public uint data,flags,time;public UIntPtr extra;}
[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Explicit)] public struct IU {
 [System.Runtime.InteropServices.FieldOffset(0)] public KEYBDINPUT ki;
 [System.Runtime.InteropServices.FieldOffset(0)] public MOUSEINPUT mi;
}
[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)] public struct INPUT {public uint type;public IU u;}
[System.Runtime.InteropServices.DllImport("user32.dll",SetLastError=true)] public static extern uint SendInput(uint count,INPUT[] items,int size);
public static uint EscapeOwned(IntPtr expected,uint pid) {
 uint owner=0;
 if(GetForegroundWindow()!=expected||GetWindowThreadProcessId(expected,out owner)==0||owner!=pid)return 0;
 int size=System.Runtime.InteropServices.Marshal.SizeOf(typeof(INPUT));if(size!=40)return 0;
 INPUT down=new INPUT();down.type=1;down.u.ki.wVk=0x1b;
 INPUT up=down;up.u.ki.flags=2;
 return SendInput(2,new INPUT[]{down,up},size);
}
'@
    $stage='desktop-owner';$p=Get-Process -Id $pidWanted
    if($p.Path -ine $exeWanted -or $p.SessionId -le 0 -or ![Environment]::UserInteractive){Receipt 'refused' $stage}
    $stage='foreground';$h=[Restore613.Window]::GetForegroundWindow();[uint32]$owner=0
    if(!$h -or ![Restore613.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $pidWanted){Receipt 'waiting' $stage}
    $stage='native-title';$title=[Text.StringBuilder]::new(192)
    if([Restore613.Window]::GetWindowText($h,$title,$title.Capacity) -le 0){Receipt 'refused' $stage}
    if($mode -in @('parent','closed')){
        if($title.ToString() -cne 'OMP 613 diagnostic parent'){Receipt 'waiting' $stage}
        if(![Restore613.Window]::IsWindowVisible($h) -or ![Restore613.Window]::IsWindowEnabled($h)){Receipt 'refused' 'parent-visible-enabled'}
        if($mode -eq 'closed'){
            if($h.ToInt64().ToString() -cne $parentWanted){Receipt 'refused' 'parent-identity'}
            $old=[IntPtr]([Int64]::Parse($dialogWanted))
            if([Restore613.Window]::IsWindow($old)){Receipt 'waiting' 'dialog-still-present'}
        }
        Receipt 'ready' 'parent' @{handle=$h.ToInt64().ToString()}
    }
    if($title.ToString() -cne $expectedTitle){Receipt 'waiting' $stage}
    $stage='native-dialog-parent'
    if([Restore613.Window]::GetWindow($h,4).ToInt64().ToString() -cne $parentWanted -or ![Restore613.Window]::IsWindowVisible($h) -or ![Restore613.Window]::IsWindowEnabled($h)){Receipt 'refused' $stage}
    $stage='native-dialog-class';$cls=[Text.StringBuilder]::new(64)
    if([Restore613.Window]::GetClassName($h,$cls,$cls.Capacity) -le 0 -or $cls.ToString() -cne '#32770'){Receipt 'refused' $stage}
    if($mode -eq 'dialog'){Receipt 'ready' 'dialog' @{handle=$h.ToInt64().ToString()}}
    if($h.ToInt64().ToString() -cne $dialogWanted){Receipt 'refused' 'dialog-identity'}
    if($mode -eq 'wrong-title'){Receipt 'refused' 'negative-unexpected-title'} # never dispatch input
    if($mode -eq 'focus'){
        $stage='owned-escape';$n=[Restore613.Window]::EscapeOwned($h,[uint32]$pidWanted)
        if($n -ne 2){Receipt 'refused' $stage}
        Receipt 'delivered' 'focused-sendinput'
    }
    if($mode -ne 'old'){Receipt 'refused' 'mode'}
    # Preserve the prior R4 UIAutomation operation, separately naming each member.
    $stage='assembly-client';Add-Type -AssemblyName UIAutomationClient
    $stage='assembly-types';Add-Type -AssemblyName UIAutomationTypes
    $stage='uia-from-handle';$dlg=[System.Windows.Automation.AutomationElement]::FromHandle($h)
    if(!$dlg){Receipt 'refused' $stage}
    $stage='uia-title';if($dlg.Current.Name -cne 'Recover session ownership'){Receipt 'refused' $stage}
    $stage='uia-offscreen';if($dlg.Current.IsOffscreen){Receipt 'refused' $stage}
    $stage='uia-owner';if($dlg.Current.ProcessId -ne $pidWanted){Receipt 'refused' $stage}
    $stage='uia-window-type';if($dlg.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window){Receipt 'refused' $stage}
    $stage='uia-conditions'
    $bt=[System.Windows.Automation.AndCondition]::new(
      [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Cancel'),
      [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button))
    $stage='uia-find-all';$bs=@($dlg.FindAll([System.Windows.Automation.TreeScope]::Descendants,$bt))
    $stage='uia-cancel-count';if($bs.Count -ne 1){Receipt 'refused' $stage @{count=[Math]::Min(10,$bs.Count)}}
    $stage='uia-cancel-enabled';if(!$bs[0].Current.IsEnabled){Receipt 'refused' $stage}
    $stage='uia-cancel-offscreen';if($bs[0].Current.IsOffscreen){Receipt 'refused' $stage}
    $stage='uia-cancel-owner';if($bs[0].Current.ProcessId -ne $pidWanted){Receipt 'refused' $stage}
    $stage='uia-pattern';$pattern=$bs[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $stage='uia-foreground-recheck';[uint32]$live=0
    if([Restore613.Window]::GetForegroundWindow() -ne $h -or ![Restore613.Window]::GetWindowThreadProcessId($h,[ref]$live) -or $live -ne $pidWanted){Receipt 'refused' $stage}
    $stage='uia-invoke';$pattern.Invoke()
    Receipt 'delivered' 'uia-invoke'
} catch {
    $name=$_.Exception.GetType().FullName
    if($name -cnotmatch '^[A-Za-z0-9._]{1,100}$'){$name='unknown'}
    Receipt 'error' $stage @{exception=$name;hresult=[int]$_.Exception.HResult}
}
