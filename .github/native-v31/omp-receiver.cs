// Owned native probe only; new/observational code, not application code.
// ConPTY input reader follows the already-run #536 key-down / text-bearing VK_MENU key-up rule.
using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using System.Text.RegularExpressions;

class NativeFixture {
  static readonly string root=Environment.GetEnvironmentVariable("OMP_PROOF_ROOT");
  static readonly Encoding Utf8=new UTF8Encoding(false);
  sealed class Guard : Exception { public Guard(string tag) : base(tag) {} }
  static void Require(bool ok,string tag){if(!ok)throw new Guard(tag);}
  static void Admit(){
    Require(Environment.GetEnvironmentVariable("OMP_PROOF_MODE")=="hosted" &&
      Environment.GetEnvironmentVariable("RUNNER_ENVIRONMENT")=="github-hosted" &&
      Environment.GetEnvironmentVariable("GITHUB_ACTIONS")=="true" &&
      Environment.UserInteractive && Process.GetCurrentProcess().SessionId>0 &&
      !String.IsNullOrEmpty(root),"disposable Windows UI required");
    string temp=Path.GetFullPath(Environment.GetEnvironmentVariable("RUNNER_TEMP")).TrimEnd('\\')+"\\";
    Require(Path.GetFullPath(root).StartsWith(temp,StringComparison.OrdinalIgnoreCase) &&
      Directory.Exists(root),"bad fixture root");
  }
  static int Main(string[] args){
    try {
      Admit();
      if(args.Length==1 && (args[0]=="--version" || args[0]=="-v")) {Console.WriteLine("19.7.0");return 0;}
      if(args.Length==1 && args[0]=="--inert") {Inert();return 0;}
      if(args.Length>=3 && args[0]=="--control") {Control(args);return 0;}
      string id=Environment.GetEnvironmentVariable("TERM_SESSION_ID");
      if(String.IsNullOrEmpty(id)){Console.WriteLine("[]");return 0;}
      Receive(id);
      return 0;
    } catch(Guard e) {Console.Error.WriteLine("Owned guard: "+e.Message);return 31;}
      catch(Exception) {Console.Error.WriteLine("Owned guard: native exception");return 31;}
  }
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int id);
  [DllImport("kernel32")] static extern bool GetConsoleMode(IntPtr h,out uint mode);
  [DllImport("kernel32")] static extern bool SetConsoleMode(IntPtr h,uint mode);
  [DllImport("kernel32")] static extern bool GetNumberOfConsoleInputEvents(IntPtr h,out uint count);
  [DllImport("kernel32")] static extern bool ReadConsoleInputW(IntPtr h,[Out] byte[] buf,uint len,out uint n);
  static void Receive(string id){
    string log=Path.Combine(root,"receiver");
    Require(Regex.IsMatch(id,@"^terminal-\d+-\d+$") &&
      Environment.GetEnvironmentVariable("TERM_PROGRAM")=="OMP Desktop" &&
       Directory.Exists(log) && (new DirectoryInfo(log).Attributes & FileAttributes.ReparsePoint)==0,
      "not the exact synthetic B/Twin terminal");
    var stdin=GetStdHandle(-10); var stdout=GetStdHandle(-11);
    uint mode;
    Require(GetConsoleMode(stdin,out mode)&&SetConsoleMode(stdin,mode&~7u),"ConPTY input mode");
    Require(GetConsoleMode(stdout,out mode)&&SetConsoleMode(stdout,mode|7u),"ConPTY output mode");
    Require(GetConsoleMode(GetStdHandle(-12),out mode),"ConPTY stderr mode");
    int pid=Process.GetCurrentProcess().Id;
    bool target=String.Equals(Directory.GetCurrentDirectory(),Path.Combine(root,@"B\Twin"),StringComparison.Ordinal);
    using(var attempt=new StreamWriter(new FileStream(Path.Combine(log,"attempt-"+pid),FileMode.CreateNew,FileAccess.Write,FileShare.Read),Utf8))
      attempt.Write(target?"B":"not-B");
    Require(target,"wrong project launch attempt");
    string p=Path.Combine(log,pid.ToString());
    using(var file=new FileStream(p+".bin",FileMode.CreateNew,FileAccess.Write,FileShare.Read))
    using(var size=new StreamWriter(new FileStream(p+".sizes",FileMode.CreateNew,FileAccess.Write,FileShare.Read),Utf8)){
      size.AutoFlush=true;
      using(var ident=new StreamWriter(new FileStream(p+".json",FileMode.CreateNew,FileAccess.Write,FileShare.Read),Utf8))
        ident.Write("{\"pid\":"+Process.GetCurrentProcess().Id+",\"terminalId\":\""+id+"\",\"project\":\"B\"}");
      for(int n=1;n<=410;n++) Console.Write("R"+n.ToString("D6")+". anchor\r\n");
      Console.Write("DRAFT> ");Console.Out.Flush();
      int cols=0,rows=0;
      var timer=Stopwatch.StartNew();
      byte[] record=new byte[20];
      while(timer.ElapsedMilliseconds<180000 && !File.Exists(Path.Combine(log,"stop"))){
        uint waiting;
        Require(GetNumberOfConsoleInputEvents(stdin,out waiting),"ConPTY input queue");
        while(waiting-->0) {
          uint n; Require(ReadConsoleInputW(stdin,record,1,out n)&&n==1,"ConPTY input event");
          if(record[0]!=1) continue;
          bool down=BitConverter.ToInt32(record,4)!=0;
          bool altCompletion=!down && BitConverter.ToUInt16(record,10)==0x12;
          char ch=(char)BitConverter.ToUInt16(record,14);
          if(ch=='\0' || (!down && !altCompletion)) continue;
          string chars=new String(ch,Math.Max(1,(int)BitConverter.ToUInt16(record,8)));
          var data=Utf8.GetBytes(chars);
          file.Write(data,0,data.Length);file.Flush();
          if(ch>=32&&ch<=126) {Console.Write(chars);Console.Out.Flush();}
        }
        int nextCols=Console.WindowWidth, nextRows=Console.WindowHeight;
        if(nextCols!=cols||nextRows!=rows){
          cols=nextCols;rows=nextRows;size.WriteLine(cols+" "+rows);
        }
        Thread.Sleep(12);
      }
    }
  }

  [DllImport("user32")] static extern bool SetProcessDPIAware();
  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32")] static extern bool SetWindowPos(IntPtr hwnd,IntPtr order,int x,int y,int w,int h,uint flags);
  [DllImport("user32")] static extern bool ClientToScreen(IntPtr hwnd,ref Point point);
  [DllImport("user32")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr h,uint kind);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
  [DllImport("user32")] static extern bool SetCursorPos(int x,int y);
  [DllImport("user32")] static extern void mouse_event(uint flags,uint x,uint y,int wheel,UIntPtr info);
  [DllImport("user32",SetLastError=true)] static extern uint SendInput(uint count,ref Input input,int size);
  [DllImport("user32")] static extern bool GetClientRect(IntPtr hwnd,out Rect rect);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr hwnd,out Rect rect);
  [StructLayout(LayoutKind.Sequential)] struct Rect {public int Left,Top,Right,Bottom;}
  [StructLayout(LayoutKind.Sequential)] struct Input {public uint Type;public InputData Data;}
  [StructLayout(LayoutKind.Explicit)] struct InputData {
    [FieldOffset(0)]public MouseInput Mouse;
    [FieldOffset(0)]public KeyboardInput Key;
  }
  [StructLayout(LayoutKind.Sequential)] struct MouseInput {
    public int X,Y;public uint Data,Flags,Time; public UIntPtr Extra;
  }
  [StructLayout(LayoutKind.Sequential)] struct KeyboardInput {
    public ushort VirtualKey,Scan;public uint Flags,Time;public UIntPtr Extra;
  }

  [DllImport("user32")] static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32")] static extern short GetAsyncKeyState(int key);
  static bool ReturnDown(){return (GetAsyncKeyState(0x0d)&0x8000)!=0;}
  static void AwaitReturn(IntPtr hwnd,bool down){
    Require(SpinWait.SpinUntil(delegate {return GetForegroundWindow()==hwnd&&ReturnDown()==down;},600),
      "wrong owned Return state");
  }
  static string Receipt(IntPtr hwnd){return Process.GetCurrentProcess().Id+":"+hwnd.ToInt64();}
  static void Mark(string name,IntPtr hwnd){
    using(var file=new StreamWriter(new FileStream(Path.Combine(root,name),FileMode.CreateNew,
      FileAccess.Write,FileShare.Read),Utf8)) file.Write(Receipt(hwnd));
  }
  sealed class Sink : Form {
    protected override void WndProc(ref Message m){
      // Require actual delivery of the non-extended main Return release.
      if(m.Msg==0x101 && m.WParam.ToInt64()==0x0d &&
         ((m.LParam.ToInt64()>>16)&0x1ff)==0x1c && GetForegroundWindow()==Handle)
        Mark("inert-release",Handle);
      base.WndProc(ref m);
    }
  }
  static void Inert(){
    SetProcessDPIAware();
    var form=new Sink{Text="Owned OMP proof focus sink",Width=160,Height=60,TopMost=true,
      StartPosition=FormStartPosition.Manual,Location=new Point(8,8),ShowInTaskbar=false,
      FormBorderStyle=FormBorderStyle.FixedToolWindow,KeyPreview=true};
    form.KeyDown+=delegate(object _sender,KeyEventArgs e){e.SuppressKeyPress=true;};
    form.Shown+=delegate {
      Mark("inert-ready",form.Handle);
    };
    Application.Run(form);
  }
  static IntPtr Owned(int pid,bool inert,string handle){
    using(var process=Process.GetProcessById(pid)){
      Require(process.SessionId==Process.GetCurrentProcess().SessionId,"different desktop session");
      string expected=inert?Path.Combine(root,"omp-receiver.exe"):Path.Combine(root,@"app\omp-desktop.exe");
      Require(String.Equals(process.MainModule.FileName,expected,StringComparison.OrdinalIgnoreCase),
        "native process owner mismatch");
      // ShowInTaskbar=false can give the sink a hidden taskbar owner.
      // Only its Shown receipt is authoritative; never enumerate other windows.
      IntPtr h;
      if(inert){
        long exact;
        Require(Int64.TryParse(handle,out exact)&&exact>0&&
          File.ReadAllText(Path.Combine(root,"inert-ready"))==pid+":"+exact,"invalid sink receipt");
        h=new IntPtr(exact);
      }else h=process.MainWindowHandle;
      Require(h!=IntPtr.Zero&&IsWindow(h)&&GetAncestor(h,2)==h,"missing owned top-level HWND");
      Require(IsWindowVisible(h)&&!IsIconic(h),"no visible owned window");
      uint actual;
      Require(GetWindowThreadProcessId(h,out actual)!=0&&actual==pid,"wrong HWND owner");
      return h;
    }
  }
  static void SendScan(ushort scan,bool up,bool extended=false){
    var input=new Input{Type=1,Data=new InputData{Key=new KeyboardInput{
      Scan=scan,Flags=8u|(up?2u:0u)|(extended?1u:0u)
    }}};
    Require(Marshal.SizeOf(typeof(Input))==40 &&
      SendInput(1,ref input,Marshal.SizeOf(typeof(Input)))==1,"SendInput exact scan failed");
  }
  static void Click(Point screen,IntPtr owner){
    Require(GetAncestor(WindowFromPoint(screen),2)==owner&&SetCursorPos(screen.X,screen.Y),
      "wrong native hit window");
    mouse_event(2,0,0,0,UIntPtr.Zero);mouse_event(4,0,0,0,UIntPtr.Zero);
  }
  static Point ToScreen(IntPtr h,int x,int y){
    Rect b;
    Require(GetClientRect(h,out b)&&x>=0&&y>=0&&x<b.Right&&y<b.Bottom,"outside native client");
    var point=new Point(x,y);Require(ClientToScreen(h,ref point),"native coordinate conversion");
    return point;
  }
  static void Control(string[] args){
    SetProcessDPIAware();
    var action=args[2];
    bool inert=action=="activate-inert" || action=="release-inert" || action=="test-inert";
    Require(!inert || args.Length==4,"missing sink handle");
    var hwnd=Owned(Int32.Parse(args[1]),inert,inert?args[3]:null);
    if(action=="activate-app" || action=="activate-modal" || action=="activate-inert"){
      SetForegroundWindow(hwnd);Thread.Sleep(60);
      if(GetForegroundWindow()!=hwnd) {
        // An edge click would itself dismiss the open modal and invalidate this route.
        Require(action!="activate-modal","owned modal foreground unavailable");
        Rect b;Require(GetClientRect(hwnd,out b)&&b.Bottom>=10,"foreground click bound");
        // On the app this is a bare left edge, far from the project chooser/input.
        Click(ToScreen(hwnd,5,Math.Min(12,b.Bottom-1)),hwnd);
      }
      Require(GetForegroundWindow()==hwnd,"foreground not established");return;
    }
    if(action=="size"){
      int w=Int32.Parse(args[3]),h=Int32.Parse(args[4]);
      Require(w>=1000&&w<=1100&&h>=650&&h<=750,"outside bounded client size");
      Rect window,client;
      Require(GetWindowRect(hwnd,out window),"native outer bounds");
      Require(GetClientRect(hwnd,out client),"native current client bounds");
      Require(SetWindowPos(hwnd,IntPtr.Zero,8,66,w+window.Right-window.Left-client.Right,
        h+window.Bottom-window.Top-client.Bottom,0x14),"owned resize failed");
      Require(GetClientRect(hwnd,out client),"native changed client");
      Console.WriteLine(client.Right+" "+client.Bottom);return;
    }
    Require(GetForegroundWindow()==hwnd,"only act on owned foreground");
    if(action=="return-state"){Console.WriteLine(ReturnDown()?"down":"up");return;}
    if(action=="release-inert"||action=="test-inert"){
      if(action=="test-inert"){
        Require(!ReturnDown(),"unexpected preflight hold");
        SendScan(0x001c,false);
        AwaitReturn(hwnd,true);
      }
      Require(GetForegroundWindow()==hwnd&&ReturnDown(),"missing owned sink hold");
      SendScan(0x001c,true);
      AwaitReturn(hwnd,false);
      return;
    }
    if(action=="click"||action=="wheel"){
      var p=ToScreen(hwnd,Int32.Parse(args[3]),Int32.Parse(args[4]));
      if(action=="click"){Click(p,hwnd);return;}
      Require(GetAncestor(WindowFromPoint(p),2)==hwnd&&SetCursorPos(p.X,p.Y),"wrong wheel owner");
      for(int i=0;i<10;i++){mouse_event(0x800,0,0,120,UIntPtr.Zero);Thread.Sleep(21);}
      return;
    }
    if(action=="draft"){
      foreach(ushort s in new ushort[]{0x2f,0x04,0x0c,0x20,0x13,0x1e,0x21,0x14}){
        SendScan(s,false);SendScan(s,true);
      }
      return;
    }
    if(action=="shift-tab"||action=="ctrl-n"){
      ushort mod=action=="shift-tab"?(ushort)0x2a:(ushort)0x1d;
      ushort key=action=="shift-tab"?(ushort)0x0f:(ushort)0x31;
      SendScan(mod,false);
      try {SendScan(key,false);SendScan(key,true);} finally {SendScan(mod,true);}
      return;
    }
    if(action=="down" || action=="up" || action=="press"){
      ushort scan=args[3]=="enter"?(ushort)0x1c:args[3]=="tab"?(ushort)0x0f:args[3]=="space"?(ushort)0x39:args[3]=="end"?(ushort)0x4f:(ushort)0;
      Require(scan!=0,"unsupported native key");
      if(action!="up")SendScan(scan,false,args[3]=="end");
      if(action!="down")SendScan(scan,true,args[3]=="end");
      return;
    }
    throw new Exception("unknown owned-control request");
  }
}
