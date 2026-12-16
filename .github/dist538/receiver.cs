// Synthetic ConPTY receiver. --window only resizes the same owned top-level window.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

class Receiver {
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32")] static extern bool GetConsoleMode(IntPtr h,out uint mode);
  [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32")] static extern bool SetWindowPos(IntPtr h,IntPtr order,int x,int y,int w,int height,uint flags);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  static string Env(string key){return Environment.GetEnvironmentVariable(key);}
  static int Main(string[] args){
    try {
      var me=Process.GetCurrentProcess();
      var root=Path.GetDirectoryName(me.MainModule.FileName);
      if(Env("GITHUB_ACTIONS")!="true" || Env("RUNNER_ENVIRONMENT")!="github-hosted" ||
         Env("SMOKE538_MODE")!="hosted" || !Environment.UserInteractive || me.SessionId<=0 ||
         !root.StartsWith(Path.GetFullPath(Env("RUNNER_TEMP")).TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))
        return 31;
      if(args.Length==4 && args[0]=="--window"){
        var owner=Process.GetProcessById(int.Parse(args[1]));
        var h=owner.MainWindowHandle;
        uint actual;
        if(h==IntPtr.Zero || owner.SessionId!=me.SessionId ||
           !string.Equals(owner.MainModule.FileName,Path.Combine(root,@"app\omp-desktop.exe"),StringComparison.OrdinalIgnoreCase) ||
           GetWindowThreadProcessId(h,out actual)==0 || actual!=owner.Id)return 32;
        int w=int.Parse(args[2]), height=int.Parse(args[3]);
        if(w==0 && height==0){SetForegroundWindow(h);return 0;}
        if(w<1000 || w>1500 || height<650 || height>920)return 33;
        return SetWindowPos(h,IntPtr.Zero,10,20,w,height,4u)?0:34;
      }
      if(args.Length==1 && (args[0]=="--version" || args[0]=="-v")){Console.WriteLine("19.7.0-fixture");return 0;}
      string id=Env("TERM_SESSION_ID");
      if(string.IsNullOrEmpty(id)){Console.WriteLine("[]");return 0;}
      var log=Path.Combine(root,"log");
      if((File.GetAttributes(log)&FileAttributes.ReparsePoint)!=0)return 35;
      using(var journal=new StreamWriter(new FileStream(Path.Combine(log,me.Id.ToString()),FileMode.CreateNew,FileAccess.Write,FileShare.Read),new UTF8Encoding(false))){
        if(!Regex.IsMatch(id,@"\Aterminal-\d+-\d+\z") || Env("TERM_PROGRAM")!="OMP Desktop" ||
           !string.Equals(Directory.GetCurrentDirectory(),Path.Combine(root,"project"),StringComparison.OrdinalIgnoreCase))return 36;
        uint mode;
        for(int fd=-10;fd>=-12;fd--)if(!GetConsoleMode(GetStdHandle(fd),out mode))return 37;
        Console.OutputEncoding=new UTF8Encoding(false);
        journal.AutoFlush=true;
        var clock=Stopwatch.StartNew();
        int cols=0,rows=0;
        while(clock.ElapsedMilliseconds<120000){
          if(File.Exists(Path.Combine(root,"end")))return 0;
          int x=Console.WindowWidth,y=Console.WindowHeight;
          if((x!=cols||y!=rows)&&x>0&&y>0){
            cols=x;rows=y;
            Console.WriteLine("\u041f\u0440\u0438\u0432\u0435\u0442, \u0401\u0436 "+me.Id+" "+x+"x"+y);
            Console.Out.Flush();
            journal.WriteLine(id+" "+x+" "+y);
          }
          Thread.Sleep(25);
        }
      }
      return 38;
    } catch {return 39;}
  }
}
