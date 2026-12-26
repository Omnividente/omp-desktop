// Disposable resolver probe. Never writes folders, changes registry/ACLs,
// or prints paths, SID, user/token, environment or error text.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Collections.Generic;

internal static class KnownFolderProbe
{
    [DllImport("shell32.dll", ExactSpelling = true)]
    private static extern int SHGetKnownFolderPath(ref Guid rfid, uint dwFlags,
        IntPtr token, out IntPtr path);
    [DllImport("ole32.dll", ExactSpelling = true)]
    private static extern void CoTaskMemFree(IntPtr pointer);

    private static string Normalize(string p)
    {
        return Path.GetFullPath(p).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
    }
    private static bool Equal(string a, string b)
    {
        return String.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    }
    private static string Sample(Guid id, uint flags, string root, string host, string expected)
    {
        IntPtr ptr = IntPtr.Zero;
        int hr = SHGetKnownFolderPath(ref id, flags, IntPtr.Zero, out ptr);
        string kind = "unresolved", exists = "null", reparse = "null";
        try
        {
            if (hr == 0 && ptr != IntPtr.Zero)
            {
                string raw = Marshal.PtrToStringUni(ptr);
                if (String.IsNullOrEmpty(raw) || !Path.IsPathRooted(raw))
                    kind = "invalid";
                else
                {
                    string p = Normalize(raw);
                    kind = Equal(p, expected) ? "fixture-expected" :
                        Equal(p, host) ? "ordinary-host" :
                        p.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
                        ? "fixture-other" : "outside";
                    // No FS read on unknown paths. Known ordinary host folder
                    // existence is already part of V4's parent preflight.
                    if (kind == "fixture-expected" || kind == "ordinary-host")
                    {
                        bool present = Directory.Exists(p);
                        exists = present ? "true" : "false";
                        if (present && kind == "fixture-expected")
                        {
                            reparse = (File.GetAttributes(p) & FileAttributes.ReparsePoint) != 0
                                ? "true" : "false";
                        }
                    }
                }
            }
        }
        finally
        {
            if (ptr != IntPtr.Zero) CoTaskMemFree(ptr);
        }
        return "{\"hresult\":" + hr.ToString(System.Globalization.CultureInfo.InvariantCulture)
            + ",\"pathClass\":\"" + kind + "\",\"exists\":" + exists + ",\"reparse\":" + reparse + "}";
    }
    public static int Main(string[] args)
    {
        // args: controlled fixture root, fixture home, exact parent-known
        // Roaming, Local and Profile paths. All values remain local.
        if (args.Length != 5) return 2;
        try
        {
            string root = Normalize(args[0]), home = Normalize(args[1]);
            if (!Equal(home, Path.Combine(root, "home"))) return 2;
            string[] names = { "roaming", "local", "profile" };
            string[] hosts = { Normalize(args[2]), Normalize(args[3]), Normalize(args[4]) };
            string[] expected = {
                Path.Combine(home, "AppData", "Roaming"),
                Path.Combine(home, "AppData", "Local"),
                home
            };
            Guid[] ids = {
                new Guid("3EB685DB-65F9-4CF6-A03A-E3EF65729F3D"),
                new Guid("F1B32785-6FBA-4FCF-9D55-7B8E7F157091"),
                new Guid("5E6C858F-0E22-4760-9AFE-EA3317B67173")
            };
            List<string> rows = new List<string>();
            for (int i = 0; i < names.Length; ++i)
            {
                if (Equal(hosts[i], expected[i]) ||
                    hosts[i].StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    return 2;
                rows.Add("\"" + names[i] + "\":{\"verified\":" + Sample(ids[i], 0, root, hosts[i], expected[i])
                    + ",\"dontVerify\":" + Sample(ids[i], 0x4000, root, hosts[i], expected[i]) + "}");
            }
            Console.WriteLine("{" + String.Join(",", rows.ToArray()) + "}");
            return 0;
        }
        catch { return 3; }
    }
}
