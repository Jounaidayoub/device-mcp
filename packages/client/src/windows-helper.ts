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
        private const int READY = 1, OPEN = 2, DATA = 3, CLOSE = 4, READ = 5, ERROR = 6, SHUTDOWN = 7, DRAIN = 8;
        private const int CHUNK = 16 * 1024, MAX_FRAME = 64 * 1024, MAX_CLIENTS = 32, MAX_QUEUE = 1024 * 1024;
        private const uint PIPE_ACCESS_DUPLEX = 3, FILE_FLAG_FIRST_PIPE_INSTANCE = 0x80000, PIPE_REJECT_REMOTE_CLIENTS = 8, FILE_FLAG_OVERLAPPED = 0x40000000;
        private const uint GENERIC_READ = 0x80000000, GENERIC_WRITE = 0x40000000, OPEN_EXISTING = 3;
        private const uint SECURITY_IDENTIFICATION = 0x00110000, MUTEX_ALL_ACCESS = 0x1F0001;
        private const uint OWNER_SECURITY_INFORMATION = 1, SE_FILE_OBJECT = 1, THREAD_TERMINATE = 1;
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
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateMutexExW(ref SECURITY_ATTRIBUTES attributes, string name, uint flags, uint desiredAccess);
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
        private static extern uint GetSecurityInfo(IntPtr handle, uint objectType, uint securityInfo, out IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl, out IntPtr descriptor);

        private abstract class Channel : IDisposable
        {
            private readonly PipeStream stream;
            private readonly CancellationTokenSource cancellation = new CancellationTokenSource();
            protected Channel(PipeStream stream) { this.stream = stream; }
            public int Read(byte[] buffer) { return stream.ReadAsync(buffer, 0, buffer.Length, cancellation.Token).GetAwaiter().GetResult(); }
            public void Write(byte[] data) { stream.WriteAsync(data, 0, data.Length, cancellation.Token).GetAwaiter().GetResult(); }
            public void Cancel() { cancellation.Cancel(); }
            public virtual void Disconnect() { }
            public virtual void Drain() { }
            public void Dispose() { stream.Dispose(); cancellation.Dispose(); }
        }

        private sealed class ServerChannel : Channel
        {
            private readonly NamedPipeServerStream stream;
            public ServerChannel(NamedPipeServerStream stream) : base(stream) { this.stream = stream; }
            public override void Disconnect() { stream.Disconnect(); }
            public override void Drain() { stream.WaitForPipeDrain(); }
        }

        private sealed class ClientChannel : Channel
        {
            public ClientChannel(IntPtr rawHandle) : base(new NamedPipeClientStream(PipeDirection.InOut, true, true, new SafePipeHandle(rawHandle, true))) { }
        }

        private sealed class Connection
        {
            private readonly int id;
            private readonly Channel channel;
            private readonly object sync = new object();
            private readonly Queue<byte[]> queue = new Queue<byte[]>();
            private int queued, credits, threads = 2;
            private bool closing, draining;
            private IntPtr readerThread, writerThread;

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
                    if (closing || draining || data.Length == 0) return;
                    if (queued + data.Length > MAX_QUEUE) overflow = true;
                    else { queue.Enqueue(data); queued += data.Length; Monitor.PulseAll(sync); }
                }
                if (overflow) Close(true);
            }

            public void Drain()
            {
                lock (sync) { draining = true; Monitor.PulseAll(sync); }
            }

            public void Close(bool notifyParent)
            {
                lock (sync)
                {
                    if (closing) return;
                    closing = true;
                    queue.Clear();
                    queued = 0;
                    if (readerThread != IntPtr.Zero) CancelSynchronousIo(readerThread);
                    if (writerThread != IntPtr.Zero) CancelSynchronousIo(writerThread);
                    Monitor.PulseAll(sync);
                }
                try { channel.Cancel(); } catch (Exception) { }
                try { channel.Disconnect(); } catch (Exception) { }
                if (notifyParent) WriteId(CLOSE, id);
            }

            private void ReaderLoop()
            {
                lock (sync) { readerThread = OpenThread(THREAD_TERMINATE, false, GetCurrentThreadId()); }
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
                lock (sync) { writerThread = OpenThread(THREAD_TERMINATE, false, GetCurrentThreadId()); }
                try
                {
                    while (true)
                    {
                        byte[] data;
                        lock (sync)
                        {
                            while (!closing && !draining && queue.Count == 0) Monitor.Wait(sync);
                            if (closing) break;
                            if (queue.Count == 0) break;
                            data = queue.Dequeue();
                            queued -= data.Length;
                            Monitor.PulseAll(sync);
                        }
                        try { channel.Write(data); } catch (Exception) { break; }
                    }
                    bool flush;
                    lock (sync) { flush = draining && !closing; }
                    if (flush) channel.Drain();
                }
                catch (Exception) { }
                Finish(true);
            }

            private void Finish(bool notifyParent)
            {
                Close(notifyParent);
                bool done;
                lock (sync) { threads--; done = threads == 0; }
                if (!done) return;
                if (readerThread != IntPtr.Zero) CloseHandle(readerThread);
                if (writerThread != IntPtr.Zero) CloseHandle(writerThread);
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
            SECURITY_ATTRIBUTES attributes = SecurityAttributes(descriptor);
            IntPtr mutex = CreateMutexExW(ref attributes, @"Global\" + pipeName, 1, MUTEX_ALL_ACCESS);
            int lockError = Marshal.GetLastWin32Error();
            if (mutex == IntPtr.Zero)
            {
                WriteError(3, "could not acquire Device MCP daemon mutex (Win32 error " + lockError + ")");
                return 1;
            }
            if (lockError == 183)
            {
                CloseHandle(mutex);
                WriteError(2, "Device MCP daemon is already running");
                return 1;
            }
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
                else if (type == DRAIN)
                {
                    Connection connection = FindConnection(ReadId(payload));
                    if (connection != null) connection.Drain();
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
                rawHandle = CreateFileW(fullName, GENERIC_READ | GENERIC_WRITE, 0, IntPtr.Zero, OPEN_EXISTING, SECURITY_IDENTIFICATION | FILE_FLAG_OVERLAPPED, IntPtr.Zero);
                if (rawHandle != InvalidHandle) break;
                int error = Marshal.GetLastWin32Error();
                if (error == 2 || error == 3) { WriteError(1, "Device MCP daemon named pipe was not found"); return 1; }
                if (error == 5) { WriteError(3, "Device MCP named pipe denied access; another user may own the endpoint"); return 1; }
                if (error == 231 && attempt < 19) { WaitNamedPipeW(fullName, 100); continue; }
                if (error == 231) { WriteError(3, "Device MCP daemon named pipe is busy; retry shortly"); return 1; }
                WriteError(0, "could not open Device MCP named pipe (Win32 error " + error + ")");
                return 1;
            }
            if (rawHandle == InvalidHandle || rawHandle == IntPtr.Zero) { WriteError(1, "Device MCP daemon named pipe is unavailable"); return 1; }
            string verification = VerifyPipeOwner(rawHandle);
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
                    catch (IOException)
                    {
                        pending.Dispose();
                        if (stopping) return;
                        Thread.Sleep(20);
                        pending = CreateServerStream(pipeName, false, descriptor);
                        if (pending != null) continue;
                        throw;
                    }
                    catch (Exception)
                    {
                        pending.Dispose();
                        if (stopping) return;
                        WriteError(3, "Device MCP named pipe accept failed");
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
                if (stopping) return;
                try { WriteError(3, "Device MCP named pipe accept failed: " + error.Message); } catch (Exception) { }
                Environment.Exit(1);
            }
        }

        private static NamedPipeServerStream CreateServerStream(string pipeName, bool first, IntPtr descriptor)
        {
            SECURITY_ATTRIBUTES attributes = SecurityAttributes(descriptor);
            uint openMode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0);
            IntPtr handle = CreateNamedPipeW(@"\\.\pipe\" + pipeName, openMode, PIPE_REJECT_REMOTE_CLIENTS, MAX_CLIENTS + 1, 65536, 65536, 0, ref attributes);
            if (handle == InvalidHandle || handle == IntPtr.Zero) return null;
            string verification = VerifyPipeOwner(handle);
            if (verification != null)
            {
                CloseHandle(handle);
                throw new InvalidOperationException(verification);
            }
            return new NamedPipeServerStream(PipeDirection.InOut, true, false, new SafePipeHandle(handle, true));
        }

        private static SECURITY_ATTRIBUTES SecurityAttributes(IntPtr descriptor)
        {
            SECURITY_ATTRIBUTES attributes = new SECURITY_ATTRIBUTES();
            attributes.nLength = (uint)Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
            attributes.lpSecurityDescriptor = descriptor;
            attributes.bInheritHandle = false;
            return attributes;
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

        private static string VerifyPipeOwner(IntPtr pipeHandle)
        {
            IntPtr owner;
            IntPtr descriptor;
            uint error = GetSecurityInfo(pipeHandle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION, out owner, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out descriptor);
            if (error != 0) return "could not verify Device MCP named pipe owner (Win32 error " + error + ")";
            try
            {
                if (owner == IntPtr.Zero || !String.Equals(new SecurityIdentifier(owner).Value, CurrentSid(), StringComparison.OrdinalIgnoreCase))
                    return "Device MCP named pipe server is not owned by the current user";
                return null;
            }
            finally { if (descriptor != IntPtr.Zero) LocalFree(descriptor); }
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
