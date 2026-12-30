param(
  [Parameter(Mandatory)][ValidateSet('bind','pick','key','gone','closed')][string]$Action,
  [Parameter(Mandatory)][int]$DesktopPid,
  [Parameter(Mandatory)][string]$Exe,
  [string]$Start='', [string]$Main='', [string]$Source='',
  [ValidateSet('','Tab','Down')][string]$Key=''
)
$ErrorActionPreference='Stop'
# Do not print native paths, UIA trees or command errors.
try {
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class Import653 {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
 delegate bool EnumProc(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
 public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h,out p); return p; }
 public static string Text(IntPtr h) { var s=new StringBuilder(160); GetWindowText(h,s,s.Capacity); return s.ToString(); }
 public static string Class(IntPtr h) { var s=new StringBuilder(160); GetClassName(h,s,s.Capacity); return s.ToString(); }
 public static IntPtr[] Choosers(uint pid) {
  var a=new List<IntPtr>();
  if(!EnumWindows((h,l)=> { if(Pid(h)==pid && IsWindowVisible(h) && Text(h)=="Import Codex/OMP") a.Add(h); return true; },IntPtr.Zero))
   throw new Exception("enum");
  return a.ToArray();
 }
}
'@
function Need($condition) { if (!$condition) { throw 'guard' } }
function Actor {
  $p=[Diagnostics.Process]::GetProcessById($DesktopPid)
  Need ($p.Path -ceq $Exe)
  if ($Start) { Need ($p.StartTime.ToUniversalTime().Ticks.ToString() -ceq $Start) }
  return $p
}
function MainWindow {
  $null=Actor
  $h=[IntPtr]([long]$Main)
  Need ([Import653]::IsWindow($h) -and [Import653]::IsWindowVisible($h) -and
    [Import653]::Pid($h) -eq $DesktopPid -and [Import653]::Text($h) -ceq 'OMP Desktop')
  return $h
}
function OwnedChooser($h,$owner) {
  $null=Actor
  $a=@([Import653]::Choosers([uint32]$DesktopPid))
  Need ($a.Count -eq 1 -and $a[0] -eq $h -and $h -ne $owner -and
    [Import653]::Class($h) -ceq '#32770' -and [Import653]::GetWindow($h,4) -eq $owner -and
    [Import653]::GetForegroundWindow() -eq $h)
}
switch ($Action) {
 'gone' {
   $p=Get-Process -Id $DesktopPid -ErrorAction SilentlyContinue
   Need (!$p -or $p.StartTime.ToUniversalTime().Ticks.ToString() -cne $Start)
   'gone'
 }
 'bind' {
   $p=Actor
   $h=$p.MainWindowHandle
   Need ($h -ne [IntPtr]::Zero -and [Import653]::Pid($h) -eq $DesktopPid -and
     [Import653]::Text($h) -ceq 'OMP Desktop' -and @([Import653]::Choosers([uint32]$DesktopPid)).Count -eq 0)
   if ([Import653]::GetForegroundWindow() -ne $h) { $null=[Import653]::SetForegroundWindow($h) }
   Need ([Import653]::GetForegroundWindow() -eq $h)
   "$($p.StartTime.ToUniversalTime().Ticks):$($h.ToInt64())"
 }
 'closed' {
   $h=MainWindow
   $limit=[Diagnostics.Stopwatch]::StartNew()
   do {
     $null=Actor
     $a=@([Import653]::Choosers([uint32]$DesktopPid))
     Need ($a.Count -le 1)
     if ($a.Count -eq 0 -and [Import653]::GetForegroundWindow() -eq $h) { 'closed'; return }
     Start-Sleep -Milliseconds 100
   } while ($limit.ElapsedMilliseconds -lt 5000)
   throw 'chooser-not-closed'
 }
 'key' {
   $h=MainWindow
   Need ([Import653]::GetForegroundWindow() -eq $h -and @([Import653]::Choosers([uint32]$DesktopPid)).Count -eq 0)
   [System.Windows.Forms.SendKeys]::SendWait(@{Tab='{TAB}';Down='{DOWN}'}[$Key])
   Need ([Import653]::GetForegroundWindow() -eq $h)
   'key'
 }
 'pick' {
   $owner=MainWindow
   Need ([IO.Path]::IsPathRooted($Source) -and [IO.File]::Exists($Source) -and $Source -cmatch '^[A-Za-z]:\\[A-Za-z0-9_.\\ -]+\.jsonl$')
   $limit=[Diagnostics.Stopwatch]::StartNew()
   do {
     $null=Actor
     $a=@([Import653]::Choosers([uint32]$DesktopPid))
     Need ($a.Count -le 1)
     if ($a.Count -eq 1) { break }
     Start-Sleep -Milliseconds 100
   } while ($limit.ElapsedMilliseconds -lt 9000)
   Need ($a.Count -eq 1)
   $h=$a[0]
   OwnedChooser $h $owner
   $root=[System.Windows.Automation.AutomationElement]::FromHandle($h)
   Need ($root.Current.ProcessId -eq $DesktopPid)
   $scope=[System.Windows.Automation.TreeScope]::Descendants
   $prop=[System.Windows.Automation.AutomationElement]::AutomationIdProperty
   $name=[System.Windows.Automation.PropertyCondition]::new($prop,'1148')
   $fields=@($root.FindAll($scope,$name))
   Need ($fields.Count -eq 1)
   $field=$fields[0]
   if ($field.Current.ControlType -eq [System.Windows.Automation.ControlType]::ComboBox) {
     $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit)
     $edits=@($field.FindAll($scope,$condition))
     Need ($edits.Count -eq 1)
     $field=$edits[0]
   }
   Need ($field.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and
     $field.Current.ProcessId -eq $DesktopPid -and $field.Current.IsEnabled -and !$field.Current.IsOffscreen)
   $value=$field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
   Need (!$value.Current.IsReadOnly)
   OwnedChooser $h $owner
   $value.SetValue($Source)
   Need ($value.Current.Value -ceq $Source)
   $buttons=@($root.FindAll($scope,([System.Windows.Automation.PropertyCondition]::new($prop,'1'))))
   Need ($buttons.Count -eq 1)
   $button=$buttons[0]
   Need ($button.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
     $button.Current.ProcessId -eq $DesktopPid -and $button.Current.Name -ceq 'Open' -and
     $button.Current.IsEnabled -and !$button.Current.IsOffscreen)
   OwnedChooser $h $owner
   $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
   'picked'
 }
}
} catch { [Console]::Error.WriteLine('native-window-guard'); exit 1 }
