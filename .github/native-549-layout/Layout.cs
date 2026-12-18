using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Globalization;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;

class Geometry : Form {
  const int HeightPx=650;
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window,out NativeRect rect);
  [StructLayout(LayoutKind.Sequential)] struct NativeRect {
    public int Left,Top,Right,Bottom;
    public Size Size { get {return new Size(Right-Left,Bottom-Top);} }
  }
  static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
  const string Metrics="(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,visualWidth:visualViewport?.width??null,visualHeight:visualViewport?.height??null,visualScale:visualViewport?.scale??null,outerWidth,outerHeight,rootWidth:document.documentElement.clientWidth,rootHeight:document.documentElement.clientHeight,screenWidth:screen.width,screenHeight:screen.height}))()";
  protected override bool ShowWithoutActivation {get{return true;}}
  protected override CreateParams CreateParams {
    get {var p=base.CreateParams;p.ExStyle|=0x08000000;return p;}
  }
  static Size NativeClient(IntPtr window) {
    NativeRect r;
    if(!GetClientRect(window,out r))throw new InvalidOperationException("GetClientRect failed");
    return r.Size;
  }
  static string F(double value){return value.ToString("R",CultureInfo.InvariantCulture);}
  static string Dims(Size value){return value.Width+"x"+value.Height;}
  static bool One(double value){return Math.Abs(value-1)<0.001;}
  static void Host(string phase,Geometry form,Panel panel,CoreWebView2Controller ctrl,Size want) {
    var fw=NativeClient(form.Handle);
    var pw=NativeClient(panel.Handle);
    var b=ctrl==null?Rectangle.Empty:ctrl.Bounds;
    Console.WriteLine("HOST {0} target={1} winForms={2}/{3} hwnd={4}/{5} dpi={6}/{7} at={8},{9} ctrl={10},{11},{12} zoom={13} raster={14} boundsMode={15}",
      phase,Dims(want),Dims(form.ClientSize),Dims(panel.ClientSize),Dims(fw),Dims(pw),GetDpiForWindow(form.Handle),GetDpiForWindow(panel.Handle),
      form.Left,form.Top,b.X,b.Y,Dims(b.Size),ctrl==null?"-":F(ctrl.ZoomFactor),ctrl==null?"-":F(ctrl.RasterizationScale),ctrl==null?"-":ctrl.BoundsMode.ToString());
    if(fw!=want||pw!=want||form.ClientSize!=want||panel.ClientSize!=want||
      (ctrl!=null&&(b!=new Rectangle(Point.Empty,want)||!One(ctrl.ZoomFactor)||!One(ctrl.RasterizationScale)||
       ctrl.BoundsMode!=CoreWebView2BoundsMode.UseRawPixels||!ctrl.IsVisible)))
      throw new InvalidOperationException("Native client/controller did not match requested dimensions at "+phase);
  }
  static async Task<string> Browser(string phase,CoreWebView2 web,Size want) {
    string raw=await web.ExecuteScriptAsync(Metrics);
    Console.WriteLine("BROWSER "+phase+" "+raw);
    var sizes=Json.Deserialize<Dictionary<string,object>>(raw);
    if(sizes==null||Convert.ToInt32(sizes["width"])!=want.Width||Convert.ToInt32(sizes["height"])!=want.Height||
      !One(Convert.ToDouble(sizes["dpr"],CultureInfo.InvariantCulture)))
      throw new InvalidOperationException("Unexpected CSS viewport or DPR at "+phase);
    return raw;
  }
  [STAThread] static int Main() {
    if(!Environment.UserInteractive||Process.GetCurrentProcess().SessionId<=0) return 20;
    Console.WriteLine("PROCESS PMv2 requested="+SetProcessDpiAwarenessContext(new IntPtr(-4)));
    int width;
    if(!int.TryParse(Environment.GetEnvironmentVariable("RATES_WIDTH"),out width)||(width!=340&&width!=780))return 23;
    var want=new Size(width,HeightPx);
    string fixture=new Uri(Path.GetFullPath("geometry.html")).AbsoluteUri;
    string controlPath=Path.GetFullPath("viewport-control.html");
    string control=new Uri(controlPath).AbsoluteUri;
    string profile=Path.GetFullPath("isolated-webview2");
    string output=Path.GetFullPath("geometry-result.json");
    string evidence=Path.GetFullPath("windows-viewport.json");
    if(File.Exists(output)||File.Exists(evidence)||File.Exists(controlPath)||Directory.Exists(profile)||!File.Exists("geometry.html"))return 21;
    File.WriteAllText(controlPath,"<!doctype html><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\"><title>Sizing only</title>",new UTF8Encoding(false));
    Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER",profile);
    Environment.SetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS","--disable-background-networking --disable-component-update");
    var work=Screen.PrimaryScreen.WorkingArea;
    Console.WriteLine("WORKAREA {0}x{1}",work.Width,work.Height);
    if(work.Width<width||work.Height<HeightPx)return 24;
    using(var form=new Geometry{StartPosition=FormStartPosition.Manual,Location=work.Location,
      ShowInTaskbar=false,FormBorderStyle=FormBorderStyle.None,AutoScaleMode=AutoScaleMode.None,WindowState=FormWindowState.Normal})
    using(var panel=new Panel{AutoSize=false,Bounds=new Rectangle(Point.Empty,want),Dock=DockStyle.None,BorderStyle=BorderStyle.None})
    using(var timer=new Timer{Interval=45000}) {
      form.ClientSize=want;
      form.Controls.Add(panel);
      CoreWebView2Controller ctrl=null;
      bool received=false;
      Action<Exception> fail=e=>{
        Console.WriteLine("HOST_FAILURE "+e.GetType().Name+" "+e.Message);
        if(!form.IsDisposed) form.Close();
      };
      timer.Tick+=delegate{fail(new TimeoutException("no viewport/probe receipt before deadline"));};
      form.FormClosing+=delegate{timer.Stop();if(ctrl!=null)ctrl.Close();};
      form.Shown+=delegate{
        // Shown can occur inside the initial Show/layout pass; apply exact bounds in the next message.
        form.BeginInvoke(new Action(async delegate{
          try {
            form.ClientSize=want;panel.Bounds=new Rectangle(Point.Empty,want);form.PerformLayout();
            Host("shown",form,panel,null,want);
            var env=await CoreWebView2Environment.CreateAsync(null,profile,null);
            ctrl=await env.CreateCoreWebView2ControllerAsync(panel.Handle);
            Console.WriteLine("WEBVIEW2 "+env.BrowserVersionString);
            ctrl.ShouldDetectMonitorScaleChanges=false;
            ctrl.BoundsMode=CoreWebView2BoundsMode.UseRawPixels;
            ctrl.RasterizationScale=1;
            ctrl.SetBoundsAndZoomFactor(new Rectangle(Point.Empty,want),1);
            ctrl.IsVisible=true;
            ctrl.NotifyParentWindowPositionChanged();
            var web=ctrl.CoreWebView2;
            web.Settings.IsZoomControlEnabled=false;
            Host("controller",form,panel,ctrl,want);
            string active=control;
            string preflight=null;
            web.NavigationStarting+=delegate(object src,CoreWebView2NavigationStartingEventArgs a){
              if(a.Uri!=active)a.Cancel=true;
            };
            web.NavigationCompleted+=async delegate(object src,CoreWebView2NavigationCompletedEventArgs a){
              try {
                if(!a.IsSuccess)throw new InvalidOperationException("Local navigation status "+a.WebErrorStatus);
                if(web.Source!=control)return;
                Host("preflight",form,panel,ctrl,want);
                preflight=await Browser("preflight",web,want);
                active=fixture;
                web.Navigate(fixture);
              }catch(Exception e){fail(e);}
            };
            web.WebMessageReceived+=async delegate(object src,CoreWebView2WebMessageReceivedEventArgs a){
              if(a.Source!=fixture||received)return;
              received=true;
              try {
                string raw=a.TryGetWebMessageAsString();
                if(raw.Length>100000||File.Exists(output)||preflight==null)
                  throw new InvalidOperationException("Invalid probe receipt");
                // Even if proof fails, get a receipt and independent actual viewport metrics.
                File.WriteAllText(output,raw,new UTF8Encoding(false));
                Host("product",form,panel,ctrl,want);
                string rendered=await Browser("product",web,want);
                File.WriteAllText(evidence,"{\"control\":"+preflight+",\"product\":"+rendered+"}",new UTF8Encoding(false));
                form.BeginInvoke(new Action(form.Close));
              }catch(Exception e){fail(e);}
            };
            web.Navigate(control);
          }catch(Exception e){fail(e);}
        }));
      };
      timer.Start();
      Application.Run(form);
    }
    return File.Exists(output)&&File.Exists(evidence)?0:22;
  }
}
