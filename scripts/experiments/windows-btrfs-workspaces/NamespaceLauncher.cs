using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

// Experimental application-silo binding, following microsoft/hcsshim's jobobject implementation.
// This executable never creates a global binding or changes filesystem drivers.
internal static class NamespaceLauncher
{
    private const uint KillOnJobClose = 0x2000;
    private const uint CurrentSiloMapping = 0x4;
    private const uint ExtendedStartupInfoPresent = 0x80000;
    private const uint UnicodeEnvironment = 0x400;
    private static readonly Dictionary<string, object> Evidence = new Dictionary<string, object>();
    private static string ReportPath;
    private static bool ReportCreated;

    [StructLayout(LayoutKind.Sequential)] private struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] private struct IoCounters
    {
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
    }
    [StructLayout(LayoutKind.Sequential)] private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)] private struct Accounting
    {
        public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }
    [StructLayout(LayoutKind.Sequential)] private struct SiloInfo
    {
        public uint Id, ParentId, Processes;
        public byte ServerSilo, Reserved1, Reserved2, Reserved3;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct StartupInfo
    {
        public int Size;
        public string Reserved, Desktop, Title;
        public uint X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public ushort ShowWindow, ReservedBytes;
        public IntPtr ReservedData, Input, Output, Error;
    }
    [StructLayout(LayoutKind.Sequential)] private struct StartupInfoEx
    {
        public StartupInfo Startup;
        public IntPtr Attributes;
    }
    [StructLayout(LayoutKind.Sequential)] private struct ProcessInfo
    {
        public IntPtr Process, Thread;
        public uint ProcessId, ThreadId;
    }
    [UnmanagedFunctionPointer(CallingConvention.Winapi, CharSet = CharSet.Unicode)]
    private delegate int SetupFilter(IntPtr job, uint flags, string source, string target, IntPtr exceptions, uint count);
    [UnmanagedFunctionPointer(CallingConvention.Winapi, CharSet = CharSet.Unicode)]
    private delegate int RemoveMapping(IntPtr job, string source);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr value, uint size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr value, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
    [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess, out IntPtr target, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr attributes, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref UIntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, UIntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")] private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool CreateProcessW(string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string cwd, ref StartupInfoEx startup, out ProcessInfo info);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool SetCurrentDirectoryW(string path);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr LoadLibraryExW(string path, IntPtr file, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)] private static extern IntPtr GetProcAddress(IntPtr module, string name);
    [DllImport("kernel32.dll")] private static extern bool FreeLibrary(IntPtr module);

    private static void Check(bool ok, string operation)
    {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), operation);
    }
    private static void Save()
    {
        if (ReportPath == null) return;
        string temporary = ReportPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        File.WriteAllText(temporary, new JavaScriptSerializer().Serialize(Evidence), new UTF8Encoding(false));
        if (ReportCreated) File.Replace(temporary, ReportPath, null);
        else { File.Move(temporary, ReportPath); ReportCreated = true; }
    }
    private static string Quote(string argument)
    {
        StringBuilder result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char character in argument)
        {
            if (character == '\\') { slashes++; continue; }
            if (character == '"') result.Append('\\', slashes * 2 + 1).Append('"');
            else result.Append('\\', slashes).Append(character);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }
    private static StringBuilder Command(string[] arguments)
    {
        StringBuilder result = new StringBuilder();
        foreach (string argument in arguments)
        {
            if (result.Length != 0) result.Append(' ');
            result.Append(Quote(argument));
        }
        return result;
    }
    private static string DirectoryPath(string value)
    {
        string path = Path.GetFullPath(value).TrimEnd('\\');
        if (!Directory.Exists(path) || path.Length <= Path.GetPathRoot(path).Length || path.StartsWith("\\\\", StringComparison.Ordinal))
            throw new ArgumentException("Use an existing local project directory: " + path);
        return path;
    }
    private static bool Below(string path, string root)
    {
        return path.Equals(root, StringComparison.OrdinalIgnoreCase) || path.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase);
    }
    private static uint ActiveProcesses(IntPtr job)
    {
        int size = Marshal.SizeOf(typeof(Accounting));
        IntPtr data = Marshal.AllocHGlobal(size);
        try
        {
            Check(QueryInformationJobObject(job, 1, data, (uint)size, IntPtr.Zero), "Query job processes");
            return ((Accounting)Marshal.PtrToStructure(data, typeof(Accounting))).ActiveProcesses;
        }
        finally { Marshal.FreeHGlobal(data); }
    }
    private static ProcessInfo Start(string[] arguments, string cwd, IntPtr job)
    {
        StartupInfoEx startup = new StartupInfoEx();
        startup.Startup.Size = Marshal.SizeOf(typeof(StartupInfoEx));
        IntPtr handles = IntPtr.Zero, inheritedList = IntPtr.Zero;
        IntPtr[] stdio = new IntPtr[3];
        bool initialized = false;
        try
        {
            for (int i = 0; i < stdio.Length; i++)
            {
                IntPtr original = GetStdHandle(-10 - i);
                bool openedNull = original == IntPtr.Zero || original == new IntPtr(-1);
                if (openedNull)
                {
                    // Scheduled/headless callers may have no console handles.
                    original = CreateFileW("NUL", i == 0 ? 0x80000000u : 0x40000000u, 3, IntPtr.Zero, 3, 0x80, IntPtr.Zero);
                    if (original == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Open headless standard handle");
                }
                try { Check(DuplicateHandle(GetCurrentProcess(), original, GetCurrentProcess(), out stdio[i], 0, true, 2), "Duplicate standard handle"); }
                finally { if (openedNull) CloseHandle(original); }
            }
            startup.Startup.Flags = 0x100;
            startup.Startup.Input = stdio[0]; startup.Startup.Output = stdio[1]; startup.Startup.Error = stdio[2];
            UIntPtr bytes = UIntPtr.Zero;
            int attributes = job == IntPtr.Zero ? 1 : 2;
            InitializeProcThreadAttributeList(IntPtr.Zero, attributes, 0, ref bytes);
            startup.Attributes = Marshal.AllocHGlobal(checked((int)bytes.ToUInt64()));
            Check(InitializeProcThreadAttributeList(startup.Attributes, attributes, 0, ref bytes), "Initialize child attributes");
            initialized = true;
            inheritedList = Marshal.AllocHGlobal(IntPtr.Size * stdio.Length);
            for (int i = 0; i < stdio.Length; i++) Marshal.WriteIntPtr(inheritedList, i * IntPtr.Size, stdio[i]);
            Check(UpdateProcThreadAttribute(startup.Attributes, 0, new IntPtr(0x20002), inheritedList, new UIntPtr((uint)(IntPtr.Size * stdio.Length)), IntPtr.Zero, IntPtr.Zero), "Whitelist standard handles");
            if (job != IntPtr.Zero)
            {
                handles = Marshal.AllocHGlobal(IntPtr.Size);
                Marshal.WriteIntPtr(handles, job);
                Check(UpdateProcThreadAttribute(startup.Attributes, 0, new IntPtr(0x2000D), handles, new UIntPtr((uint)IntPtr.Size), IntPtr.Zero, IntPtr.Zero), "Attach job at process creation");
            }
            ProcessInfo info;
            Check(CreateProcessW(arguments[0], Command(arguments), IntPtr.Zero, IntPtr.Zero, true, UnicodeEnvironment | ExtendedStartupInfoPresent, IntPtr.Zero, cwd, ref startup, out info), "Create mapped child");
            CloseHandle(info.Thread);
            return info;
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(startup.Attributes);
            if (startup.Attributes != IntPtr.Zero) Marshal.FreeHGlobal(startup.Attributes);
            if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
            if (inheritedList != IntPtr.Zero) Marshal.FreeHGlobal(inheritedList);
            foreach (IntPtr handle in stdio) if (handle != IntPtr.Zero) CloseHandle(handle);
        }
    }
    private static uint Wait(ProcessInfo process, uint timeout)
    {
        try
        {
            uint wait = WaitForSingleObject(process.Process, timeout);
            if (wait == 0x102) throw new TimeoutException("Mapped process deadline exceeded");
            if (wait != 0) throw new Win32Exception(Marshal.GetLastWin32Error(), "Wait for mapped process");
            uint code;
            Check(GetExitCodeProcess(process.Process, out code), "Read mapped process exit");
            return code;
        }
        finally { CloseHandle(process.Process); }
    }
    private static int Bootstrap(string[] args)
    {
        if (args.Length < 3) throw new ArgumentException("Incomplete internal bootstrap");
        bool inJob;
        Check(IsProcessInJob(GetCurrentProcess(), IntPtr.Zero, out inJob), "Inspect bootstrap job");
        if (!inJob) throw new InvalidOperationException("Bootstrap requires its application-silo job");
        // Resolve the cwd handle only after this process has entered the mapped job.
        Check(SetCurrentDirectoryW(args[1]), "Enter mapped project directory");
        string[] command = new string[args.Length - 2];
        Array.Copy(args, 2, command, 0, command.Length);
        return unchecked((int)Wait(Start(command, args[1], IntPtr.Zero), 0xFFFFFFFF));
    }
    public static int Main(string[] args)
    {
        if (args.Length == 0 || (args.Length == 1 && args[0] == "--help"))
        {
            Console.WriteLine("NamespaceLauncher --source <canonical-root> --target <snapshot-root> [--report <new-json>] [--timeout-ms <ms>] -- <absolute-exe> [args...]");
            return 0;
        }
        IntPtr job = IntPtr.Zero, module = IntPtr.Zero;
        RemoveMapping remove = null;
        bool bound = false;
        string source = null;
        int exit = 1;
        try
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT || IntPtr.Size != 8)
                throw new PlatformNotSupportedException("Use 64-bit Windows");
            if (Environment.GetEnvironmentVariable("PASEO_WINDOWS_SNAPSHOT_EXPERIMENT") != "1")
                throw new InvalidOperationException("Set PASEO_WINDOWS_SNAPSHOT_EXPERIMENT=1 for this opt-in experiment");
            if (args[0] == "--bootstrap") return Bootstrap(args);
            string target = null;
            string requestedReport = null;
            uint timeout = 120000;
            int separator = -1;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--") { separator = i; break; }
                if (i + 1 >= args.Length) throw new ArgumentException("Missing option value");
                string option = args[i], value = args[++i];
                if (option == "--source") source = DirectoryPath(value);
                else if (option == "--target") target = DirectoryPath(value);
                else if (option == "--report") requestedReport = Path.GetFullPath(value);
                else if (option == "--timeout-ms")
                {
                    if (!UInt32.TryParse(value, out timeout) || timeout < 1000 || timeout > 900000)
                        throw new ArgumentException("Timeout must be 1000..900000 ms");
                }
                else throw new ArgumentException("Unknown option: " + option);
            }
            if (source == null || target == null || separator < 0 || separator + 1 >= args.Length)
                throw new ArgumentException("Source, target and command are required");
            if (Below(source, target) || Below(target, source)) throw new ArgumentException("Binding directories must not contain one another");
            if (!Path.IsPathRooted(args[separator + 1])) throw new ArgumentException("Executable must use an absolute path");
            if (requestedReport != null && (File.Exists(requestedReport) || Below(requestedReport, source) || Below(requestedReport, target) || !Directory.Exists(Path.GetDirectoryName(requestedReport))))
                throw new ArgumentException("Report must be a fresh file outside both project directories");
            ReportPath = requestedReport;
            if (Marshal.SizeOf(typeof(ExtendedLimits)) != 144 || Marshal.SizeOf(typeof(StartupInfoEx)) != 112)
                throw new InvalidOperationException("Unexpected x64 native structure layout");
            bool parentInJob;
            Check(IsProcessInJob(GetCurrentProcess(), IntPtr.Zero, out parentInJob), "Inspect parent job");
            Evidence["schema"] = 1; Evidence["kind"] = "paseo-windows-namespace-launch";
            Evidence["status"] = "starting"; Evidence["source"] = source; Evidence["target"] = target;
            Evidence["pid"] = Process.GetCurrentProcess().Id; Evidence["parentInJob"] = parentInJob;
            Evidence["administrator"] = new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);
            Evidence["osVersion"] = Environment.OSVersion.Version.ToString();
            Save();
            string dll = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "bindfltapi.dll");
            module = LoadLibraryExW(dll, IntPtr.Zero, 0x800);
            if (module == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "Load system Bind Filter API");
            Evidence["bindFilterDll"] = dll;
            Evidence["bindFilterVersion"] = FileVersionInfo.GetVersionInfo(dll).FileVersion;
            IntPtr setupAddress = GetProcAddress(module, "BfSetupFilter"), removeAddress = GetProcAddress(module, "BfRemoveMapping");
            if (setupAddress == IntPtr.Zero || removeAddress == IntPtr.Zero) throw new EntryPointNotFoundException("System Bind Filter exports are unavailable");
            SetupFilter setup = (SetupFilter)Marshal.GetDelegateForFunctionPointer(setupAddress, typeof(SetupFilter));
            remove = (RemoveMapping)Marshal.GetDelegateForFunctionPointer(removeAddress, typeof(RemoveMapping));
            job = CreateJobObjectW(IntPtr.Zero, null);
            if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "Create owned job");
            ExtendedLimits limits = new ExtendedLimits(); limits.Basic.Flags = KillOnJobClose;
            IntPtr data = Marshal.AllocHGlobal(144);
            try { Marshal.StructureToPtr(limits, data, false); Check(SetInformationJobObject(job, 9, data, 144), "Set owned job lifetime"); }
            finally { Marshal.FreeHGlobal(data); }
            Evidence["phase"] = "create-application-silo"; Save();
            Check(SetInformationJobObject(job, 35, IntPtr.Zero, 0), "Create application silo");
            data = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SiloInfo)));
            try
            {
                Check(QueryInformationJobObject(job, 36, data, 16, IntPtr.Zero), "Inspect application silo");
                SiloInfo silo = (SiloInfo)Marshal.PtrToStructure(data, typeof(SiloInfo));
                if (silo.ServerSilo != 0) throw new InvalidOperationException("Unexpected server silo");
                Evidence["siloId"] = silo.Id;
            }
            finally { Marshal.FreeHGlobal(data); }
            Evidence["phase"] = "bind-project"; Save();
            int result = setup(job, CurrentSiloMapping, source, target, IntPtr.Zero, 0);
            Evidence["bindHresult"] = "0x" + unchecked((uint)result).ToString("X8");
            if (result < 0) throw new COMException("Create job-local project binding", result);
            bound = true;
            string[] child = new string[args.Length - separator + 2];
            child[0] = Assembly.GetExecutingAssembly().Location; child[1] = "--bootstrap"; child[2] = source;
            Array.Copy(args, separator + 1, child, 3, args.Length - separator - 1);
            Evidence["phase"] = "launch-mapped-bootstrap"; Save();
            ProcessInfo process = Start(child, Environment.GetFolderPath(Environment.SpecialFolder.System), job);
            Evidence["bootstrapPid"] = process.ProcessId; Evidence["phase"] = "running"; Save();
            uint code = Wait(process, timeout);
            Evidence["childExitCode"] = code;
            exit = unchecked((int)code);
        }
        catch (Exception error)
        {
            Evidence["status"] = "failed"; Evidence["error"] = error.ToString();
            Console.Error.WriteLine(error.Message);
            exit = 1;
        }
        finally
        {
            if (job != IntPtr.Zero)
            {
                try
                {
                    if (ActiveProcesses(job) != 0) Check(TerminateJobObject(job, 1223), "Stop owned job descendants");
                    Stopwatch timer = Stopwatch.StartNew();
                    while (ActiveProcesses(job) != 0 && timer.ElapsedMilliseconds < 15000) Thread.Sleep(25);
                    uint active = ActiveProcesses(job);
                    Evidence["activeProcessesAfterStop"] = active;
                    if (active != 0) throw new InvalidOperationException("Owned processes remain; binding removal refused");
                    if (bound)
                    {
                        int result = remove(job, source);
                        Evidence["removeHresult"] = "0x" + unchecked((uint)result).ToString("X8");
                        if (result < 0) throw new COMException("Remove stopped job binding", result);
                    }
                    Evidence["processCleanupVerified"] = true;
                }
                catch (Exception error)
                {
                    Evidence["cleanupError"] = error.ToString(); exit = 1;
                }
                finally { CloseHandle(job); }
            }
            if (module != IntPtr.Zero) FreeLibrary(module);
            Evidence["status"] = exit == 0 ? "passed" : "failed";
            try { Save(); }
            catch (Exception error) { Console.Error.WriteLine("Saving experiment evidence failed: " + error.Message); exit = 1; }
        }
        return exit;
    }
}
