export const WINDOWS_PIPE_HELPER_SOURCE = String.raw`using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace DeviceMcp
{
    public static class PipeHelper
    {
        private const int READY = 1, OPEN = 2, DATA = 3, CLOSE = 4, READ = 5, ERROR = 6, SHUTDOWN = 7;
        private const int CHUNK = 16 * 1024, MAX_FRAME = 64 * 1024, MAX_CLIENTS = 32, MAX_QUEUE = 1024 * 1024;
        private const uint PIPE_ACCESS_DUPLEX = 3, FILE_FLAG_FIRST_PIPE_INSTANCE = 0x80000, PIPE_REJECT_REMOTE_CLIENTS = 8;
        private const uint GENERIC_READ = 0x80000000, GENERIC_WRITE = 0x40000000, OPEN_EXISTING = 3;
        private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, TOKEN_QUERY = 8, THREAD_TERMINATE = 1;
        private const int TOKEN_USER_CLASS = 1;
        private static readonly IntPtr InvalidHandle = new IntPtr(-1);
        private static readonly object stateLock = new object(), outputLock = new object();
        private static readonly Dictionary<int, Connection> connections = new Dictionary<int, Connection>();
        private static Stream input, output;
        private static volatile bool stopping;
        private static bool serverMode;
        private static int nextId = 1;

        [StructLayout(LayoutKind.Sequential)]
        private struct SECURITY_ATTRIBUTES
        {
            public uint nLength;
            public IntPtr lpSecurityDescriptor;
            [MarshalAs(UnmanagedType.Bool)]
            public bool bInheritHandle;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateNamedPipeW(string lpName, uint dwOpenMode, uint dwPipeMode, uint nMaxInstances, uint nOutBufferSize, uint nInBufferSize, uint nDefaultTimeOut, ref SECURITY_ATTRIBUTES lpSecurityAttributes);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateFileW(string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool WaitNamedPipeW(string lpNamedPipeName, uint nTimeOut);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out uint serverProcessId);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool ReadFile(SafePipeHandle hFile, byte[] buffer, uint count, out uint read, IntPtr overlapped);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool WriteFile(SafePipeHandle hFile, byte[] buffer, uint count, out uint written, IntPtr overlapped);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
        [DllImport("kernel32.dll")]
        private static extern IntPtr LocalFree(IntPtr hMem);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);
        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenThread(uint dwDesiredAccess, bool bInheritHandle, uint dwThreadId);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CancelSynchronousIo(IntPtr hThread);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string stringSecurityDescriptor, uint stringSdRevision, out IntPtr securityDescriptor, out uint securityDescriptorSize);
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool GetTokenInformation(IntPtr tokenHandle, int tokenInformationClass, IntPtr tokenInformation, uint tokenInformationLength, out uint returnLength);
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool ConvertSidToStringSidW(IntPtr sid, out IntPtr stringSid);

        private abstract class Channel : IDisposable
        {
            public abstract int Read(byte[] buffer);
            public abstract void Write(byte[] data);
            public virtual void Disconnect() { }
            public abstract void Dispose();
        }

        private sealed class ServerChannel : Channel
        {
            private readonly NamedPipeServerStream stream;
            public ServerChannel(NamedPipeServerStream stream) { this.stream = stream; }
            public override int Read(byte[] buffer) { return stream.Read(buffer, 0, buffer.Length); }
            public override void Write(byte[] data) { stream.Write(data, 0, data.Length); }
            public override void Disconnect() { stream.Disconnect(); }
            public override void Dispose() { stream.Dispose(); }
        }

        private sealed class ClientChannel : Channel
        {
            private readonly SafePipeHandle handle;
            public ClientChannel(IntPtr rawHandle) { handle = new SafePipeHandle(rawHandle, true); }
            public override int Read(byte[] buffer)
            {
                uint read;
                if (!ReadFile(handle, buffer, (uint)buffer.Length, out read, IntPtr.Zero)) return 0;
                return (int)read;
            }
            public override void Write(byte[] data)
            {
                uint written;
                if (!WriteFile(handle, data, (uint)data.Length, out written, IntPtr.Zero) || written != data.Length) throw new IOException();
            }
            public override void Dispose() { handle.Dispose(); }
        }

        private sealed class Connection
        {
            private readonly int id;
            private readonly Channel channel;
            private readonly object sync = new object();
            private readonly Queue<byte[]> queue = new Queue<byte[]>();
            private int queued, credits, threads = 2;
            private bool closing;
            private uint readerThread, writerThread;

            public Connection(int id, Channel channel) { this.id = id; this.channel = channel; }

            public void Start()
            {
                Thread reader = new Thread(ReaderLoop);
                reader.IsBackground = true;
                Thread writer = new Thread(WriterLoop);
                writer.IsBackground = true;
                reader.Start();
                writer.Start();
            }

            public void GrantRead()
            {
                lock (sync) { if (closing) return; if (credits < 4) credits++; Monitor.PulseAll(sync); }
            }

            public void Enqueue(byte[] data)
            {
                bool overflow = false;
                lock (sync)
                {
                    if (closing || data.Length == 0) return;
                    if (queued + data.Length > MAX_QUEUE) overflow = true;
                    else { queue.Enqueue(data); queued += data.Length; Monitor.PulseAll(sync); }
                }
                if (overflow) Close(true);
            }

            public void Close(bool notifyParent)
            {
                bool notify = false;
                uint reader, writer;
                lock (sync)
                {
                    if (!closing) { closing = true; notify = notifyParent; }
                    queue.Clear();
                    queued = 0;
                    reader = readerThread;
                    writer = writerThread;
                    Monitor.PulseAll(sync);
                }
                CancelThread(reader);
                CancelThread(writer);
                try { channel.Disconnect(); } catch (Exception) { }
                if (notify) WriteId(CLOSE, id);
            }

            private void ReaderLoop()
            {
                lock (sync) { readerThread = GetCurrentThreadId(); }
                byte[] buffer = new byte[CHUNK];
                try
                {
                    while (true)
                    {
                        lock (sync)
                        {
                            while (!closing && credits <= 0) Monitor.Wait(sync);
                            if (closing) break;
                            credits--;
                        }
                        int count;
                        try { count = channel.Read(buffer); } catch (Exception) { break; }
                        if (count <= 0) break;
                        byte[] data = new byte[count];
                        Buffer.BlockCopy(buffer, 0, data, 0, count);
                        WriteData(id, data);
                    }
                }
                catch (Exception) { }
                Finish(true);
            }

            private void WriterLoop()
            {
                lock (sync) { writerThread = GetCurrentThreadId(); }
                try
                {
                    while (true)
                    {
                        byte[] data;
                        lock (sync)
                        {
                            while (!closing && queue.Count == 0) Monitor.Wait(sync);
                            if (closing) break;
                            data = queue.Dequeue();
                            queued -= data.Length;
                            Monitor.PulseAll(sync);
                        }
                        try { channel.Write(data); } catch (Exception) { break; }
                    }
                }
                catch (Exception) { }
                Finish(true);
            }

            private void Finish(bool notifyParent)
            {
                bool shouldClose;
                lock (sync) { shouldClose = !closing; }
                if (shouldClose) Close(notifyParent);
                bool done;
                lock (sync) { threads--; done = threads == 0; }
                if (!done) return;
                try { channel.Dispose(); } catch (Exception) { }
                bool exit = !serverMode;
                lock (stateLock)
                {
                    Connection existing;
                    if (connections.TryGetValue(id, out existing) && Object.ReferenceEquals(existing, this)) connections.Remove(id);
                    if (stopping && connections.Count == 0) exit = true;
                }
                if (exit) Environment.Exit(0);
            }
        }

        private static void CancelThread(uint threadId)
        {
            if (threadId == 0) return;
            IntPtr handle = OpenThread(THREAD_TERMINATE, false, threadId);
            if (handle == IntPtr.Zero) return;
            try { CancelSynchronousIo(handle); } finally { CloseHandle(handle); }
        }

        public static int Run()
        {
            try
            {
                input = Console.OpenStandardInput();
                output = Console.OpenStandardOutput();
                string mode = Environment.GetEnvironmentVariable("DEVICE_MCP_HELPER_MODE");
                string scope = Environment.GetEnvironmentVariable("DEVICE_MCP_HELPER_SCOPE");
                string pipeName = BuildPipeName(scope ?? "");
                if (mode == "listen") return RunListen(pipeName);
                if (mode == "connect") return RunConnect(pipeName);
                throw new InvalidOperationException("invalid helper mode");
            }
            catch (Exception error)
            {
                try { WriteError(3, "Device MCP Windows pipe helper failed: " + error.Message); } catch (Exception) { }
                return 1;
            }
        }

        private static int RunListen(string pipeName)
        {
            serverMode = true;
            IntPtr descriptor = CreateSecurityDescriptor();
            NamedPipeServerStream first = CreateServerStream(pipeName, true, descriptor);
            if (first == null)
            {
                int error = Marshal.GetLastWin32Error();
                if (error == 5 || error == 231 || error == 183) WriteError(2, "Device MCP daemon named pipe already exists");
                else WriteError(3, "could not create Device MCP named pipe (Win32 error " + error + ")");
                return 1;
            }
            WriteFrame(READY, new byte[0]);
            Thread accept = new Thread(delegate() { AcceptLoop(first, pipeName, descriptor); });
            accept.IsBackground = true;
            accept.Start();
            while (true)
            {
                int type;
                byte[] payload = ReadFrame(out type);
                if (payload == null) Environment.Exit(0);
                if (type == READ)
                {
                    Connection connection = FindConnection(ReadId(payload));
                    if (connection != null) connection.GrantRead();
                }
                else if (type == DATA)
                {
                    int id;
                    byte[] data = ReadData(payload, out id);
                    Connection connection = FindConnection(id);
                    if (connection != null) connection.Enqueue(data);
                }
                else if (type == CLOSE)
                {
                    Connection connection = FindConnection(ReadId(payload));
                    if (connection != null) connection.Close(false);
                }
                else if (type == SHUTDOWN)
                {
                    bool exit;
                    lock (stateLock) { stopping = true; exit = connections.Count == 0; }
                    if (exit) Environment.Exit(0);
                }
                else throw new InvalidOperationException("unexpected helper frame");
            }
        }

        private static int RunConnect(string pipeName)
        {
            serverMode = false;
            string fullName = @"\\.\pipe\" + pipeName;
            IntPtr rawHandle = InvalidHandle;
            for (int attempt = 0; attempt < 20; attempt++)
            {
                rawHandle = CreateFileW(fullName, GENERIC_READ | GENERIC_WRITE, 0, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
                if (rawHandle != InvalidHandle) break;
                int error = Marshal.GetLastWin32Error();
                if (error == 2 || error == 3) { WriteError(1, "Device MCP daemon named pipe was not found"); return 1; }
                if (error == 5) { WriteError(3, "Device MCP named pipe denied access; another user may own the endpoint"); return 1; }
                if (error == 231 && attempt < 19) { WaitNamedPipeW(fullName, 100); continue; }
                if (error == 231) { WriteError(1, "Device MCP daemon named pipe is busy"); return 1; }
                WriteError(0, "could not open Device MCP named pipe (Win32 error " + error + ")");
                return 1;
            }
            if (rawHandle == InvalidHandle || rawHandle == IntPtr.Zero) { WriteError(1, "Device MCP daemon named pipe is unavailable"); return 1; }
            string verification = VerifyServerUser(rawHandle);
            if (verification != null) { CloseHandle(rawHandle); WriteError(3, verification); return 1; }
            Connection connection = new Connection(0, new ClientChannel(rawHandle));
            lock (stateLock) { connections[0] = connection; }
            WriteFrame(READY, new byte[0]);
            connection.Start();
            while (true)
            {
                int type;
                byte[] payload = ReadFrame(out type);
                if (payload == null) Environment.Exit(0);
                if (type == READ)
                {
                    Connection found = FindConnection(ReadId(payload));
                    if (found != null) found.GrantRead();
                }
                else if (type == DATA)
                {
                    int id;
                    byte[] data = ReadData(payload, out id);
                    Connection found = FindConnection(id);
                    if (found != null) found.Enqueue(data);
                }
                else if (type == CLOSE || type == SHUTDOWN) Environment.Exit(0);
                else throw new InvalidOperationException("unexpected helper frame");
            }
        }

        private static void AcceptLoop(NamedPipeServerStream pending, string pipeName, IntPtr descriptor)
        {
            try
            {
                while (true)
                {
                    try { pending.WaitForConnection(); }
                    catch (Exception)
                    {
                        pending.Dispose();
                        if (!stopping) WriteError(3, "Device MCP named pipe accept failed");
                        Environment.Exit(1);
                    }
                    if (stopping) { pending.Dispose(); return; }
                    NamedPipeServerStream client = pending;
                    pending = null;
                    int id = 0;
                    Connection connection = null;
                    lock (stateLock)
                    {
                        if (!stopping && connections.Count < MAX_CLIENTS)
                        {
                            id = nextId++;
                            connection = new Connection(id, new ServerChannel(client));
                            connections[id] = connection;
                        }
                    }
                    if (connection == null) client.Dispose();
                    else { WriteId(OPEN, id); connection.Start(); }
                    if (stopping) return;
                    pending = CreateServerStream(pipeName, false, descriptor);
                    if (pending == null) { WriteError(3, "could not create Device MCP named pipe instance (Win32 error " + Marshal.GetLastWin32Error() + ")"); Environment.Exit(1); }
                }
            }
            catch (Exception error)
            {
                if (!stopping) { try { WriteError(3, "Device MCP named pipe accept failed: " + error.Message); } catch (Exception) { } }
                Environment.Exit(1);
            }
        }

        private static NamedPipeServerStream CreateServerStream(string pipeName, bool first, IntPtr descriptor)
        {
            SECURITY_ATTRIBUTES attributes = new SECURITY_ATTRIBUTES();
            attributes.nLength = (uint)Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
            attributes.lpSecurityDescriptor = descriptor;
            attributes.bInheritHandle = false;
            uint openMode = PIPE_ACCESS_DUPLEX | (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0);
            IntPtr handle = CreateNamedPipeW(@"\\.\pipe\" + pipeName, openMode, PIPE_REJECT_REMOTE_CLIENTS, MAX_CLIENTS + 1, 65536, 65536, 0, ref attributes);
            if (handle == InvalidHandle || handle == IntPtr.Zero) return null;
            return new NamedPipeServerStream(PipeDirection.InOut, false, false, new SafePipeHandle(handle, true));
        }

        private static Connection FindConnection(int id)
        {
            lock (stateLock) { Connection connection; return connections.TryGetValue(id, out connection) ? connection : null; }
        }

        private static IntPtr CreateSecurityDescriptor()
        {
            string sid = CurrentSid();
            IntPtr descriptor;
            uint size;
            if (!ConvertStringSecurityDescriptorToSecurityDescriptorW("O:" + sid + "D:P(A;;GA;;;" + sid + ")", 1, out descriptor, out size))
                throw new InvalidOperationException("could not build Device MCP named pipe security descriptor (Win32 error " + Marshal.GetLastWin32Error() + ")");
            return descriptor;
        }

        private static string CurrentSid()
        {
            using (WindowsIdentity identity = WindowsIdentity.GetCurrent())
            {
                if (identity == null || identity.User == null || String.IsNullOrEmpty(identity.User.Value)) throw new InvalidOperationException("could not determine current Windows user SID");
                return identity.User.Value;
            }
        }

        private static string BuildPipeName(string scope)
        {
            byte[] hash;
            using (SHA256 sha = SHA256.Create()) hash = sha.ComputeHash(Encoding.UTF8.GetBytes(CurrentSid() + "\0" + (String.IsNullOrEmpty(scope) ? "default" : scope)));
            StringBuilder builder = new StringBuilder("device-mcp-");
            for (int i = 0; i < 16; i++) builder.Append(hash[i].ToString("x2"));
            return builder.ToString();
        }

        private static string VerifyServerUser(IntPtr pipeHandle)
        {
            uint processId;
            if (!GetNamedPipeServerProcessId(pipeHandle, out processId) || processId == 0)
                return "could not verify Device MCP named pipe server process (Win32 error " + Marshal.GetLastWin32Error() + ")";
            IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
            if (process == IntPtr.Zero)
                return "could not open Device MCP named pipe server process for verification (Win32 error " + Marshal.GetLastWin32Error() + ")";
            IntPtr token = IntPtr.Zero, buffer = IntPtr.Zero, sidString = IntPtr.Zero;
            try
            {
                if (!OpenProcessToken(process, TOKEN_QUERY, out token))
                    return "could not open Device MCP named pipe server token (Win32 error " + Marshal.GetLastWin32Error() + ")";
                uint needed;
                if (!GetTokenInformation(token, TOKEN_USER_CLASS, IntPtr.Zero, 0, out needed) && needed == 0)
                    return "could not query Device MCP named pipe server token (Win32 error " + Marshal.GetLastWin32Error() + ")";
                buffer = Marshal.AllocHGlobal((int)needed);
                if (!GetTokenInformation(token, TOKEN_USER_CLASS, buffer, needed, out needed))
                    return "could not query Device MCP named pipe server token (Win32 error " + Marshal.GetLastWin32Error() + ")";
                if (!ConvertSidToStringSidW(Marshal.ReadIntPtr(buffer), out sidString))
                    return "could not read Device MCP named pipe server SID (Win32 error " + Marshal.GetLastWin32Error() + ")";
                if (!String.Equals(Marshal.PtrToStringUni(sidString), CurrentSid(), StringComparison.OrdinalIgnoreCase))
                    return "Device MCP named pipe server is not owned by the current user";
                return null;
            }
            finally
            {
                if (sidString != IntPtr.Zero) LocalFree(sidString);
                if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
                if (token != IntPtr.Zero) CloseHandle(token);
                CloseHandle(process);
            }
        }

        private static int ReadId(byte[] payload)
        {
            if (payload.Length != 4) throw new InvalidOperationException("invalid helper frame");
            return ReadU32(payload, 0);
        }

        private static byte[] ReadData(byte[] payload, out int id)
        {
            if (payload.Length < 4) throw new InvalidOperationException("invalid helper frame");
            id = ReadU32(payload, 0);
            byte[] data = new byte[payload.Length - 4];
            Buffer.BlockCopy(payload, 4, data, 0, data.Length);
            return data;
        }

        private static byte[] ReadFrame(out int type)
        {
            type = 0;
            byte[] header = new byte[5];
            if (!ReadExact(header, 5)) return null;
            type = header[0];
            int length = ReadU32(header, 1);
            if (length < 0 || length > MAX_FRAME) throw new InvalidOperationException("invalid helper frame length");
            byte[] payload = new byte[length];
            if (length > 0 && !ReadExact(payload, length)) return null;
            return payload;
        }

        private static bool ReadExact(byte[] buffer, int count)
        {
            int offset = 0;
            while (offset < count)
            {
                int read;
                try { read = input.Read(buffer, offset, count - offset); } catch (Exception) { return false; }
                if (read <= 0) return false;
                offset += read;
            }
            return true;
        }

        private static void WriteFrame(int type, byte[] payload)
        {
            byte[] frame = new byte[5 + payload.Length];
            frame[0] = (byte)type;
            WriteU32(frame, 1, payload.Length);
            Buffer.BlockCopy(payload, 0, frame, 5, payload.Length);
            WriteRaw(frame);
        }

        private static void WriteId(int type, int id)
        {
            byte[] frame = new byte[9];
            frame[0] = (byte)type;
            WriteU32(frame, 1, 4);
            WriteU32(frame, 5, id);
            WriteRaw(frame);
        }

        private static void WriteData(int id, byte[] data)
        {
            byte[] frame = new byte[9 + data.Length];
            frame[0] = DATA;
            WriteU32(frame, 1, 4 + data.Length);
            WriteU32(frame, 5, id);
            Buffer.BlockCopy(data, 0, frame, 9, data.Length);
            WriteRaw(frame);
        }

        private static void WriteError(int code, string message)
        {
            byte[] text = Encoding.UTF8.GetBytes(message ?? "");
            byte[] frame = new byte[9 + text.Length];
            frame[0] = ERROR;
            WriteU32(frame, 1, 4 + text.Length);
            WriteU32(frame, 5, code);
            Buffer.BlockCopy(text, 0, frame, 9, text.Length);
            WriteRaw(frame);
        }

        private static void WriteRaw(byte[] frame)
        {
            lock (outputLock)
            {
                try { output.Write(frame, 0, frame.Length); output.Flush(); } catch (Exception) { Environment.Exit(0); }
            }
        }

        private static int ReadU32(byte[] buffer, int offset)
        {
            return (int)((uint)buffer[offset] | ((uint)buffer[offset + 1] << 8) | ((uint)buffer[offset + 2] << 16) | ((uint)buffer[offset + 3] << 24));
        }

        private static void WriteU32(byte[] buffer, int offset, int value)
        {
            uint number = (uint)value;
            buffer[offset] = (byte)(number & 0xFF);
            buffer[offset + 1] = (byte)((number >> 8) & 0xFF);
            buffer[offset + 2] = (byte)((number >> 16) & 0xFF);
            buffer[offset + 3] = (byte)((number >> 24) & 0xFF);
        }
    }
}
`;
