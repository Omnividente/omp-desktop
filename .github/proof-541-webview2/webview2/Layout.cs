using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class SidebarFixture : Form {
    const string Origin = "https://rail-fixture.invalid/";
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly string[] Names = { "base", "candidate" };
    static readonly string[] Hashes = {
        "dd2b70ee4e57027378df9533955c707ce7db6a17db58ccb13fd38f3cf2f5c6d2",
        "3ea335f977099b8a7d0a151f04d9df6783f692f1937904c50610b5992dd62a66"
    };

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get { var p = base.CreateParams; p.ExStyle |= 0x08000080; return p; } // NOACTIVATE | TOOLWINDOW
    }

    static void Check(bool ok, string error) { if (!ok) throw new InvalidOperationException(error); }
    static string Hash(byte[] bytes) {
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }

    static void RefuseOverrides() {
        foreach (DictionaryEntry pair in Environment.GetEnvironmentVariables()) {
            var key = (string)pair.Key;
            Check(!key.StartsWith("WEBVIEW2_", StringComparison.OrdinalIgnoreCase),
                "Inherited WebView2 override; use a clean runner");
        }
        foreach (var hive in new[]{RegistryHive.LocalMachine, RegistryHive.CurrentUser})
            foreach (var view in new[]{RegistryView.Registry64, RegistryView.Registry32})
                using (var root = RegistryKey.OpenBaseKey(hive, view))
                using (var key = root.OpenSubKey(@"Software\Policies\Microsoft\Edge\WebView2", false))
                    Check(key == null, "WebView2 policy present; use a clean runner");
    }

    static async Task Navigate(CoreWebView2 core, string url) {
        var complete = new TaskCompletionSource<bool>();
        EventHandler<CoreWebView2NavigationCompletedEventArgs> handler = (s,a) =>
            complete.TrySetResult(a.IsSuccess && String.Equals(core.Source,url,StringComparison.Ordinal));
        core.NavigationCompleted += handler;
        try {
            core.Navigate(url);
            Check(await complete.Task, "Synthetic navigation did not complete");
        } finally { core.NavigationCompleted -= handler; }
    }

    [STAThread] static int Main(string[] args) {
        try {
            Check(args.Length == 1, "Provide one read-only fixture folder");
            string fixture = Path.GetFullPath(args[0]);
            var pages = new Dictionary<string,byte[]>(StringComparer.Ordinal);
            for (int i=0; i<Names.Length; ++i) {
                var bytes = File.ReadAllBytes(Path.Combine(fixture,Names[i]+".html"));
                Check(Hash(bytes)==Hashes[i],"Unexpected "+Names[i]+" fixture digest");
                pages.Add(Origin+Names[i]+".html",bytes);
            }
            RefuseOverrides();
            Check(Environment.UserInteractive && Process.GetCurrentProcess().SessionId>0,
                "This proof needs an isolated interactive Windows desktop session");
            string profile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"webview-profile");
            Check(!Directory.Exists(profile) && !File.Exists(profile),"Profile is not fresh");
            string script;
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Probe.js"))
            using (var reader = new StreamReader(stream, Utf8)) script = reader.ReadToEnd();

            SetProcessDPIAware();
            int exit = 24;
            using (var form = new SidebarFixture {
                StartPosition=FormStartPosition.Manual, Location=new Point(-16000,-16000),
                ShowInTaskbar=false, FormBorderStyle=FormBorderStyle.None,
                AutoScaleMode=AutoScaleMode.None, ClientSize=new Size(1100,740)
            })
            using (var timer = new Timer { Interval=35000 }) {
                var web = new WebView2 { Dock=DockStyle.Fill, TabStop=false, AllowExternalDrop=false };
                form.Controls.Add(web);
                string stage = "environment";
                timer.Tick += delegate { Console.Error.WriteLine("TIMEOUT " + stage); form.Close(); };
                form.Shown += async delegate {
                    try {
                        var options = new CoreWebView2EnvironmentOptions {
                            ExclusiveUserDataFolderAccess=true,
                            AdditionalBrowserArguments="--disable-background-networking --disable-component-update"
                        };
                        var env = await CoreWebView2Environment.CreateAsync(null,profile,options);
                        Check(String.Equals(Path.GetFullPath(env.UserDataFolder),profile,StringComparison.OrdinalIgnoreCase),
                            "Effective WebView2 profile does not match owned directory");
                        stage = "controller";
                        await web.EnsureCoreWebView2Async(env);
                        var core = web.CoreWebView2;
                        using (var p = Process.GetProcessById((int)core.BrowserProcessId))
                            Check(String.Equals(Path.GetFileName(p.MainModule.FileName),"msedgewebview2.exe",
                                StringComparison.OrdinalIgnoreCase),"Not the installed WebView2 Runtime");
                        Console.WriteLine(Json.Serialize(new { runtime=env.BrowserVersionString, mode="synthetic-windows-geometry" }));
                        core.Settings.AreDevToolsEnabled=false;
                        core.Settings.AreHostObjectsAllowed=false;
                        core.Settings.IsWebMessageEnabled=false;
                        core.Settings.AreDefaultContextMenusEnabled=false;
                        core.Settings.IsGeneralAutofillEnabled=false;
                        core.Settings.IsPasswordAutosaveEnabled=false;
                        core.NewWindowRequested += (s,a) => a.Handled=true;
                        core.DownloadStarting += (s,a) => { a.Cancel=true; a.Handled=true; };
                        core.PermissionRequested += (s,a) => a.State=CoreWebView2PermissionState.Deny;
                        core.FrameNavigationStarting += (s,a) => a.Cancel=true;

                        string allowed = null;
                        core.NavigationStarting += (s,a) => {
                            if (!String.Equals(a.Uri,allowed,StringComparison.Ordinal) || a.IsRedirected) a.Cancel=true;
                        };
                        core.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All,
                            CoreWebView2WebResourceRequestSourceKinds.All);
                        core.WebResourceRequested += (s,a) => {
                            byte[] bytes;
                            a.Response = a.Request.Uri==allowed && a.Request.Method=="GET" &&
                                pages.TryGetValue(a.Request.Uri,out bytes)
                                ? env.CreateWebResourceResponse(new MemoryStream(bytes,false),200,"OK",
                                    "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store")
                                : env.CreateWebResourceResponse(new MemoryStream(),403,"Blocked","Cache-Control: no-store");
                        };
                        bool passed = true;
                        foreach (var name in Names) {
                            stage = "load-" + name;
                            allowed = Origin+name+".html";
                            await Navigate(core,allowed);
                            stage = "probe-" + name;
                            string raw = await core.ExecuteScriptAsync("("+script+")("+Json.Serialize(name)+")");
                            Check(raw!=null && raw.Length<12000,"Missing or oversized geometry");
                            var result = Json.DeserializeObject(raw) as Dictionary<string,object>;
                            Check(result!=null && result.ContainsKey("pass") && result.ContainsKey("side") &&
                                name.Equals(result["side"]),"Invalid geometry envelope");
                            Console.WriteLine(raw);
                            passed &= result["pass"] is bool && (bool)result["pass"];
                        }
                        exit = passed ? 0 : 25;
                    } catch (Exception e) {
                        Console.Error.WriteLine("ERROR " + stage + " " + e.GetType().Name + " " +
                            (e is InvalidOperationException ? e.Message : "HRESULT 0x"+e.HResult.ToString("x8")));
                    } finally { form.Close(); }
                };
                timer.Start();
                Application.Run(form);
                timer.Stop();
            }
            return exit;
        } catch (Exception e) {
            Console.Error.WriteLine("PRECHECK " + e.GetType().Name + " " +
                (e is InvalidOperationException ? e.Message : "HRESULT 0x"+e.HResult.ToString("x8")));
            return 23;
        }
    }
}
