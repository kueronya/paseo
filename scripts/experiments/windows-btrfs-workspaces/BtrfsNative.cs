using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32.SafeHandles;

// ABI: maharmstone/btrfs src/btrfsioctl.h and src/shellext/contextmenu.cpp.
// This experiment exposes inspection and creation only: no format, delete or driver APIs.
namespace Paseo.WindowsBtrfs.Experiment
{
    public static class BtrfsNative
    {
        private const uint GetFileIds = (0x22u << 16) | (0x829u << 2) | 2u;
        private const uint CreateSubvol = (0x22u << 16) | (0x82au << 2) | 1u;
        private const uint CreateSnapshot = (0x22u << 16) | (0x82bu << 2) | 1u;
        private const uint BackupSemantics = 0x02000000;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("ntdll.dll")]
        private static extern int NtFsControlFile(SafeFileHandle handle, IntPtr evt, IntPtr apc, IntPtr context, IntPtr iosb, uint code, IntPtr input, uint inputLength, IntPtr output, uint outputLength);
        [DllImport("ntdll.dll")] private static extern uint RtlNtStatusToDosError(int status);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(SafeWaitHandle handle, uint milliseconds);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeWaitHandle CreateEventW(IntPtr security, bool manualReset, bool initialState, string name);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder name, uint size, uint flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool GetVolumePathNameW(string path, StringBuilder volume, uint size);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool GetVolumeInformationW(string root, StringBuilder label, uint labelSize, out uint serial, out uint maximumComponent, out uint flags, StringBuilder fileSystem, uint fileSystemSize);

        public sealed class Identity
        {
            public string SubvolumeId;
            public string Inode;
            public bool Top;
            public string OutputInformation;
        }

        public sealed class IdentityDiagnostic
        {
            public string OutputInformation;
            public string OutputBufferHex;
            public string SubvolumeId;
            public string Inode;
            public int TopRaw;
            public bool IsIndependentSubvolumeRoot;
        }

        public sealed class VolumeIdentity
        {
            public string Root;
            public string FileSystem;
            public string Serial;
            public string Label;
        }

        private static void Platform()
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT || IntPtr.Size != 8)
                throw new PlatformNotSupportedException("Use x64 Windows inside the owned lab guest");
        }

        private static string LocalPath(string value)
        {
            Platform();
            string full = Path.GetFullPath(value);
            if (!Regex.IsMatch(full, "^[A-Za-z]:\\\\") || full.Substring(2).Contains(":"))
                throw new ArgumentException("Use an absolute local path without alternate streams");
            return full;
        }

        public static VolumeIdentity QueryVolume(string value)
        {
            string full = LocalPath(value);
            if (!Directory.Exists(full)) throw new DirectoryNotFoundException(full);
            StringBuilder root = new StringBuilder(32768);
            if (!GetVolumePathNameW(full, root, (uint)root.Capacity)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Read volume root");
            StringBuilder label = new StringBuilder(1024), fileSystem = new StringBuilder(1024);
            uint serial, maximum, flags;
            if (!GetVolumeInformationW(root.ToString(), label, (uint)label.Capacity, out serial, out maximum, out flags, fileSystem, (uint)fileSystem.Capacity))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Read volume filesystem");
            return new VolumeIdentity { Root = root.ToString(), FileSystem = fileSystem.ToString(), Serial = serial.ToString("X8"), Label = label.ToString() };
        }

        private static SafeFileHandle OpenDirectory(string value, uint access)
        {
            string full = LocalPath(value).TrimEnd('\\');
            string check = full;
            while (check.Length > Path.GetPathRoot(check).Length)
            {
                if ((File.GetAttributes(check) & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidOperationException("Linked native operation path: " + check);
                check = Path.GetDirectoryName(check);
            }
            SafeFileHandle handle = CreateFileW(full, access | 0x00100000u, 7, IntPtr.Zero, 3, BackupSemantics, IntPtr.Zero);
            if (handle.IsInvalid)
            {
                int error = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error, "Open native directory");
            }
            StringBuilder final = new StringBuilder(32768);
            uint count = GetFinalPathNameByHandleW(handle, final, (uint)final.Capacity, 0);
            string actual = final.ToString();
            if (actual.StartsWith("\\\\?\\", StringComparison.Ordinal)) actual = actual.Substring(4);
            if (count == 0 || count >= final.Capacity || !String.Equals(actual.TrimEnd('\\'), full, StringComparison.OrdinalIgnoreCase))
            {
                handle.Dispose(); throw new InvalidOperationException("Native final path differs from requested directory");
            }
            return handle;
        }

        private static ulong Control(SafeFileHandle handle, uint code, IntPtr input, uint inputLength, IntPtr output, uint outputLength)
        {
            IntPtr iosb = Marshal.AllocHGlobal(16);
            SafeWaitHandle completion = null;
            try
            {
                completion = CreateEventW(IntPtr.Zero, true, false, null);
                if (completion.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error(), "Create WinBtrfs completion event");
                Marshal.WriteInt64(iosb, 0, 0); Marshal.WriteInt64(iosb, 8, 0);
                int status = NtFsControlFile(handle, completion.DangerousGetHandle(), IntPtr.Zero, IntPtr.Zero, iosb, code, input, inputLength, output, outputLength);
                if (status == 0x103)
                {
                    // Pending calls retain their buffers until completion. The guest controller
                    // records an external deadline rather than freeing in-flight kernel buffers.
                    if (WaitForSingleObject(completion, UInt32.MaxValue) != 0)
                    {
                        Console.Error.WriteLine("Pending WinBtrfs completion wait failed; retain this owned guest process for inspection. Buffers cannot be released safely.");
                        while (true) { GC.KeepAlive(completion); GC.KeepAlive(handle); Thread.Sleep(1000); }
                    }
                    status = Marshal.ReadInt32(iosb, 0);
                }
                if (status < 0)
                    throw new Win32Exception((int)RtlNtStatusToDosError(status), "WinBtrfs NTSTATUS 0x" + unchecked((uint)status).ToString("X8"));
                return unchecked((ulong)Marshal.ReadInt64(iosb, 8));
            }
            finally { if (completion != null) completion.Dispose(); Marshal.FreeHGlobal(iosb); }
        }

        private static Identity ReadIdentity(SafeFileHandle handle)
        {
            IntPtr data = Marshal.AllocHGlobal(24);
            try
            {
                for (int index = 0; index < 24; index++) Marshal.WriteByte(data, index, 0xa5);
                // WinBtrfs 1.10 fills these fields without setting IoStatus.Information.
                // Validate the sentinel-initialized fields after native success, not that byte count.
                ulong information = Control(handle, GetFileIds, IntPtr.Zero, 0, data, 24);
                ulong subvolume = unchecked((ulong)Marshal.ReadInt64(data, 0));
                ulong inode = unchecked((ulong)Marshal.ReadInt64(data, 8));
                int top = Marshal.ReadInt32(data, 16);
                Identity identity = new Identity {
                    SubvolumeId = subvolume.ToString(),
                    Inode = inode.ToString(),
                    Top = top != 0,
                    OutputInformation = information.ToString()
                };
                if (subvolume == 0 || subvolume == 0xa5a5a5a5a5a5a5a5UL || inode != 256 || top != 0)
                    throw new InvalidOperationException("Path is not an independent WinBtrfs subvolume root");
                return identity;
            }
            finally { Marshal.FreeHGlobal(data); }
        }

        public static Identity Inspect(string path)
        {
            using (SafeFileHandle handle = OpenDirectory(path, 0x20)) return ReadIdentity(handle);
        }

        public static IdentityDiagnostic DiagnoseIdentity(string path)
        {
            using (SafeFileHandle handle = OpenDirectory(path, 0x20))
            {
                IntPtr data = Marshal.AllocHGlobal(24);
                try
                {
                    // A sentinel distinguishes written fields from a successful empty response.
                    for (int index = 0; index < 24; index++) Marshal.WriteByte(data, index, 0xa5);
                    ulong information = Control(handle, GetFileIds, IntPtr.Zero, 0, data, 24);
                    byte[] raw = new byte[24];
                    Marshal.Copy(data, raw, 0, raw.Length);
                    ulong subvolume = unchecked((ulong)Marshal.ReadInt64(data, 0));
                    ulong inode = unchecked((ulong)Marshal.ReadInt64(data, 8));
                    int top = Marshal.ReadInt32(data, 16);
                    return new IdentityDiagnostic {
                        OutputInformation = information.ToString(),
                        OutputBufferHex = BitConverter.ToString(raw).Replace("-", ""),
                        SubvolumeId = subvolume.ToString(),
                        Inode = inode.ToString(),
                        TopRaw = top,
                        IsIndependentSubvolumeRoot = subvolume != 0 && subvolume != 0xa5a5a5a5a5a5a5a5UL && inode == 256 && top == 0
                    };
                }
                finally { Marshal.FreeHGlobal(data); }
            }
        }

        private static byte[] DestinationName(string destination)
        {
            string full = LocalPath(destination);
            if (File.Exists(full) || Directory.Exists(full)) throw new InvalidOperationException("Destination already exists");
            string name = Path.GetFileName(full);
            if (!Regex.IsMatch(name, "^[a-z][a-z0-9-]{0,79}$")) throw new ArgumentException("Unsafe native destination name");
            byte[] bytes = Encoding.Unicode.GetBytes(name);
            if (bytes.Length > UInt16.MaxValue) throw new ArgumentException("Native destination name is too long");
            VolumeIdentity volume = QueryVolume(Path.GetDirectoryName(full));
            if (!String.Equals(volume.FileSystem, "BTRFS", StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Expected Btrfs volume");
            return bytes;
        }

        public static Identity CreateSubvolume(string destination)
        {
            byte[] name = DestinationName(destination);
            using (SafeFileHandle parent = OpenDirectory(Path.GetDirectoryName(destination), 0x4))
            {
                IntPtr data = Marshal.AllocHGlobal(10 + name.Length);
                try
                {
                    Marshal.WriteInt32(data, 0, 0); Marshal.WriteInt32(data, 4, 0);
                    Marshal.WriteInt16(data, 8, unchecked((short)name.Length));
                    Marshal.Copy(name, 0, IntPtr.Add(data, 10), name.Length);
                    Control(parent, CreateSubvol, data, (uint)(10 + name.Length), IntPtr.Zero, 0);
                }
                finally { Marshal.FreeHGlobal(data); }
            }
            return Inspect(destination);
        }

        public static Identity Snapshot(string source, string destination)
        {
            byte[] name = DestinationName(destination);
            VolumeIdentity originalVolume = QueryVolume(source), destinationVolume = QueryVolume(Path.GetDirectoryName(destination));
            if (!String.Equals(originalVolume.Root, destinationVolume.Root, StringComparison.OrdinalIgnoreCase) || originalVolume.Serial != destinationVolume.Serial)
                throw new InvalidOperationException("Snapshot endpoints must share the same volume");
            Identity original;
            using (SafeFileHandle input = OpenDirectory(source, 0x20))
            using (SafeFileHandle parent = OpenDirectory(Path.GetDirectoryName(destination), 0x4))
            {
                original = ReadIdentity(input);
                IntPtr data = Marshal.AllocHGlobal(18 + name.Length);
                try
                {
                    Marshal.WriteInt64(data, 0, input.DangerousGetHandle().ToInt64());
                    Marshal.WriteInt32(data, 8, 0); Marshal.WriteInt32(data, 12, 0);
                    Marshal.WriteInt16(data, 16, unchecked((short)name.Length));
                    Marshal.Copy(name, 0, IntPtr.Add(data, 18), name.Length);
                    Control(parent, CreateSnapshot, data, (uint)(18 + name.Length), IntPtr.Zero, 0);
                }
                finally { Marshal.FreeHGlobal(data); }
            }
            Identity result = Inspect(destination);
            if (result.SubvolumeId == original.SubvolumeId) throw new InvalidOperationException("Snapshot identity was not independent");
            return result;
        }
    }
}
