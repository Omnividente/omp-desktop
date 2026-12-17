// Owned ConPTY byte ledger. The input rule is the previously proven #540 receiver:
// real text-bearing Console KEY_EVENT down, or a VK_MENU up carrying Alt completion.
using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text.RegularExpressions;

internal static class OwnedReceiver
{
    private static readonly Encoding Utf8 = new UTF8Encoding(false);
    private sealed class Guard : Exception { public Guard(string tag) : base(tag) {} }
    private static void Require(bool ok, string tag) { if (!ok) throw new Guard(tag); }
    private static bool OrdinaryDirectory(string path)
    {
        return (File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == FileAttributes.Directory;
    }
    private static string Admit()
    {
        string root = Environment.GetEnvironmentVariable("OMP540_RECEIVER_ROOT");
        string temp = Environment.GetEnvironmentVariable("RUNNER_TEMP");
        Require(Environment.GetEnvironmentVariable("GITHUB_REF") == "refs/heads/dot/proof-540-tauri-owned" &&
                Environment.GetEnvironmentVariable("GITHUB_ACTIONS") == "true" &&
                Environment.GetEnvironmentVariable("RUNNER_ENVIRONMENT") == "github-hosted" &&
                Environment.GetEnvironmentVariable("GITHUB_REPOSITORY") == "Omnividente/omp-desktop" &&
                Environment.GetEnvironmentVariable("GITHUB_EVENT_NAME") == "push" &&
                Environment.GetEnvironmentVariable("GITHUB_RUN_ATTEMPT") == "1" &&
                Environment.UserInteractive && Process.GetCurrentProcess().SessionId > 0 &&
                !String.IsNullOrEmpty(root) && !String.IsNullOrEmpty(temp), "host");
        string absolute = Path.GetFullPath(root);
        Require(Path.GetFullPath(Path.GetDirectoryName(absolute)).TrimEnd('\\').Equals(
                Path.GetFullPath(temp).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase) &&
                Regex.IsMatch(Path.GetFileName(absolute), @"^win541-product-[a-f0-9]{32}$") &&
                OrdinaryDirectory(absolute), "root");
        return absolute;
    }

    private static int Main(string[] args)
    {
        try
        {
            string root = Admit();
            if (args.Length == 1 && (args[0] == "--version" || args[0] == "-v"))
            {
                Console.WriteLine("19.7.0"); return 0; // fixture handshake; not the official CLI
            }
            string id = Environment.GetEnvironmentVariable("TERM_SESSION_ID");
            if (String.IsNullOrEmpty(id)) { Console.WriteLine("[]"); return 0; }
            Receive(root, id);
            return 0;
        }
        catch (Guard e) { Console.Error.WriteLine("OWNED_RECEIVER_" + e.Message); return 31; }
        catch (Exception) { Console.Error.WriteLine("OWNED_RECEIVER_NATIVE_ERROR"); return 31; }
    }

    [DllImport("kernel32")] private static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32")] private static extern bool GetConsoleMode(IntPtr h, out uint mode);
    [DllImport("kernel32")] private static extern bool SetConsoleMode(IntPtr h, uint mode);
    [DllImport("kernel32")] private static extern bool GetNumberOfConsoleInputEvents(IntPtr h, out uint count);
    [DllImport("kernel32")] private static extern bool ReadConsoleInputW(IntPtr h, [Out] byte[] buf, uint len, out uint count);

    private static void NewText(string path, string data)
    {
        using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
        using (var writer = new StreamWriter(stream, Utf8)) writer.Write(data);
    }

    private static void Receive(string root, string id)
    {
        string log = Path.Combine(root, "receiver");
        Require(Regex.IsMatch(id, @"^terminal-\d+-\d+$") &&
                Environment.GetEnvironmentVariable("TERM_PROGRAM") == "OMP Desktop" &&
                OrdinaryDirectory(log), "pty-id");
        int pid = Process.GetCurrentProcess().Id;
        string stem = pid.ToString(CultureInfo.InvariantCulture);
        string file = Path.Combine(log, stem);
        bool inB = String.Equals(Directory.GetCurrentDirectory(), Path.Combine(root, @"B\Twin"),
                                 StringComparison.OrdinalIgnoreCase);
        NewText(Path.Combine(log, "attempt-" + stem), inB ? "B" : "not-B");
        Require(inB, "cwd");
        var stdin = GetStdHandle(-10);
        var stdout = GetStdHandle(-11);
        uint mode;
        Require(GetConsoleMode(stdin, out mode) && SetConsoleMode(stdin, mode & ~7u), "stdin-mode");
        Require(GetConsoleMode(stdout, out mode) && SetConsoleMode(stdout, mode | 7u), "stdout-mode");
        Require(GetConsoleMode(GetStdHandle(-12), out mode), "stderr-mode");
        using (var bytes = new FileStream(file + ".bin", FileMode.CreateNew, FileAccess.Write, FileShare.Read))
        {
            for (int i = 1; i <= 410; i++) Console.Write("R" + i.ToString("D6", CultureInfo.InvariantCulture) + ". anchor\r\n");
            Console.Write("OWNED-CONPTY> "); Console.Out.Flush();
            NewText(file + ".json", "{\"pid\":" + stem + ",\"terminalId\":\"" + id +
                    "\",\"project\":\"B\",\"allConsoleModes\":true}");
            var clock = Stopwatch.StartNew();
            byte[] record = new byte[20]; // Win32 INPUT_RECORD
            int fence = 1, fencePolled = 0;
            while (clock.ElapsedMilliseconds < 160000 && !File.Exists(Path.Combine(log, "stop")))
            {
                uint pending;
                Require(GetNumberOfConsoleInputEvents(stdin, out pending) && pending <= 4096, "input-queue");
                while (pending-- != 0)
                {
                    uint n;
                    Require(ReadConsoleInputW(stdin, record, 1, out n) && n == 1, "input-record");
                    if (record[0] != 1) continue;
                    bool down = BitConverter.ToInt32(record, 4) != 0;
                    bool altCompletion = !down && BitConverter.ToUInt16(record, 10) == 0x12;
                    char ch = (char)BitConverter.ToUInt16(record, 14);
                    if (ch == '\0' || (!down && !altCompletion)) continue;
                    int count = Math.Max(1, (int)BitConverter.ToUInt16(record, 8));
                    Require(count <= 64 && bytes.Length < 4096, "input-bound");
                    var data = Utf8.GetBytes(new String(ch, count));
                    bytes.Write(data, 0, data.Length); bytes.Flush();
                }
                string number = fence.ToString(CultureInfo.InvariantCulture);
                string request = Path.Combine(log, "fence-" + number);
                if (fence <= 32 && File.Exists(request) && ++fencePolled >= 2)
                {
                    Require(new FileInfo(request).Length == 0, "fence-token");
                    NewText(Path.Combine(log, "ack-" + number), bytes.Length.ToString(CultureInfo.InvariantCulture));
                    fence++; fencePolled = 0;
                }
                Thread.Sleep(12);
            }
        }
        Require(File.Exists(Path.Combine(log, "stop")), "expired");
    }
}
