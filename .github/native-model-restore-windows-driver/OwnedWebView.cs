using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// A no-input, synthetic-only WebView host for checking direct W3C launch before building Desktop.
internal sealed class OwnedWebView : Form
{
    private readonly WebView2 web = new WebView2();
    private const string ExpectedVersion = "131.0.2903.86";

    private OwnedWebView()
    {
        Text = "Synthetic WebView2 readiness";
        ClientSize = new Size(480, 300);
        web.Dock = DockStyle.Fill;
        Controls.Add(web);
        Shown += Initialize;
    }

    private async void Initialize(object sender, EventArgs args)
    {
        try
        {
            string profile = Environment.GetEnvironmentVariable("OMP_541_OWNED_WEBVIEW");
            string driverProfile = Environment.GetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER");
            if (String.IsNullOrEmpty(profile) || String.IsNullOrEmpty(driverProfile) ||
                !String.Equals(Path.GetFullPath(profile), Path.GetFullPath(driverProfile), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("profile");
            var env = await CoreWebView2Environment.CreateAsync(null, profile, null);
            if (!String.Equals(env.BrowserVersionString, ExpectedVersion, StringComparison.Ordinal) ||
                !String.Equals(Path.GetFullPath(env.UserDataFolder), Path.GetFullPath(profile), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("runtime");
            await web.EnsureCoreWebView2Async(env);
            var view = web.CoreWebView2;
            view.NavigationStarting += delegate(object _, CoreWebView2NavigationStartingEventArgs e) {
                if (e.Uri != "about:blank" && !e.Uri.StartsWith("data:text/html", StringComparison.Ordinal)) e.Cancel = true;
            };
            view.AddWebResourceRequestedFilter("http://*", CoreWebView2WebResourceContext.All);
            view.AddWebResourceRequestedFilter("https://*", CoreWebView2WebResourceContext.All);
            view.WebResourceRequested += delegate(object _, CoreWebView2WebResourceRequestedEventArgs e) {
                e.Response = env.CreateWebResourceResponse(new MemoryStream(), 403, "Blocked", "");
            };
            view.NavigateToString("<!doctype html><meta charset=utf-8><title>Owned WebView2</title><p id=dot-proof data-engine='" +
                ExpectedVersion + "' data-browser-pid='" + view.BrowserProcessId + "'>owned-webview-sentinel</p>");
        }
        catch (Exception ex) { Console.Error.WriteLine("OWNED_HOST_" + ex.GetType().Name); Close(); }
    }

    [STAThread]
    private static int Main()
    {
        if (Environment.GetEnvironmentVariable("OMP_541_DRIVER_SMOKE") != "1") return 24;
        Application.EnableVisualStyles();
        using (var form = new OwnedWebView())
        using (var timeout = new Timer())
        {
            timeout.Interval = 45000;
            timeout.Tick += delegate { form.Close(); };
            timeout.Start();
            Application.Run(form);
        }
        return 0;
    }
}
