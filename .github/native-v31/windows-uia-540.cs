// Public, proof-only owned Windows UI Automation/Win32 fixture. No renderer debugger.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

static class OwnedUia540 {
  const ushort MainReturn=0x1c;
  static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
  static readonly Encoding Utf8=new UTF8Encoding(false);
  static string root, stage="admission";
  static IntPtr window;
  static Process owned, receiver;
  static bool mainHeld;
  sealed class ProofError : Exception { public ProofError(string tag):base(tag){} }
  static void Need(bool ok,string tag){if(!ok)throw new ProofError(tag);}
  static void Report(object value){Console.WriteLine(Json.Serialize(value));Console.Out.Flush();}
  static void Step(string name){stage=name;Report(new{phase=stage});}
  static string Env(string key){return Environment.GetEnvironmentVariable(key)??"";}
  static string At(string name){return Path.Combine(root,name);}
  static bool Same(string a,string b){return String.Equals(a,b,StringComparison.OrdinalIgnoreCase);}
  static string Fold(string p){return (p??"").Replace('\\','/');}
  static bool Reparse(string path){return (File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0;}
  static void Admit(){
    Need(Env("GITHUB_ACTIONS")=="true"&&Env("RUNNER_ENVIRONMENT")=="github-hosted"&&
      Env("GITHUB_REPOSITORY")=="Omnividente/omp-desktop"&&Env("RUNNER_OS")=="Windows"&&
      Env("GITHUB_REF")=="refs/heads/dot/proof-v31-native"&&Env("GITHUB_EVENT_NAME")=="push"&&
      Env("GITHUB_RUN_ATTEMPT")=="1"&&Env("OMP_PROOF_MODE")=="hosted"&&Environment.UserInteractive&&
      Process.GetCurrentProcess().SessionId>0&&Environment.Is64BitProcess,"host-admission");
    root=Path.GetFullPath(Env("OMP_PROOF_ROOT"));
    string temp=Path.GetFullPath(Env("RUNNER_TEMP")).TrimEnd('\\')+"\\";
    Need(root.StartsWith(temp,StringComparison.OrdinalIgnoreCase)&&Directory.Exists(root)&&!Reparse(root)&&
      Same(Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName),root),"owned-root");
    SetProcessDPIAware();
  }
  static byte[] Read(string path,int bound){
    using(var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)){
      Need(file.Length<=bound,"evidence-bound");
      using(var result=new MemoryStream()){file.CopyTo(result);Need(result.Length<=bound,"evidence-bound");return result.ToArray();}
    }
  }
  static string Text(string path,int bound=65536){return Utf8.GetString(Read(path,bound)).TrimStart('\ufeff');}
  static Dictionary<string,object> ObjectFile(string p){return Json.Deserialize<Dictionary<string,object>>(Text(p));}
  static void WriteNew(string path,string text){
    using(var s=new StreamWriter(new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.Read),Utf8))s.Write(text);
  }
  static void Wait(string tag,Func<bool> test,int ms=5000){
    var t=Stopwatch.StartNew();
    do {
      try { if(test())return; }
      catch(ElementNotAvailableException){}
      catch(IOException){}
      Thread.Sleep(70);
    }while(t.ElapsedMilliseconds<ms);
    throw new ProofError(tag);
  }

  [DllImport("user32")] static extern bool SetProcessDPIAware();
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr hwnd);
  [DllImport("user32")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32")] static extern bool ShowWindowAsync(IntPtr hwnd,int cmd);
  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
  [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32")] static extern bool GetGUIThreadInfo(uint thread,ref GuiInfo info);
  [DllImport("user32")] static extern bool SetCursorPos(int x,int y);
  [DllImport("user32")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32")] static extern bool GetClientRect(IntPtr h,out WinRect rect);
  [DllImport("user32")] static extern bool ClientToScreen(IntPtr h,ref Point point);
  [DllImport("user32",SetLastError=true)] static extern uint SendInput(uint count,ref Input input,int size);
  [StructLayout(LayoutKind.Sequential)] struct WinRect{public int Left,Top,Right,Bottom;}
  [StructLayout(LayoutKind.Sequential)] struct GuiInfo{
    public int Size;public uint Flags;public IntPtr Active,Focus,Capture,Menu,Move,Caret;public WinRect CaretRect;
  }
  [StructLayout(LayoutKind.Sequential)] struct Input{public uint Type;public Data Body;}
  [StructLayout(LayoutKind.Explicit)] struct Data{
    [FieldOffset(0)]public Mouse Mouse;
    [FieldOffset(0)]public Key Key;
  }
  [StructLayout(LayoutKind.Sequential)] struct Mouse{public int X,Y;public uint Buttons,Flags,Time;public UIntPtr Extra;}
  [StructLayout(LayoutKind.Sequential)] struct Key{public ushort Vk,Scan;public uint Flags,Time;public UIntPtr Extra;}
  static bool Down(){return (GetAsyncKeyState(0x0d)&0x8000)!=0;}
  static uint Owner(bool foreground){
    Need(owned!=null&&!owned.HasExited&&owned.SessionId==Process.GetCurrentProcess().SessionId&&
      window!=IntPtr.Zero&&GetAncestor(window,2)==window&&IsWindowVisible(window)&&!IsIconic(window),"no-owned-visible-window");
    uint pid;
    uint thread=GetWindowThreadProcessId(window,out pid);
    Need(thread!=0&&pid==owned.Id&&(!foreground||GetForegroundWindow()==window),"window-owner");
    return thread;
  }
  static IntPtr KeyOwner(bool down){
    uint thread=Owner(true);
    var gui=new GuiInfo{Size=Marshal.SizeOf(typeof(GuiInfo))};
    Need(GetGUIThreadInfo(thread,ref gui)&&gui.Focus!=IntPtr.Zero&&GetAncestor(gui.Focus,2)==window&&
      Down()==down,"input-owner-return-state");
    return gui.Focus;
  }
  static void Send(Input packet){
    int size=Marshal.SizeOf(typeof(Input));
    Need(size==40&&SendInput(1,ref packet,size)==1,"sendinput");
  }
  static void Scan(ushort scan,bool up){Send(new Input{Type=1,Body=new Data{Key=new Key{Scan=scan,Flags=8u|(up?2u:0u)}}});}
  static void Return(bool wasDown,bool up){
    KeyOwner(wasDown); Scan(MainReturn,up); mainHeld=!up;
    Wait("return-bit",delegate{return GetForegroundWindow()==window&&Down()==!up;},1200);
    KeyOwner(!up);
  }
  static void Press(){Return(false,false);Return(true,true);}
  static void ShiftTab(){
    KeyOwner(false);Scan(0x2a,false);
    try{Scan(0x0f,false);Scan(0x0f,true);}finally{if(GetForegroundWindow()==window)Scan(0x2a,true);}
  }
  static void FilterText(){
    foreach(char c in "gammaunique"){
      KeyOwner(false);
      Send(new Input{Type=1,Body=new Data{Key=new Key{Scan=c,Flags=4}}});
      Send(new Input{Type=1,Body=new Data{Key=new Key{Scan=c,Flags=6}}});
    }
  }
  static void ClickPoint(int x,int y,bool foreground){
    Owner(foreground);
    var p=new Point(x,y);
    Need(GetAncestor(WindowFromPoint(p),2)==window&&SetCursorPos(x,y)&&
      GetAncestor(WindowFromPoint(p),2)==window,"native-hit-owner");
    Send(new Input{Type=0,Body=new Data{Mouse=new Mouse{Flags=2}}});
    Send(new Input{Type=0,Body=new Data{Mouse=new Mouse{Flags=4}}});
    Wait("foreground-click",delegate{return GetForegroundWindow()==window;},1600);
  }
  sealed class Row {
    public readonly string Name,Css;
    public readonly ControlType Type;
    public readonly System.Windows.Rect Bounds;
    public readonly bool Focus,Enabled,Off;
    public Row(AutomationElement item){
      var a=item.Cached;Name=a.Name??"";Css=a.ClassName??"";Type=a.ControlType;
      Bounds=a.BoundingRectangle;Focus=a.HasKeyboardFocus;Enabled=a.IsEnabled;Off=a.IsOffscreen;
    }
    public bool Class(string token){return Css.Split(' ').Contains(token);}
    public bool Clickable(){return Enabled&&!Off&&!Bounds.IsEmpty&&Bounds.Width>=2&&Bounds.Height>=2;}
  }
  static Row[] ReadUi(){
    Owner(false);
    var top=AutomationElement.FromHandle(window);
    Need(top!=null&&top.Current.ProcessId==owned.Id,"uia-root-pid");
    var cache=new CacheRequest{AutomationElementMode=AutomationElementMode.None};
    foreach(var prop in new[]{AutomationElement.NameProperty,AutomationElement.ClassNameProperty,AutomationElement.ControlTypeProperty,
      AutomationElement.HasKeyboardFocusProperty,AutomationElement.IsEnabledProperty,AutomationElement.IsOffscreenProperty,
      AutomationElement.BoundingRectangleProperty})cache.Add(prop);
    AutomationElementCollection nodes;
    using(cache.Activate()) nodes=top.FindAll(TreeScope.Descendants,Condition.TrueCondition);
    Need(nodes.Count<=1400,"uia-tree-bound");
    return nodes.Cast<AutomationElement>().Select(x=>new Row(x)).ToArray();
  }
  static Row One(Row[] rows,Func<Row,bool> match,bool clickable=false){
    var found=rows.Where(x=>match(x)&&(!clickable||x.Clickable())).ToArray();
    Need(found.Length<=1,"ambiguous-uia-control");
    return found.Length==1?found[0]:null;
  }
  static void Click(Func<Row,bool> match,bool activate=false){
    Row hit=null;
    Wait("uia-clickable",delegate{hit=One(ReadUi(),match,true);return hit!=null;});
    ClickPoint((int)(hit.Bounds.X+hit.Bounds.Width/2),(int)(hit.Bounds.Y+hit.Bounds.Height/2),!activate);
  }
  static void Stop(Process p){
    if(p==null)return;
    try{if(!p.HasExited){p.Kill();p.WaitForExit(3500);}}catch(InvalidOperationException){}
  }

  sealed class KeyField:TextBox {
    readonly string label;
    public KeyField(string name,int x){label=name;AccessibleName=name;Left=x;Top=30;Width=155;Height=70;
      Multiline=true;AcceptsReturn=true;Text="Synthetic";}
    protected override void WndProc(ref Message m){
      uint flags=unchecked((uint)m.LParam.ToInt64());
      if((m.Msg==0x100||m.Msg==0x101)&&m.WParam.ToInt64()==13&&(flags&0x01ff0000u)==0x001c0000u){
        File.AppendAllText(At("preflight-input.txt"),label+":"+(m.Msg==0x101?"up":((flags&0x40000000u)!=0?"repeat":"fresh"))+"\n",Utf8);
        return;
      }
      base.WndProc(ref m);
    }
  }
  static void Sink(){
    Exception error=null;
    var sta=new Thread(delegate(){
      try{
        using(var form=new Form{Text="Owned Windows chooser preflight",Width=390,Height=165,TopMost=true,
          StartPosition=FormStartPosition.CenterScreen,ShowInTaskbar=true}){
          var a=new KeyField("Fixture first",20);
          var b=new KeyField("Fixture second",195);
          form.Controls.Add(a);form.Controls.Add(b);
          form.Shown+=delegate{WriteNew(At("preflight-window.txt"),String.Join(":",new[]{
            form.Handle.ToInt64().ToString(),a.Handle.ToInt64().ToString(),b.Handle.ToInt64().ToString()}));};
          Application.Run(form);
        }
      }catch(Exception e){error=e;}
    });
    sta.SetApartmentState(ApartmentState.STA);
    sta.Start();sta.Join();
    if(error!=null)throw error;
  }
  static string[] SinkRows(){
    string p=At("preflight-input.txt");
    return File.Exists(p)?Text(p,4096).Split(new[]{'\n'},StringSplitOptions.RemoveEmptyEntries):new string[0];
  }
  static bool Field(Row r,string name){return r.Type==ControlType.Edit&&r.Name==name;}
  static void LegacyFixtureLookup(string label){
    // Observe what the previous readiness predicate requires; do not use it to choose the hit.
    try{
      var rows=ReadUi();
      var edits=rows.Where(r=>r.Type==ControlType.Edit).ToArray();
      var namedEdits=edits.Where(r=>Field(r,label)).ToArray();
      Report(new{point="fixture-old-uia-lookup",phase=stage,rows=rows.Length,editRows=edits.Length,
        namedEditRows=namedEdits.Length,disabled=namedEdits.Count(r=>!r.Enabled),
        offscreen=namedEdits.Count(r=>r.Off),emptyOrSmall=namedEdits.Count(r=>r.Bounds.IsEmpty||r.Bounds.Width<2||r.Bounds.Height<2),
        admittedOld=namedEdits.Count(r=>r.Clickable()),domProof=false});
    }catch(ElementNotAvailableException){
      Report(new{point="fixture-old-uia-lookup",phase=stage,providerUnavailable=true,domProof=false});
    }
  }
  static void OwnFixtureEdit(IntPtr edit,bool foreground){
    uint thread=Owner(foreground),pid;
    Need(edit!=IntPtr.Zero&&edit!=window&&GetAncestor(edit,1)==window&&GetAncestor(edit,2)==window&&
      IsWindowVisible(edit)&&IsWindowEnabled(edit)&&GetWindowThreadProcessId(edit,out pid)==thread&&pid==owned.Id,
      "fixture-child-hwnd-owner");
  }
  static void ClickFixtureEdit(IntPtr edit,bool foreground){
    OwnFixtureEdit(edit,foreground);
    WinRect rect;
    Need(GetClientRect(edit,out rect)&&rect.Left==0&&rect.Top==0&&rect.Right>=2&&rect.Bottom>=2,"fixture-client-rect");
    var target=new Point(rect.Right/2,rect.Bottom/2);
    Need(ClientToScreen(edit,ref target),"fixture-client-to-screen");
    Need(WindowFromPoint(target)==edit,"fixture-hit-before");
    Need(SetCursorPos(target.X,target.Y),"fixture-cursor-move");
    Point cursor;
    Need(GetCursorPos(out cursor)&&cursor==target,"fixture-cursor-position");
    OwnFixtureEdit(edit,foreground);
    Need(WindowFromPoint(cursor)==edit,"fixture-hit-after");
    Report(new{point="fixture-exact-client-hit",phase=stage,ownedEdit=true,domProof=false});
    Send(new Input{Type=0,Body=new Data{Mouse=new Mouse{Flags=2}}});
    Send(new Input{Type=0,Body=new Data{Mouse=new Mouse{Flags=4}}});
    Wait("fixture-foreground-after-click",()=>GetForegroundWindow()==window,1600);
  }
  static bool SameUiaHwnd(int handle,IntPtr edit){
    // UI Automation exposes HWND as Int32 even in an x64 process.
    return handle!=0&&unchecked((uint)handle)==unchecked((uint)edit.ToInt64());
  }
  static void FixtureFocus(IntPtr edit,string label,bool down){
    bool win32=false,fromHandle=false,ownEdit=false,focusedEdit=false;
    try{
      Wait("fixture-uia-focus",delegate{
        win32=KeyOwner(down)==edit;
        var source=AutomationElement.FromHandle(edit);
        var focused=AutomationElement.FocusedElement;
        fromHandle=source!=null;
        ownEdit=fromHandle&&source.Current.ProcessId==owned.Id&&source.Current.ControlType==ControlType.Edit&&
          SameUiaHwnd(source.Current.NativeWindowHandle,edit);
        focusedEdit=focused!=null&&focused.Current.ProcessId==owned.Id&&focused.Current.ControlType==ControlType.Edit&&
          SameUiaHwnd(focused.Current.NativeWindowHandle,edit)&&focused.Current.HasKeyboardFocus;
        return win32&&ownEdit&&focusedEdit&&KeyOwner(down)==edit;
      },1600);
    }finally{
      Report(new{point="fixture-focus-observation",phase=stage,fixture=label,win32,fromHandle,ownEdit,focusedEdit,domProof=false});
    }
  }
  static void FixtureReturn(IntPtr edit,bool wasDown,bool up){
    Need(KeyOwner(wasDown)==edit,"fixture-key-focus-before");
    Return(wasDown,up);
    Need(KeyOwner(!up)==edit,"fixture-key-focus-after");
  }
  static void Preflight(){
    Step("preflight-own-two-edits");
    var current=Process.GetCurrentProcess().MainModule.FileName;
    owned=Process.Start(new ProcessStartInfo(current,"--sink"){UseShellExecute=false,WorkingDirectory=root});
    IntPtr first=IntPtr.Zero,second=IntPtr.Zero;
    Wait("preflight-shown-hwnds",delegate{
      var p=At("preflight-window.txt");
      if(!File.Exists(p))return false;
      var fields=Text(p,160).Split(':');
      long formId,firstId,secondId;
      if(fields.Length!=3||!Int64.TryParse(fields[0],out formId)||!Int64.TryParse(fields[1],out firstId)||
         !Int64.TryParse(fields[2],out secondId)||formId<=0||firstId<=0||secondId<=0)return false;
      window=new IntPtr(formId);first=new IntPtr(firstId);second=new IntPtr(secondId);return true;
    });
    Need(Same(owned.MainModule.FileName,current)&&first!=second,"preflight-binary-or-overlap");
    OwnFixtureEdit(first,false);OwnFixtureEdit(second,false);
    Step("preflight-first-edit-click");
    LegacyFixtureLookup("Fixture first");
    ClickFixtureEdit(first,false);
    Step("preflight-first-edit-focus");
    FixtureFocus(first,"first",false);
    Step("preflight-first-edit-return");
    FixtureReturn(first,false,false);
    Wait("preflight-first-fresh",()=>SinkRows().Contains("Fixture first:fresh"));
    FixtureReturn(first,true,false);
    Wait("preflight-first-repeat",()=>SinkRows().Contains("Fixture first:repeat"));
    Need(KeyOwner(true)==first,"fixture-off-first-before-retarget");
    Step("preflight-second-edit-click-held");
    LegacyFixtureLookup("Fixture second");
    ClickFixtureEdit(second,true);
    Step("preflight-second-edit-focus-held");
    FixtureFocus(second,"second",true);
    Step("preflight-second-edit-return-held");
    FixtureReturn(second,true,false);
    Wait("preflight-second-repeat",()=>SinkRows().Contains("Fixture second:repeat"));
    Need(!SinkRows().Any(x=>x.EndsWith(":up")||x=="Fixture second:fresh"),"preflight-early-up-or-fresh");
    FixtureReturn(second,true,true);
    Wait("preflight-second-up",()=>SinkRows().Count(x=>x=="Fixture second:up")==1);
    var evidence=SinkRows();
    Need(evidence.Count(x=>x=="Fixture first:fresh")==1&&evidence.Last()=="Fixture second:up"&&
      evidence.Count(x=>x.EndsWith(":up"))==1,"preflight-exact-case");
    Report(new{result="WINDOWS_540_UIA_INPUT_PREFLIGHT",firstRepeat=evidence.Count(x=>x=="Fixture first:repeat"),
      retargetedRepeat=evidence.Count(x=>x=="Fixture second:repeat"),sinkMainKeyup=1,ownedHwnd=true,
      app=false,webviewLoaded=false,conpty=false,domProof=false});
  }

  static string settings, alpha, beta, gamma;
  static string ledger;
  static readonly List<string> changes=new List<string>();
  static string Selected(Row[] rows){
    var r=One(rows,x=>x.Class("project-switcher-trigger"));
    if(r==null)return "";
    if(r.Name=="Switch project: Alpha")return "A";
    if(r.Name=="Switch project: Beta")return "B";
    if(r.Name=="Switch project: GammaUnique")return "C";
    return "";
  }
  static bool Saved(string p){return File.Exists(settings)&&Same(Fold(Convert.ToString(ObjectFile(settings)["lastWorkspace"])),Fold(p));}
  static Row[] Observe(){
    var rows=ReadUi();
    string p=Selected(rows);
    if(p!=""&&(changes.Count==0||changes.Last()!=p))changes.Add(p);
    return rows;
  }
  static bool Search(Row r){return r.Type==ControlType.Edit&&r.Name=="Search by name or path";}
  static bool Action(Row r){return r.Type==ControlType.Button&&r.Class("project-switcher-tab-project")&&
    Fold(r.Name).EndsWith("("+Fold(beta)+")",StringComparison.OrdinalIgnoreCase);}
  static bool Tab(Row r){return r.Type==ControlType.Button&&r.Name.StartsWith("New · Beta —",StringComparison.Ordinal);}
  static bool Terminal(Row r){return r.Class("xterm-helper-textarea")||
    (r.Type==ControlType.Edit&&(r.Name=="Terminal input"||r.Name=="Terminal"));}
  static bool UniqueC(Row[] rows){
    var results=rows.Where(x=>x.Type==ControlType.Button&&x.Class("project-switcher-result")).ToArray();
    return results.Length==1&&results[0].Name.StartsWith("GammaUnique",StringComparison.Ordinal)&&
      Fold(results[0].Name).EndsWith(Fold(gamma),StringComparison.OrdinalIgnoreCase);
  }
  static string CursorFocus(Row[] rows){
    var r=One(rows,x=>x.Focus&&(Action(x)||Search(x)||Terminal(x)));
    return r==null?"other":Action(r)?"action":Search(r)?"search":"terminal";
  }
  static void Alive(){
    Need(receiver!=null&&!receiver.HasExited&&receiver.SessionId==owned.SessionId&&
      Same(receiver.MainModule.FileName,At("omp-receiver.exe"))&&
      Directory.GetFiles(At("receiver"),"*.json").Length==1&&Directory.GetFiles(At("receiver"),"attempt-*").Length==1,
      "same-one-conpty-receiver");
  }
  static byte[] Ledger(){return Read(ledger,32);}
  static void Zero(){Alive();Need(Ledger().Length==0,"unsolicited-conpty-bytes");}
  static IntPtr StillA(string focus,bool down){
    var before=KeyOwner(down);
    var rows=Observe();
    var ui=Selected(rows);var focused=CursorFocus(rows);
    bool saved=Saved(alpha), unique=UniqueC(rows);
    if(before!=KeyOwner(down)||focused!=focus||ui!="A"||!saved||!unique||
       One(rows,Action)==null||One(rows,Search)==null||One(rows,Tab)==null){
      Report(new{result="WINDOWS_540_A_CHECK_REJECTED",phase=stage,ui=ui,
        saved=saved?"A":Saved(beta)?"B":Saved(gamma)?"C":"unknown",focus=focused,
        chooser=One(rows,Search)!=null,uniqueC=unique,returnDown=down,unexpectedBytes=Ledger().Length,domProof=false});
      throw new ProofError("A-chooser-focus-or-save-changed");
    }
    Zero();return before;
  }
  static void Arrive(string route,string path){
    Wait("exact-project-"+route,delegate{
      var rows=Observe();
      return Selected(rows)==route&&Saved(path)&&One(rows,Search)==null&&One(rows,Tab)!=null;
    });
  }
  static void TraceOwned(string phase,int downs,IntPtr focus,bool down){
    Report(new{point=phase,heldWin32Downs=downs,pid=owned.Id,hwnd=window.ToInt64(),
      inputHwnd=focus.ToInt64(),returnDown=down,appSelected="A",saved="A",unexpectedBytes=0,domProof=false});
  }
  static int PrepareA(){
    Click(x=>x.Type==ControlType.Button&&x.Class("project-item")&&x.Name.StartsWith("Alpha,",StringComparison.Ordinal));
    Arrive("A",alpha);
    Click(Tab);Arrive("A",alpha);
    Click(x=>x.Class("project-switcher-trigger")&&x.Name=="Switch project: Alpha");
    Wait("chooser-search-action",()=>{var rows=Observe();return CursorFocus(rows)=="search"&&One(rows,Action)!=null;});
    FilterText();
    Wait("unique-gamma-C",()=>UniqueC(Observe()));
    StillA("search",false);ShiftTab();
    Wait("shortcut-B-focus",()=>CursorFocus(Observe())=="action");
    StillA("action",false);
    Need(changes.Count>0&&changes.Last()=="A","missing-A-mark");
    return changes.Count-1;
  }
  static void HoldAction(){
    Return(false,false);
    for(int i=1;i<=2;i++){StillA("action",true);Return(true,false);}
    TraceOwned("action-initial-and-two-held-downs",2,StillA("action",true),true);
  }
  static void SameTransition(int mark,string after){
    Need(changes.Skip(mark).SequenceEqual(new[]{"A",after}),"unexpected-project-transitions");
  }

  static string Browser(){
    string[] installed=Env("OMP_540_WEBVIEW_VERSIONS").Split(',');
    string admitted=String.Empty;
    Wait("owned-webview2-runtime",delegate{
      using(var q=new ManagementObjectSearcher("SELECT ProcessId,ExecutablePath,CommandLine FROM Win32_Process WHERE ParentProcessId="+
        owned.Id+" AND Name='msedgewebview2.exe'"))
      using(var rows=q.Get()){
        foreach(ManagementObject row in rows){
          string path=Convert.ToString(row["ExecutablePath"]), cmd=Convert.ToString(row["CommandLine"]);
          if(!Same(Path.GetFileName(path),"msedgewebview2.exe")||!Path.IsPathRooted(path)||
             cmd.IndexOf(At("wv-data"),StringComparison.OrdinalIgnoreCase)<0)continue;
          string version=FileVersionInfo.GetVersionInfo(path).ProductVersion??"";
          if(Regex.IsMatch(version,@"^\d+(\.\d+){3}$")&&installed.Contains(version))admitted=version;
        }
      }
      return admitted!="";
    },16000);
    return admitted;
  }
  static void Run(){
    Step("owned-empty-profile");
    settings=Env("OMP_540_SETTINGS");
    Need(Path.GetFileName(settings)=="settings.json"&&Path.GetFileName(Path.GetDirectoryName(settings))=="com.ompdesk.desktop"&&
      !Directory.Exists(Path.GetDirectoryName(settings)),"existing-desktop-profile");
    alpha=At("Alpha");beta=At(@"B\Twin");gamma=At(@"GammaUnique\Twin");
    foreach(var dir in new[]{alpha,beta,gamma,At("receiver"),At("history"),At("omp-agent"),At("run"),At("app")})
      Directory.CreateDirectory(dir);
    string exe=At(@"app\omp-desktop.exe"), cli=At("omp-receiver.exe");
    Need(File.Exists(exe)&&File.Exists(cli)&&!Reparse(exe)&&!Reparse(cli),"owned-exe");
    Directory.CreateDirectory(Path.GetDirectoryName(settings));
    WriteNew(settings,Json.Serialize(new{ompExecutable=cli,sessionRoot=At("history"),lastWorkspace=beta,
      language="en",desktopTheme="dark",railMode="expanded",recentWorkspaces=new[]{alpha,beta,gamma},
      workspaceNames=new Dictionary<string,string>{{Fold(beta).ToLowerInvariant(),"Beta"},{Fold(gamma).ToLowerInvariant(),"GammaUnique"}},
      appFontSize=16,terminalFontSize=12}));
    var samplePaths=new[]{alpha,beta,gamma};
    for(int i=0;i<samplePaths.Length;i++){
      const string t="2026-10-01T00:00:00Z";
      var header=new{type="session",version=3,id="native-540-"+i,timestamp=t,cwd=samplePaths[i],title="Synthetic fixture "+i};
      var text=new{type="message",id="u",parentId=(string)null,timestamp=t,message=new{role="user",content=new[]{new{type="text",text="Synthetic test"}}}};
      WriteNew(At(Path.Combine("history",i+".jsonl")),Json.Serialize(header)+"\n"+Json.Serialize(text)+"\n");
    }
    var start=new ProcessStartInfo(exe){UseShellExecute=false,WorkingDirectory=root};
    start.EnvironmentVariables["OMP_EXECUTABLE"]=cli;
    start.EnvironmentVariables["PI_CODING_AGENT_DIR"]=At("omp-agent");
    start.EnvironmentVariables["CODEX_HOME"]=At("no-codex");
    start.EnvironmentVariables["TEMP"]=At("run");
    start.EnvironmentVariables["TMP"]=At("run");
    start.EnvironmentVariables["WEBVIEW2_USER_DATA_FOLDER"]=At("wv-data");
    start.EnvironmentVariables["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"]="--force-renderer-accessibility --disable-background-networking";
    foreach(string key in new[]{"HTTP_PROXY","HTTPS_PROXY","ALL_PROXY"})start.EnvironmentVariables[key]="http://127.0.0.1:1";
    start.EnvironmentVariables["NO_PROXY"]="localhost,127.0.0.1,::1";
    start.EnvironmentVariables["OMP_OFFLINE"]="1";
    Step("visible-app-webview2");
    owned=Process.Start(start);
    Wait("app-main-window",delegate{if(owned.HasExited)throw new ProofError("app-exited");owned.Refresh();window=owned.MainWindowHandle;
      return window!=IntPtr.Zero&&IsWindowVisible(window)&&!IsIconic(window);},25000);
    Need(Same(owned.MainModule.FileName,exe),"running-exe-mismatch");
    Owner(false);
    string browser=Browser();
    Report(new{phase="owned-webview2",runningVersion=browser,appPid=owned.Id,appHwnd=window.ToInt64(),domProof=false});
    ShowWindowAsync(window,3);SetForegroundWindow(window);
    Step("real-B-ConPTY");
    Wait("bootstrap-B",()=>Selected(Observe())=="B"&&Saved(beta),18000);
    Click(r=>r.Class("workspace-new")&&r.Name=="New session",true);
    string info=null;
    Wait("receiver-metadata",delegate{
      var files=Directory.GetFiles(At("receiver"),"*.json");
      Need(files.Length<=1,"extra-conpty-receiver");
      if(files.Length==0)return false;info=files[0];return new FileInfo(info).Length>12;
    },12000);
    var id=ObjectFile(info);
    int pid=Convert.ToInt32(id["pid"]);string terminal=Convert.ToString(id["terminalId"]);
    Need(Convert.ToString(id["project"])=="B"&&Regex.IsMatch(terminal,@"^terminal-"+owned.Id+@"-\d+$"),"wrong-terminal-owner");
    receiver=Process.GetProcessById(pid);
    ledger=At(Path.Combine("receiver",pid+".bin"));
    Need(Text(At(Path.Combine("receiver","attempt-"+pid)),8)=="B","wrong-B-launch");
    Wait("B-tab",()=>One(Observe(),Tab)!=null);
    Zero();
    Step("positive-B-actual-release");
    int first=PrepareA();
    HoldAction();Return(true,true);
    Arrive("B",beta);SameTransition(first,"B");Zero();
    Report(new{result="WINDOWS_540_POSITIVE_B",path=new[]{"A","B"},matchedRelease=true,unexpectedBytes=0});
    Step("held-main-B-to-search");
    int mark=PrepareA();
    HoldAction();
    Click(Search); // Do not change keyboard focus with a second key during the hold.
    Wait("retarget-search-focus",()=>CursorFocus(Observe())=="search");
    IntPtr target=StillA("search",true);
    for(int i=1;i<=3;i++){
      Need(StillA("search",true)==target,"search-input-window-changed");
      Return(true,false);
      Thread.Sleep(180);
      IntPtr after=StillA("search",true);
      Need(after==target,"search-input-window-changed");
      TraceOwned("same-hold-search-repeat",i,after,true);
    }
    Need(changes.Skip(mark).SequenceEqual(new[]{"A"}),"early-held-selection");
    Step("real-search-release-then-fresh-C");
    Return(true,true);Thread.Sleep(160);
    Need(StillA("search",false)==target&&changes.Skip(mark).SequenceEqual(new[]{"A"}),"release-spurious-selection");
    Press();Arrive("C",gamma);SameTransition(mark,"C");Zero();
    Step("one-deliberate-ConPTY-CR");
    Click(Tab);
    Thread.Sleep(180);
    if(CursorFocus(Observe())!="terminal"){
      WinRect client;
      Need(GetClientRect(window,out client)&&client.Right>=700&&client.Bottom>=480,"terminal-client");
      var location=new Point(client.Right*2/3,client.Bottom*2/3);
      Need(ClientToScreen(window,ref location),"terminal-coordinate");
      ClickPoint(location.X,location.Y,true);
    }
    Wait("original-terminal-focus",()=>CursorFocus(Observe())=="terminal");
    Need(Selected(Observe())=="C"&&Saved(gamma),"terminal-focus-or-project");
    Zero();Press();
    Wait("one-raw-CR",()=>Ledger().SequenceEqual(new byte[]{13}));
    Thread.Sleep(260);
    Alive();Need(Ledger().SequenceEqual(new byte[]{13})&&!Down(),"unexpected-terminal-bytes");
    Arrive("C",gamma);SameTransition(mark,"C");
    Report(new{result="WINDOWS_540_BEHAVIOR_PASS",evidence="owned-UIA-Win32-ConPTY",webview2=browser,
      productTree=Env("OMP_PROOF_APP_TREE"),binarySha256=Env("OMP_PROOF_BINARY_SHA256"),samePid=true,receiverPid=pid,
      retargetedHeldWin32Downs=3,selectedBeforeAfterRelease=new[]{"A","A"},freshSelection="C",
      unexpectedBytes=0,deliberateCR=1,cliAdvertised="19.7.0",officialCli=false,baselineRed=false,domProof=false});
  }
  [MTAThread]
  static int Main(string[] args){
    try{
      Admit();
      Need(args.Length==1,"exact-mode");
      if(args[0]=="--sink")Sink();
      else if(args[0]=="--preflight")Preflight();
      else if(args[0]=="--run")Run();
      else throw new ProofError("exact-mode");
      return 0;
    } catch(ProofError e){Report(new{result="WINDOWS_540_INCOMPLETE_OR_REJECTED",phase=stage,code=e.Message,domProof=false});return 1;}
      catch(Exception e){Report(new{result="WINDOWS_540_INCOMPLETE_OR_REJECTED",phase=stage,code=e.GetType().Name,domProof=false});return 1;}
    finally{
      if(mainHeld&&window!=IntPtr.Zero&&GetForegroundWindow()==window)try{KeyOwner(true);Scan(MainReturn,true);}catch(ProofError){}
      if(receiver!=null)try{WriteNew(At(Path.Combine("receiver","stop")),"");}catch(IOException){}
      Stop(owned);
    }
  }
}
