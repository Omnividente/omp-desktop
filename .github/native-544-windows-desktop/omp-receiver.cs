// Network-free synthetic fixture, not Oh My Pi. Console checks/ledger from #540.
using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text.RegularExpressions;

internal static class Synthetic544 {
    static readonly Encoding Utf8 = new UTF8Encoding(false);
    sealed class Guard : Exception { public Guard(string tag) : base(tag) {} }
    static void Check(bool ok, string tag) { if (!ok) throw new Guard(tag); }
    static string Env(string key) { return Environment.GetEnvironmentVariable(key); }
    static bool Ordinary(string path, bool directory) {
        FileAttributes want = directory ? FileAttributes.Directory : 0;
        return (File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == want;
    }
    static bool Eq(string a, string b) { return String.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
    static string Admit() {
        Check(Env("GITHUB_REF") == "refs/heads/dot/proof-544-windows-desktop" &&
              Env("GITHUB_ACTIONS") == "true" && Env("RUNNER_ENVIRONMENT") == "github-hosted" &&
              Env("GITHUB_REPOSITORY") == "Omnividente/omp-desktop" && Env("GITHUB_EVENT_NAME") == "push" &&
              Env("GITHUB_RUN_ATTEMPT") == "1" && Environment.Is64BitProcess && Environment.UserInteractive &&
              Process.GetCurrentProcess().SessionId > 0, "host");
        string root = Path.GetFullPath(Env("OMP_544_ROOT"));
        Check(Eq(Path.GetDirectoryName(root), Path.GetFullPath(Env("RUNNER_TEMP"))) &&
              Regex.IsMatch(Path.GetFileName(root), @"^win541-product-[a-f0-9]{32}$") &&
              Ordinary(root, true) && Eq(Process.GetCurrentProcess().MainModule.FileName, Path.Combine(root, "omp-receiver.exe")),
              "root");
        return root;
    }
    static void NewText(string path, string value) {
        using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
        using (var writer = new StreamWriter(stream, Utf8)) writer.Write(value);
    }
    [DllImport("kernel32")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32")] static extern bool GetConsoleMode(IntPtr handle, out uint mode);
    [DllImport("kernel32")] static extern bool SetConsoleMode(IntPtr handle, uint mode);
    [DllImport("kernel32")] static extern bool GetNumberOfConsoleInputEvents(IntPtr handle, out uint count);
    [DllImport("kernel32")] static extern bool ReadConsoleInputW(IntPtr handle, [Out] byte[] records, uint len, out uint count);

    // Desktop first reads typed settings, then a human listing for enum choices.
    // Configure a distinct default to catch an old/default A painted as live on B.
    // This does not claim either model is running; no live settings or writes.
    static string ConfigReply(string[] args) {
        if ((args.Length != 2 && args.Length != 3) || args[0] != "config" || args[1] != "list") return null;
        if (args.Length == 2) return "";
        return args[2] == "--json" ?
            "{\"modelRoles\":{\"value\":{\"default\":\"fixture-a/model-a\"}},\"defaultThinkingLevel\":{\"value\":\"max\"}}" :
            null;
    }

    static int Main(string[] args) {
        try {
            string root = Admit();
            string id = Env("TERM_SESSION_ID");
            if (String.IsNullOrEmpty(id)) {
                string config = ConfigReply(args);
                if (config != null) {
                    if (config.Length > 0) Console.WriteLine(config);
                    return 0;
                }
                if (args.Length == 1 && (args[0] == "--version" || args[0] == "-v")) {
                    Console.WriteLine("omp/19.7.1"); return 0; // handshake only
                }
                if (args.Length == 2 && args[0] == "update" && args[1] == "--check") return 0;
                if (args.Length >= 2 && args.Length <= 5 && args[0] == "models" && Array.IndexOf(args, "--json") > 0) {
                    Console.WriteLine("{\"models\":[{\"provider\":\"fixture-a\",\"id\":\"model-a\",\"thinking\":[\"high\",\"max\"]}," +
                                      "{\"provider\":\"fixture-b\",\"id\":\"model-b\",\"thinking\":[\"high\",\"max\"]}]}");
                    return 0;
                }
                return 32;
            }
            Receive(root, id, args);
            return 0;
        } catch (Guard e) { Console.Error.WriteLine("SYNTHETIC_544_" + e.Message); return 31; }
          catch (Exception) { Console.Error.WriteLine("SYNTHETIC_544_NATIVE_ERROR"); return 31; }
    }

    static void Receive(string root, string id, string[] args) {
        string log = Path.Combine(root, "receiver"), work = Path.Combine(root, "Project space");
        string sessions = Path.Combine(root, "Sessions");
        string agent = Path.Combine(root, "agent"), crumbs = Path.Combine(agent, "terminal-sessions");
        Check(Regex.IsMatch(id, @"^terminal-\d+-\d+$") && Env("TERM_PROGRAM") == "OMP Desktop" &&
              Ordinary(log, true) && Ordinary(work, true) && Ordinary(sessions, true) &&
              Ordinary(agent, true) && Ordinary(crumbs, true) && Eq(Env("PI_CODING_AGENT_DIR"), agent), "pty-id");
        string stem = Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture);
        string a = Path.Combine(sessions, "2026-12-15T19-00-00-000Z_019b2467-5e00-7000-8000-000000000544.jsonl");
        string b = Path.Combine(sessions, "2026-12-15T19-01-00-000Z_019b2467-5e00-7000-8000-000000000545.jsonl");
        // Record even a wrong hosted resume, before returning, to veto retries/duplicate launches.
        NewText(Path.Combine(log, "attempt-" + stem), id + "\n");
        Check(Ordinary(a, false) && Ordinary(b, false) &&
              Eq(Directory.GetCurrentDirectory(), work) && args.Length == 4 &&
              args[0] == "--cwd" && Eq(args[1], work.Replace('\\', '/')) &&
              args[2] == "--resume" && Eq(args[3], a.Replace('\\', '/')), "argv");
        string test = Env("OMP_544_CASE");
        Check(test == "continuation" || test == "parent-only-fork", "case");
        string selected = test == "continuation" ? b : a;
        IntPtr stdin = GetStdHandle(-10), stdout = GetStdHandle(-11);
        uint mode;
        Check(GetConsoleMode(stdin, out mode) && SetConsoleMode(stdin, mode & ~7u), "stdin-mode");
        Check(GetConsoleMode(stdout, out mode) && SetConsoleMode(stdout, mode | 7u), "stdout-mode");
        Check(GetConsoleMode(GetStdHandle(-12), out mode), "stderr-mode");
        string file = Path.Combine(log, stem);
        using (var received = new FileStream(file + ".bin", FileMode.CreateNew, FileAccess.Write, FileShare.Read)) {
            // Publish complete two-line file under the exact Windows breadcrumb name in one same-directory rename.
            string crumb = Path.Combine(crumbs, "apple-" + id);
            NewText(crumb + ".tmp", work + "\n" + selected + "\n");
            File.Move(crumb + ".tmp", crumb);
            Console.Write("OMP544-SYNTHETIC> "); Console.Out.Flush();
            NewText(file + ".json", "{\"pid\":" + stem + ",\"terminalId\":\"" + id +
                    "\",\"case\":\"" + test + "\",\"allConsoleModes\":true,\"exactResumeA\":true}");
            var clock = Stopwatch.StartNew();
            byte[] record = new byte[20]; // Win32 INPUT_RECORD
            int fence = 1, fencePolled = 0;
            while (clock.ElapsedMilliseconds < 125000 && !File.Exists(Path.Combine(log, "stop"))) {
                uint pending;
                Check(GetNumberOfConsoleInputEvents(stdin, out pending) && pending <= 4096, "input-queue");
                while (pending-- != 0) {
                    uint n;
                    Check(ReadConsoleInputW(stdin, record, 1, out n) && n == 1, "input-record");
                    if (record[0] != 1) continue;
                    bool down = BitConverter.ToInt32(record, 4) != 0;
                    bool altCompletion = !down && BitConverter.ToUInt16(record, 10) == 0x12;
                    char ch = (char)BitConverter.ToUInt16(record, 14);
                    if (ch == '\0' || (!down && !altCompletion)) continue;
                    Check(received.Length < 4096, "input-bound");
                    byte[] data = Utf8.GetBytes(ch.ToString());
                    received.Write(data, 0, data.Length); received.Flush();
                }
                string number = fence.ToString(CultureInfo.InvariantCulture);
                string request = Path.Combine(log, "fence-" + number);
                if (fence <= 2 && File.Exists(request) && ++fencePolled >= 2) {
                    Check(new FileInfo(request).Length == 0, "fence-token");
                    NewText(Path.Combine(log, "ack-" + number), received.Length.ToString(CultureInfo.InvariantCulture));
                    fence++; fencePolled = 0;
                }
                Thread.Sleep(12);
            }
        }
        Check(File.Exists(Path.Combine(log, "stop")), "expired");
    }
}
