using System;
using System.IO;
using System.Reflection;

internal static class BuildProbe
{
    private static string Json(string value)
    {
        return "\"" + value.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n") + "\"";
    }

    public static int Main(string[] args)
    {
        try
        {
            if (args.Length != 2 || (args[1] != "A" && args[1] != "B")) throw new ArgumentException("Use canonical root and A/B id");
            string root = Path.GetFullPath(args[0]).TrimEnd('\\');
            string cwd = Environment.CurrentDirectory.TrimEnd('\\');
            string executable = Assembly.GetExecutingAssembly().Location;
            string marker = File.ReadAllText(Path.Combine(root, "workspace-marker.txt")).Trim();
            bool passed = Environment.OSVersion.Platform == PlatformID.Win32NT &&
                String.Equals(root, cwd, StringComparison.OrdinalIgnoreCase) && marker == args[1] &&
                executable.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase);
            Console.WriteLine("{\"kind\":\"native-windows-build-probe\",\"cwd\":" + Json(cwd) +
                ",\"marker\":" + Json(marker) + ",\"expectedId\":" + Json(args[1]) +
                ",\"executable\":" + Json(executable) + ",\"passed\":" + (passed ? "true" : "false") + "}");
            return passed ? 0 : 1;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
