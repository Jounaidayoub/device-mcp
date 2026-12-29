import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, lstat, mkdir, mkdtemp, readFile, readlink, rename, rm, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, posix, resolve, win32 } from "node:path";
import { lockUnixAutostart } from "@device-mcp/client";
import { z } from "zod";

export interface AutostartSetup {
  command: string;
  args: string[];
  configDir: string;
  cwd: string;
}

const SYSTEMD_UNIT = "device-mcp-daemon.service";
const LAUNCH_AGENT_LABEL = "com.device-mcp.daemon";
const WINDOWS_TASK_PREFIX = "DeviceMCP Daemon";
const SERVICE_DESCRIPTION = "Device MCP daemon at sign-in";
const WINDOWS_LEGACY_RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const WINDOWS_LEGACY_RUN_VALUE = "device-mcp";
const WINDOWS_SETTINGS_FILE = "login-settings.json";
const AUTOSTART_PREFERENCE_FILE = "autostart-preference";

export type AutostartAction = "default" | "enable" | "disable" | "disable-keep-preference" | "skip";

const SOURCE_ENV_KEYS = [
  "DEVICE_MCP_RUNTIME_DIR",
  "DEVICE_MCP_MAX_INLINE_OUTPUT_BYTES",
  "DEVICE_MCP_SPILL_DIR",
  "DEVICE_MCP_PING_INTERVAL_MS",
  "DEVICE_MCP_PONG_TIMEOUT_MS",
  "GATEWAY_SOCKET_STALE_THRESHOLD_MS",
] as const;

const ALLOWED_ENV_KEYS = new Set<string>([
  "PATH",
  "DEVICE_MCP_CONFIG_DIR",
  "DEVICE_MCP_CWD",
  ...SOURCE_ENV_KEYS,
]);

const loginSettingsObjectSchema = z.object({
  cwd: z.unknown(),
  env: z.unknown(),
}).passthrough();

const loginEnvironmentObjectSchema = z.record(z.string(), z.unknown());

interface LoginLaunch {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

interface RegistryValue {
  type: string;
  data: string;
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertNoControlCharacters(value: string, label: string): void {
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`autostart ${label} must not contain control characters`);
  }
}

function assertNonEmptyString(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`autostart ${label} must be a non-empty string`);
  }
  assertNoControlCharacters(value, label);
}

function validateSetup(setup: AutostartSetup, absolute: (pathValue: string) => boolean): void {
  assertNonEmptyString(setup.command, "command");
  if (!absolute(setup.command)) {
    throw new Error("autostart command must be an absolute path");
  }
  if (!Array.isArray(setup.args)) {
    throw new Error("autostart args must be an array of absolute paths");
  }
  for (const [index, arg] of setup.args.entries()) {
    assertNonEmptyString(arg, `args[${index}]`);
    if (!absolute(arg)) {
      throw new Error("autostart args must be absolute paths");
    }
  }
  assertNonEmptyString(setup.configDir, "configDir");
  if (!absolute(setup.configDir)) {
    throw new Error("autostart configDir must be an absolute path");
  }
  assertNonEmptyString(setup.cwd, "cwd");
  if (!absolute(setup.cwd)) {
    throw new Error("autostart cwd must be an absolute path");
  }
}

function readEnvironmentValue(key: string): string | undefined {
  const direct = process.env[key];
  if (direct !== undefined) return direct;
  if (process.platform !== "win32") return undefined;
  const match = Object.keys(process.env).find(
    (candidate) => candidate.toLowerCase() === key.toLowerCase(),
  );
  return match === undefined ? undefined : process.env[match];
}

function collectLoginEnv(setup: AutostartSetup): Record<string, string> {
  const env: Record<string, string> = {};
  const pathValue = readEnvironmentValue("PATH");
  if (pathValue !== undefined) {
    assertNoControlCharacters(pathValue, "environment PATH");
    env.PATH = pathValue;
  }
  for (const key of SOURCE_ENV_KEYS) {
    const value = readEnvironmentValue(key);
    if (value === undefined) continue;
    assertNoControlCharacters(value, `environment ${key}`);
    env[key] = value;
  }
  assertNoControlCharacters(setup.configDir, "configDir");
  assertNoControlCharacters(setup.cwd, "cwd");
  env.DEVICE_MCP_CONFIG_DIR = setup.configDir;
  env.DEVICE_MCP_CWD = setup.cwd;
  return env;
}

function sortedEntries(env: Record<string, string>): Array<[string, string]> {
  return Object.entries(env).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

function buildLoginLaunch(
  setup: AutostartSetup,
  env: Record<string, string>,
  settingsPath?: string,
): LoginLaunch {
  const args = [...setup.args, "daemon", "--login"];
  if (settingsPath !== undefined) {
    args.push("--settings", settingsPath);
  }
  return { command: setup.command, args, cwd: setup.cwd, env };
}

function runCommand(command: string, args: readonly string[], env = process.env): Promise<string> {
  return new Promise((resolveCommand, rejectCommand) => {
    execFile(
      command,
      [...args],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
        env,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolveCommand(stdout);
          return;
        }
        const detail = (stderr || stdout || error.message).trim();
        rejectCommand(new Error(`${command} failed: ${detail}`));
      },
    );
  });
}

function isPathAbsolute(pathModule: typeof posix | typeof win32, value: string): boolean {
  return pathModule === posix ? posix.isAbsolute(value) : /^(?:[A-Z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(value);
}

async function pathExists(pathValue: string): Promise<boolean> {
  try {
    await lstat(pathValue);
    return true;
  } catch (error) {
    if (isErrno(error, "ENOENT")) return false;
    throw error;
  }
}

async function readExistingFile(pathValue: string): Promise<Buffer | null> {
  try {
    const entry = await lstat(pathValue);
    if (!entry.isFile() || entry.size > 128 * 1024) {
      throw new Error(`${pathValue} is not a Device MCP configuration file`);
    }
    return await readFile(pathValue);
  } catch (error) {
    if (isErrno(error, "ENOENT")) return null;
    throw error;
  }
}

async function writeFileAtomic(
  pathValue: string,
  data: string | Buffer,
  mode: number,
): Promise<void> {
  const directory = dirname(pathValue);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const tempPath = join(
    directory,
    `.${basename(pathValue)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(tempPath, data, { mode, flag: "wx" });
    await rename(tempPath, pathValue);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function unlinkIfExists(pathValue: string): Promise<void> {
  try {
    await unlink(pathValue);
  } catch (error) {
    if (!isErrno(error, "ENOENT")) throw error;
  }
}

async function restoreFileState(
  pathValue: string,
  previous: Buffer | null,
  mode: number,
): Promise<void> {
  if (previous === null) {
    await unlinkIfExists(pathValue);
    return;
  }
  await writeFileAtomic(pathValue, previous, mode);
}

async function applyAutostart(
  action: AutostartAction,
  setup: AutostartSetup,
  configure: (enabled: boolean) => Promise<void>,
): Promise<boolean> {
  const preferencePath = join(setup.configDir, AUTOSTART_PREFERENCE_FILE);
  if (action === "default" && await pathExists(preferencePath)) return false;
  if (action === "disable" || action === "skip") {
    await writeFileAtomic(preferencePath, "disabled\n", 0o600);
  }
  if (action === "skip") return false;
  const enabled = action === "default" || action === "enable";
  if (enabled) {
    await access(setup.command, constants.X_OK);
    for (const arg of setup.args) await access(arg, constants.R_OK);
    const cwd = await lstat(setup.cwd);
    if (!cwd.isDirectory()) throw new Error("Autostart working directory must be a directory");
  }
  await configure(enabled);
  if (action === "enable") await writeFileAtomic(preferencePath, "enabled\n", 0o600);
  return true;
}

function systemdUnitDirectory(): string {
  const override = process.env.XDG_CONFIG_HOME?.trim();
  if (override && posix.isAbsolute(override)) return join(resolve(override), "systemd", "user");
  return join(homedir(), ".config", "systemd", "user");
}

function quoteSystemd(value: string, expandDollars: boolean): string {
  let quoted = "\"";
  for (const char of value) {
    if (char === "\\") {
      quoted += "\\\\";
    } else if (char === "\"") {
      quoted += "\\\"";
    } else if (char === "%") {
      quoted += "%%";
    } else if (expandDollars && char === "$") {
      quoted += "$$";
    } else {
      quoted += char;
    }
  }
  return `${quoted}"`;
}

function escapeSystemdSpecifiers(value: string): string {
  if (value.endsWith("\\") || value.trim() !== value) {
    throw new Error("systemd cannot represent this working directory");
  }
  return value.replace(/%/g, "%%");
}

function renderSystemdUnit(launch: LoginLaunch): string {
  const execArgs = [launch.command, ...launch.args]
    .map((arg) => quoteSystemd(arg, true))
    .join(" ");
  const environment = sortedEntries(launch.env).map(
    ([key, value]) => `Environment=${quoteSystemd(`${key}=${value}`, false)}`,
  );
  return [
    "[Unit]",
    `Description=${SERVICE_DESCRIPTION}`,
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${execArgs}`,
    `WorkingDirectory=${escapeSystemdSpecifiers(launch.cwd)}`,
    "Restart=no",
    ...environment,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

async function removeOwnedSymlink(linkPath: string, unitPath: string): Promise<void> {
  let stat;
  try {
    stat = await lstat(linkPath);
  } catch (error) {
    if (isErrno(error, "ENOENT")) return;
    throw error;
  }
  if (!stat.isSymbolicLink()) return;
  const target = await readlink(linkPath);
  const resolvedTarget = resolve(dirname(linkPath), target);
  if (resolvedTarget === unitPath) {
    await unlinkIfExists(linkPath);
  }
}

async function setLinuxAutostart(enabled: boolean, setup: AutostartSetup): Promise<void> {
  const unitDir = systemdUnitDirectory();
  const unitPath = join(unitDir, SYSTEMD_UNIT);
  const wantsLinkPath = join(unitDir, "default.target.wants", SYSTEMD_UNIT);
  const previous = await readExistingFile(unitPath);
  if (previous && !previous.toString().includes(`\nDescription=${SERVICE_DESCRIPTION}\n`)) {
    throw new Error(`${unitPath} is not a Device MCP service`);
  }

  if (enabled) {
    const env = collectLoginEnv(setup);
    const launch = buildLoginLaunch(setup, env);
    const content = renderSystemdUnit(launch);
    const previousLinkExists = await pathExists(wantsLinkPath);
    await writeFileAtomic(unitPath, content, 0o600);
    try {
      await runCommand("/usr/bin/systemctl", ["--user", "daemon-reload"]);
      await runCommand("/usr/bin/systemctl", ["--user", "enable", unitPath]);
    } catch (error) {
      try {
        await restoreFileState(unitPath, previous, 0o600);
        if (!previousLinkExists) await removeOwnedSymlink(wantsLinkPath, unitPath);
      } catch (rollback) {
        throw new AggregateError([error, rollback], `Could not restore ${unitPath}`, { cause: error });
      }
      await runCommand("/usr/bin/systemctl", ["--user", "daemon-reload"]).catch(() => {});
      throw error;
    }
    return;
  }

  const linkExists = await pathExists(wantsLinkPath);
  if (!previous && !linkExists) return;
  if (previous) {
    try {
      await runCommand("/usr/bin/systemctl", ["--user", "disable", unitPath]);
    } catch {}
  }
  await unlinkIfExists(unitPath);
  await removeOwnedSymlink(wantsLinkPath, unitPath);
  try {
    await runCommand("/usr/bin/systemctl", ["--user", "daemon-reload"]);
  } catch {}
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function renderLaunchAgentPlist(launch: LoginLaunch): string {
  const programArguments = [launch.command, ...launch.args]
    .map((arg) => `      <string>${escapeXml(arg)}</string>`)
    .join("\n");
  const environment = sortedEntries(launch.env)
    .map(
      ([key, value]) =>
        `      <key>${escapeXml(key)}</key>\n      <string>${escapeXml(value)}</string>`,
    )
    .join("\n");
  return [
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
    "<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">",
    "<plist version=\"1.0\">",
    "<dict>",
    "  <key>Label</key>",
    `  <string>${LAUNCH_AGENT_LABEL}</string>`,
    "  <key>ProcessType</key>",
    "  <string>Background</string>",
    "  <key>ProgramArguments</key>",
    "  <array>",
    programArguments,
    "  </array>",
    "  <key>WorkingDirectory</key>",
    `  <string>${escapeXml(launch.cwd)}</string>`,
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    environment,
    "  </dict>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

function launchAgentPath(): string {
  return join(homedir(), "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`);
}

async function setDarwinAutostart(enabled: boolean, setup: AutostartSetup): Promise<void> {
  const plistPath = launchAgentPath();
  const previous = await readExistingFile(plistPath);
  if (previous && !previous.toString().includes(`\n  <string>${LAUNCH_AGENT_LABEL}</string>\n`)) {
    throw new Error(`${plistPath} is not a Device MCP LaunchAgent`);
  }
  if (enabled) {
    const env = collectLoginEnv(setup);
    const launch = buildLoginLaunch(setup, env);
    const content = renderLaunchAgentPlist(launch);
    await mkdir(dirname(plistPath), { recursive: true, mode: 0o700 });
    await writeFileAtomic(plistPath, content, 0o600);
    return;
  }
  await unlinkIfExists(plistPath);
}

function windowsSettingsPath(setup: AutostartSetup): string {
  return win32.join(setup.configDir, WINDOWS_SETTINGS_FILE);
}

function quoteWindowsArgument(arg: string): string {
  if (arg.length === 0) return "\"\"";
  if (!/[\s"]/.test(arg)) return arg;
  let quoted = "\"";
  let backslashes = 0;
  for (const char of arg) {
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    if (char === "\"") {
      quoted += "\\".repeat(backslashes * 2 + 1);
      quoted += "\"";
      backslashes = 0;
      continue;
    }
    if (backslashes > 0) {
      quoted += "\\".repeat(backslashes);
      backslashes = 0;
    }
    quoted += char;
  }
  if (backslashes > 0) {
    quoted += "\\".repeat(backslashes * 2);
  }
  return `${quoted}"`;
}

function parseCurrentUserSid(output: string): string {
  const matches = output.match(/S-\d+(?:-\d+)+/g);
  const sid = matches?.[matches.length - 1];
  if (!sid) {
    throw new Error("could not determine the current Windows user SID");
  }
  return sid;
}

async function currentWindowsUserSid(): Promise<string> {
  const output = await runCommand(windowsSystemCommand("whoami.exe"), ["/user", "/fo", "csv", "/nh"]);
  return parseCurrentUserSid(output);
}

function windowsSystemCommand(name: string): string {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  if (!win32.isAbsolute(systemRoot)) throw new Error("Windows SystemRoot must be absolute");
  return win32.join(systemRoot, "System32", name);
}

function windowsPowerShell(script: string, variables: NodeJS.ProcessEnv = {}): Promise<string> {
  const source = `$ErrorActionPreference='Stop'\n[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n${script}`;
  return runCommand(windowsSystemCommand("WindowsPowerShell\\v1.0\\powershell.exe"), [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(source, "utf16le").toString("base64"),
  ], { ...process.env, ...variables });
}

async function lockWindowsAutostart(sid: string): Promise<() => void> {
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.SecurityIdentifier]::new($env:DEVICE_MCP_TASK_OWNER)
$security = [Security.AccessControl.MutexSecurity]::new()
$security.AddAccessRule([Security.AccessControl.MutexAccessRule]::new($identity, 'FullControl', 'Allow'))
$created = $false
$mutex = [Threading.Mutex]::new($false, "Global\DeviceMCP-Autostart-$identity", [ref]$created, $security)
try {
  $locked = $false
  try { $locked = $mutex.WaitOne(10000) }
  catch [Threading.AbandonedMutexException] { $locked = $true }
  if (-not $locked) { throw 'Another autostart command is running.' }
  try {
    [Console]::Out.WriteLine('locked')
    [Console]::Out.Flush()
    $null = [Console]::In.Read()
  } finally { $mutex.ReleaseMutex() }
} finally { $mutex.Dispose() }`;
  const child = spawn(windowsSystemCommand("WindowsPowerShell\\v1.0\\powershell.exe"), [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64"),
  ], {
    env: { ...process.env, DEVICE_MCP_TASK_OWNER: sid },
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  child.stdin.on("error", () => {});
  const locked = Promise.withResolvers<void>();
  const deadline = setTimeout(() => locked.reject(new Error("Could not lock Device MCP login settings")), 15_000);
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
    if (output.includes("locked")) locked.resolve();
    if (output.length > 128) locked.reject(new Error("Invalid Device MCP login lock response"));
  });
  child.on("error", locked.reject);
  child.on("exit", () => locked.reject(new Error("Could not lock Device MCP login settings")));
  try {
    await locked.promise;
    return () => child.stdin.end();
  } catch (error) {
    child.stdin.end();
    child.kill();
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

function renderWindowsTaskXml(
  launch: LoginLaunch,
  sid: string,
  taskName: string,
): string {
  const commandLine = launch.args.map(quoteWindowsArgument).join(" ");
  return [
    "<?xml version=\"1.0\" encoding=\"UTF-16\"?>",
    "<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">",
    "  <RegistrationInfo>",
    `    <Description>${SERVICE_DESCRIPTION}</Description>`,
    `    <URI>\\${escapeXml(taskName)}</URI>`,
    "  </RegistrationInfo>",
    "  <Triggers>",
    "    <LogonTrigger>",
    "      <Enabled>true</Enabled>",
    `      <UserId>${escapeXml(sid)}</UserId>`,
    "    </LogonTrigger>",
    "  </Triggers>",
    "  <Principals>",
    "    <Principal id=\"Author\">",
    `      <UserId>${escapeXml(sid)}</UserId>`,
    "      <LogonType>InteractiveToken</LogonType>",
    "      <RunLevel>LeastPrivilege</RunLevel>",
    "    </Principal>",
    "  </Principals>",
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <AllowHardTerminate>true</AllowHardTerminate>",
    "    <StartWhenAvailable>false</StartWhenAvailable>",
    "    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>",
    "    <IdleSettings>",
    "      <StopOnIdleEnd>false</StopOnIdleEnd>",
    "      <RestartOnIdle>false</RestartOnIdle>",
    "    </IdleSettings>",
    "    <AllowStartOnDemand>true</AllowStartOnDemand>",
    "    <Enabled>true</Enabled>",
    "    <Hidden>false</Hidden>",
    "    <RunOnlyIfIdle>false</RunOnlyIfIdle>",
    "    <WakeToRun>false</WakeToRun>",
    "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "    <Priority>7</Priority>",
    "  </Settings>",
    "  <Actions Context=\"Author\">",
    "    <Exec>",
    `      <Command>${escapeXml(launch.command)}</Command>`,
    `      <Arguments>${escapeXml(commandLine)}</Arguments>`,
    `      <WorkingDirectory>${escapeXml(launch.cwd)}</WorkingDirectory>`,
    "    </Exec>",
    "  </Actions>",
    "</Task>",
    "",
  ].join("\n");
}

function serializeLoginSettings(launch: LoginLaunch): string {
  return `${JSON.stringify({ cwd: launch.cwd, env: launch.env }, null, 2)}\n`;
}

async function writeLoginSettings(pathValue: string, launch: LoginLaunch): Promise<void> {
  await mkdir(dirname(pathValue), { recursive: true, mode: 0o700 });
  await writeFileAtomic(pathValue, serializeLoginSettings(launch), 0o600);
}

async function registerWindowsTask(xml: string, taskName: string): Promise<void> {
  const tempDir = await mkdtemp(join(tmpdir(), "device-mcp-autostart-"));
  const xmlPath = join(tempDir, "task.xml");
  try {
    const encoded = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(xml, "utf16le"),
    ]);
    await writeFile(xmlPath, encoded, { mode: 0o600 });
    await runCommand(windowsSystemCommand("schtasks.exe"), [
      "/Create",
      "/TN",
      taskName,
      "/XML",
      xmlPath,
      "/F",
    ]);
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function queryLegacyRunValue(): Promise<RegistryValue | undefined> {
  const output = await windowsPowerShell(String.raw`
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Run')
if ($null -eq $key) { return }
try {
  if ('device-mcp' -notin $key.GetValueNames()) { return }
  @{
    type = [string]$key.GetValueKind('device-mcp')
    data = [string]$key.GetValue('device-mcp', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  } | ConvertTo-Json -Compress
} finally { $key.Dispose() }`);
  return output.trim() ? JSON.parse(output) as RegistryValue : undefined;
}

function isOwnedLegacyRunValue(setup: AutostartSetup, value: RegistryValue): boolean {
  if (value.type !== "String" || setup.args.length !== 0) return false;
  const match = /^\s*(?:"([^"]+)"|([^"]+?))\s+run\s*$/i.exec(value.data);
  const executable = match?.[1] ?? match?.[2];
  return executable !== undefined && win32.normalize(executable).toLowerCase() === win32.normalize(setup.command).toLowerCase();
}

async function removeOwnedLegacyRun(
  setup: AutostartSetup,
  enabled = false,
): Promise<RegistryValue | undefined> {
  const current = await queryLegacyRunValue();
  if (!current) return undefined;
  if (!isOwnedLegacyRunValue(setup, current)) {
    if (enabled) throw new Error("Disable the existing Device MCP Run entry before enabling this installation");
    return undefined;
  }
  await runCommand(windowsSystemCommand("reg.exe"), [
    "delete",
    WINDOWS_LEGACY_RUN_KEY,
    "/v",
    WINDOWS_LEGACY_RUN_VALUE,
    "/f",
  ]);
  return current;
}

async function restoreLegacyRun(value: RegistryValue): Promise<void> {
  await runCommand(windowsSystemCommand("reg.exe"), [
    "add",
    WINDOWS_LEGACY_RUN_KEY,
    "/v",
    WINDOWS_LEGACY_RUN_VALUE,
    "/t",
    "REG_SZ",
    "/d",
    value.data,
    "/f",
  ]);
}

async function assertWindowsTaskOwnership(taskName: string, sid: string, remove: boolean): Promise<boolean> {
  const output = await windowsPowerShell(String.raw`
$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$root = $scheduler.GetFolder('\')
try { $task = $root.GetTask($env:DEVICE_MCP_TASK_QUERY) }
catch {
  $errorObject = $_.Exception
  while ($null -ne $errorObject) {
    if ($errorObject.HResult -eq -2147024894) { Write-Output 'missing'; return }
    $errorObject = $errorObject.InnerException
  }
  throw
}
$definition = $task.Definition
$owner = $definition.Principal.UserId
if ($owner -notlike 'S-1-*') {
  $account = [Security.Principal.NTAccount]::new($owner)
  $owner = $account.Translate([Security.Principal.SecurityIdentifier]).Value
}
if ($owner -ne $env:DEVICE_MCP_TASK_OWNER -or $definition.RegistrationInfo.Description -ne 'Device MCP daemon at sign-in') {
  throw 'The scheduled task does not belong to this Device MCP installation.'
}
if ($env:DEVICE_MCP_TASK_OPERATION -eq 'delete') {
  $root.DeleteTask($env:DEVICE_MCP_TASK_QUERY, 0)
}
Write-Output 'owned'`, {
    DEVICE_MCP_TASK_QUERY: taskName,
    DEVICE_MCP_TASK_OWNER: sid,
    DEVICE_MCP_TASK_OPERATION: remove ? "delete" : "check",
  });
  if (output.trim() === "missing") return false;
  if (output.trim() !== "owned") throw new Error("Could not confirm Device MCP Task Scheduler ownership");
  return true;
}

async function setWindowsAutostart(enabled: boolean, setup: AutostartSetup, sid: string): Promise<void> {
  const settingsPath = windowsSettingsPath(setup);
  if (!win32.isAbsolute(settingsPath)) {
    throw new Error("autostart Windows settings path must be absolute");
  }
  const taskName = `${WINDOWS_TASK_PREFIX} ${sid}`;

  if (enabled) {
    const env = collectLoginEnv(setup);
    const launch = buildLoginLaunch(setup, env, settingsPath);
    if (launch.command.length > 260 || launch.cwd.length > 260 ||
        launch.args.map(quoteWindowsArgument).join(" ").length > 260) {
      throw new Error("The Task Scheduler command or working directory is too long; use a shorter install or config path");
    }
    await assertWindowsTaskOwnership(taskName, sid, false);
    const xml = renderWindowsTaskXml(launch, sid, taskName);
    const previousSettings = await readExistingFile(settingsPath);
    await writeLoginSettings(settingsPath, launch);
    let legacyValue: RegistryValue | undefined;
    try {
      legacyValue = await removeOwnedLegacyRun(setup, true);
      await registerWindowsTask(xml, taskName);
    } catch (error) {
      const rollbackErrors: string[] = [];
      if (legacyValue !== undefined) {
        try {
          await restoreLegacyRun(legacyValue);
        } catch (rollbackError) {
          rollbackErrors.push(errorMessage(rollbackError));
        }
      }
      try {
        await restoreFileState(settingsPath, previousSettings, 0o600);
      } catch (rollbackError) {
        rollbackErrors.push(errorMessage(rollbackError));
      }
      if (rollbackErrors.length > 0) {
        throw new Error(
          `${errorMessage(error)}; rollback failed: ${rollbackErrors.join("; ")}`,
        );
      }
      throw error;
    }
    return;
  }

  await assertWindowsTaskOwnership(taskName, sid, true);
  await removeOwnedLegacyRun(setup);
  await unlinkIfExists(settingsPath);
}

export async function readLoginSettings(
  pathValue: string,
): Promise<{ cwd: string; env: NodeJS.ProcessEnv }> {
  let raw: string;
  try {
    raw = await readFile(pathValue, "utf8");
  } catch (error) {
    throw new Error(`${pathValue}: could not read login settings: ${errorMessage(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`${pathValue}: invalid login settings JSON: ${errorMessage(error)}`);
  }
  const settings = loginSettingsObjectSchema.safeParse(parsed);
  if (!settings.success) {
    throw new Error(`${pathValue}: login settings must be an object`);
  }
  const record = settings.data;
  if (typeof record.cwd !== "string" || record.cwd.length === 0) {
    throw new Error(`${pathValue}: login settings cwd must be a non-empty string`);
  }
  assertNoControlCharacters(record.cwd, "login settings cwd");
  if (!isPathAbsolute(win32, record.cwd)) {
    throw new Error(`${pathValue}: login settings cwd must be an absolute Windows path`);
  }
  const loginEnv = loginEnvironmentObjectSchema.safeParse(record.env);
  if (!loginEnv.success) {
    throw new Error(`${pathValue}: login settings env must be an object`);
  }
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(loginEnv.data)) {
    if (!ALLOWED_ENV_KEYS.has(key)) {
      throw new Error(`${pathValue}: unsupported login environment variable ${key}`);
    }
    if (typeof value !== "string") {
      throw new Error(`${pathValue}: login environment ${key} must be a string`);
    }
    assertNoControlCharacters(value, `login environment ${key}`);
    env[key] = value;
  }
  return { cwd: record.cwd, env };
}

export async function setAutostart(
  action: AutostartAction,
  setup: AutostartSetup,
): Promise<boolean> {
  if (process.platform === "linux" || process.platform === "darwin") {
    validateSetup(setup, (value) => isPathAbsolute(posix, value));
  } else if (process.platform === "win32") {
    validateSetup(setup, (value) => isPathAbsolute(win32, value));
  }
  if (process.platform === "linux" || process.platform === "darwin") {
    const release = await lockUnixAutostart();
    try {
      const configure = process.platform === "linux" ? setLinuxAutostart : setDarwinAutostart;
      return await applyAutostart(action, setup, (enabled) => configure(enabled, setup));
    } finally {
      await release();
    }
  }
  if (process.platform === "win32") {
    const sid = await currentWindowsUserSid();
    const release = await lockWindowsAutostart(sid);
    try {
      return await applyAutostart(action, setup, (enabled) => setWindowsAutostart(enabled, setup, sid));
    } finally {
      release();
    }
  }
  throw new Error(`autostart is not supported on ${process.platform}`);
}
