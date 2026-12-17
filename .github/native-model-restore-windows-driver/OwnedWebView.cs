using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// A no-input, synthetic-only WebView host for checking direct W3C launch before building Desktop.
internal sealed class OwnedWebView : Form
{
    private readonly WebView2 web = new WebView2();
    private const string ExpectedVersion = "131.0.2903.86";
    private const string RoamingId = "3EB685DB-65F9-4CF6-A03A-E3EF65729F3D";

    private OwnedWebView()
    {
        Text = "Synthetic WebView2 readiness";
        ClientSize = new Size(480, 300);
        web.Dock = DockStyle.Fill;
        Controls.Add(web);
        Shown += Initialize;
    }

    [DllImport("shell32.dll")]
    private static extern int SHGetKnownFolderPath(ref Guid folderId, uint flags, IntPtr token, out IntPtr path);

    private static string KnownFolder(string id, uint flags = 0)
    {
        Guid folder = new Guid(id);
        IntPtr path;
        int status = SHGetKnownFolderPath(ref folder, flags, IntPtr.Zero, out path);
        try { return status == 0 && path != IntPtr.Zero ? Marshal.PtrToStringUni(path) : null; }
        finally { if (path != IntPtr.Zero) Marshal.FreeCoTaskMem(path); }
    }

    private static string PathKey(string path)
    {
        if (String.IsNullOrEmpty(path)) return null;
        return Path.GetFullPath(path).TrimEnd('\\', '/');
    }

    private static bool SameFolder(string seen, string expected)
    {
        return !String.IsNullOrEmpty(seen) && !String.IsNullOrEmpty(expected) &&
            String.Equals(PathKey(seen), PathKey(expected), StringComparison.OrdinalIgnoreCase);
    }

    private static string Bit(bool value) { return value ? "1" : "0"; }

    private static string ProfileBits()
    {
        // This optional marker is a new synthetic sibling, never the Desktop settings directory.
        string nonce = Environment.GetEnvironmentVariable("OMP_541_PROFILE_PROBE_NONCE");
        if (String.IsNullOrEmpty(nonce)) return "";
        if (!Regex.IsMatch(nonce, "^omp541-profile-[a-z0-9_]{8,32}$")) throw new InvalidOperationException("profile-probe-nonce");
        string roaming = KnownFolder(RoamingId);
        string local = KnownFolder("F1B32785-6FBA-4FCF-9D55-7B8E7F157091");
        string profile = KnownFolder("5E6C858F-0E22-4760-9AFE-EA3317B67173");
        bool marker = false;
        if (!String.IsNullOrEmpty(roaming))
        {
            string file = Path.Combine(roaming, nonce, "settings.json");
            try
            {
                var info = new FileInfo(file);
                if (info.Exists && info.Length > 0 && info.Length <= 8192)
                {
                    using (var stream = File.OpenRead(file))
                    using (var sha = SHA256.Create())
                    {
                        var digest = BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
                        marker = digest == Environment.GetEnvironmentVariable("OMP_541_PROFILE_PROBE_SEED_SHA");
                    }
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        // Only fixed booleans cross the DOM or are sent back over WebDriver.
        return Bit(SameFolder(roaming, Environment.GetEnvironmentVariable("OMP_541_SEED_ROAMING"))) +
            Bit(SameFolder(local, Environment.GetEnvironmentVariable("OMP_541_SEED_LOCAL"))) +
            Bit(SameFolder(profile, Environment.GetEnvironmentVariable("OMP_541_SEED_TOKEN_PROFILE"))) +
            Bit(SameFolder(Environment.GetEnvironmentVariable("USERPROFILE"), Environment.GetEnvironmentVariable("OMP_541_SEED_SYNTHETIC_HOME"))) +
            Bit(String.IsNullOrEmpty(Environment.GetEnvironmentVariable("APPDATA"))) +
            Bit(String.IsNullOrEmpty(Environment.GetEnvironmentVariable("LOCALAPPDATA"))) + Bit(marker);
    }

    private static string EffectiveProfile()
    {
        string mode = Environment.GetEnvironmentVariable("OMP_541_EFFECTIVE_PROFILE_MODE");
        if (String.IsNullOrEmpty(mode)) return "";
        string root = PathKey(Environment.GetEnvironmentVariable("OMP_RESTORE_ROOT"));
        string home = PathKey(Environment.GetEnvironmentVariable("USERPROFILE"));
        if (root == null || home == null || !Regex.IsMatch(Path.GetFileName(root), "^win541-(seed|product)-[a-f0-9]{32}$") ||
            !SameFolder(home, Path.Combine(root, "home")) || !SameFolder(home, Environment.GetEnvironmentVariable("HOME")) ||
            Environment.GetEnvironmentVariable("APPDATA") != null || Environment.GetEnvironmentVariable("LOCALAPPDATA") != null ||
            !OrdinaryDirectory(root) || !OrdinaryDirectory(home))
            return "profile-isolation-mismatch";
        if (mode != "discover" && mode != "verify") return "profile-witness-mode-invalid";
        // Discover before AppData exists using KF_FLAG_DONT_VERIFY, never KF_FLAG_CREATE.
        // Confirm later using the ordinary existence-verifying call. No path is sent to WebDriver.
        string roaming = KnownFolder(RoamingId, mode == "discover" ? 0x4000u : 0u);
        if (String.IsNullOrEmpty(roaming)) return "roaming-unavailable";
        string expected = Path.Combine(home, "AppData", "Roaming");
        if (!SameFolder(roaming, expected))
            return PathKey(roaming).StartsWith(home + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ?
                "roaming-nonstandard-owned" : "roaming-outside-owned-home";
        if (mode == "discover") return "roaming-owned-default";
        string appData = Path.GetDirectoryName(expected);
        string ns = Path.Combine(expected, "com.ompdesk.desktop");
        try
        {
            if (!OrdinaryDirectory(appData) || !OrdinaryDirectory(expected) || !OrdinaryDirectory(ns))
                return "verified-roaming-reparse-or-missing";
            string settings = Path.Combine(ns, "settings.json");
            if ((File.GetAttributes(settings) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                return "settings-missing-or-reparse";
            var info = new FileInfo(settings);
            if (info.Length < 1 || info.Length > 8192) return "seed-size-invalid";
            using (var file = File.OpenRead(settings))
            using (var sha = SHA256.Create())
            {
                string digest = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
                return digest == Environment.GetEnvironmentVariable("OMP_541_EFFECTIVE_SEED_SHA") ? "seed-readable" : "seed-digest-mismatch";
            }
        }
        catch (IOException) { return "seed-read-io"; }
        catch (UnauthorizedAccessException) { return "seed-read-permission"; }
    }

    private static bool OrdinaryDirectory(string path)
    {
        try
        {
            return (File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == FileAttributes.Directory;
        }
        catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    private static bool IsWorkspaceFlag(string flag)
    {
        return flag == "--project" || flag == "-p" || flag == "--workspace" || flag == "-w";
    }

    private static string PositionalKind(string value)
    {
        if (value.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) return "data-url";
        if (value.StartsWith("about:", StringComparison.OrdinalIgnoreCase)) return "about-url";
        return "other-positional";
    }

    // Mirror only startup_workspace's argument classification, not the value.
    private static string RouteShape()
    {
        string[] argv = Environment.GetCommandLineArgs();
        for (int i = 1; i < argv.Length; i++)
        {
            string item = argv[i];
            if (item == "--") break;
            if (IsWorkspaceFlag(item) && i + 1 < argv.Length && !String.IsNullOrWhiteSpace(argv[i + 1]) &&
                !argv[i + 1].StartsWith("-", StringComparison.Ordinal)) return "explicit-workspace";
            int eq = item.IndexOf('=');
            if (eq > 0 && IsWorkspaceFlag(item.Substring(0, eq)) && !String.IsNullOrWhiteSpace(item.Substring(eq + 1)))
                return "explicit-workspace";
        }
        for (int i = 1; i < argv.Length; i++)
        {
            string item = argv[i];
            if (item == "--")
                return i + 1 < argv.Length && !String.IsNullOrWhiteSpace(argv[i + 1]) ? PositionalKind(argv[i + 1]) : "none";
            string lower = item.ToLowerInvariant();
            if (String.IsNullOrWhiteSpace(item) || item.StartsWith("-", StringComparison.Ordinal) ||
                lower == "run" || lower == "dev" || lower == "open") continue;
            return PositionalKind(item);
        }
        return "none";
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
                ExpectedVersion + "' data-browser-pid='" + view.BrowserProcessId + "' data-profile-bits='" +
                ProfileBits() + "' data-route-shape='" + RouteShape() + "' data-effective-profile='" +
                EffectiveProfile() + "'>owned-webview-sentinel</p>");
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
