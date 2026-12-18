using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;
class Geometry : Form {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  protected override bool ShowWithoutActivation {get{return true;}}
  protected override CreateParams CreateParams {
    get {var p=base.CreateParams;p.ExStyle|=0x08000000;return p;}
  }
  [STAThread] static int Main() {
    if(!Environment.UserInteractive || Process.GetCurrentProcess().SessionId<=0) return 20;
    SetProcessDPIAware();
    int width=int.Parse(Environment.GetEnvironmentVariable("RATES_WIDTH"));
    if(width!=340 && width!=780)return 23;
    string url=new Uri(Path.GetFullPath("geometry.html")).AbsoluteUri;
    string profile=Path.GetFullPath("isolated-webview2");
    string output=Path.GetFullPath("geometry-result.json");
    if(File.Exists(output)||Directory.Exists(profile))return 21;
    Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER",profile);
    Environment.SetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS","--disable-background-networking --disable-component-update --force-device-scale-factor=1");
    var form=new Geometry{StartPosition=FormStartPosition.Manual, Location=new Point(-1300,-1000),
      ShowInTaskbar=false, FormBorderStyle=FormBorderStyle.None, AutoScaleMode=AutoScaleMode.None, ClientSize=new Size(width,650)};
    var view=new WebView2{Dock=DockStyle.Fill};
    form.Controls.Add(view);
    var timer=new Timer{Interval=45000};
    timer.Tick+=delegate{form.Close();};
    timer.Start();
    form.Shown+=async delegate{
      try {
        var env=await CoreWebView2Environment.CreateAsync(null,profile,null);
        await view.EnsureCoreWebView2Async(env);
        Console.WriteLine("WEBVIEW2 "+env.BrowserVersionString);
        var web=view.CoreWebView2;
        web.NavigationStarting+=delegate(object src,CoreWebView2NavigationStartingEventArgs a){
          if(!new Uri(a.Uri).Equals(new Uri(url)))a.Cancel=true;
        };
        web.WebMessageReceived+=delegate(object src,CoreWebView2WebMessageReceivedEventArgs a){
          if(!new Uri(a.Source).Equals(new Uri(url)))return;
          string raw=a.TryGetWebMessageAsString();
          if(raw.Length>100000 || File.Exists(output))return;
          File.WriteAllText(output,raw,new UTF8Encoding(false));
          form.BeginInvoke(new Action(form.Close));
        };
        web.Navigate(url);
      } catch(Exception e) {Console.WriteLine("Host unavailable: "+e.GetType().Name);form.Close();}
    };
    Application.Run(form);
    return File.Exists(output)?0:22;
  }
}
