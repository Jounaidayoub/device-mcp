import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

const executableName = "device-mcp.exe";
const wasmName = "photon_rs_bg.wasm";

export function windowsInstallPath(): string {
  const localAppData = process.env.LOCALAPPDATA?.trim() || join(homedir(), "AppData", "Local");
  if (!isAbsolute(localAppData)) throw new Error("Windows LocalAppData must be an absolute path");
  return join(localAppData, "Programs", "device-mcp", executableName);
}

async function fileInfo(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function isInstalledWindowsBinary(executable: string, installed: string): Promise<boolean> {
  if (!(await fileInfo(installed))?.isFile()) return false;
  const [sourcePath, installedPath] = await Promise.all([realpath(executable), realpath(installed)]);
  return sourcePath.toLowerCase() === installedPath.toLowerCase();
}

export async function requireWindowsCompanion(executable: string): Promise<void> {
  if (!(await fileInfo(join(dirname(executable), wasmName)))?.isFile()) {
    throw new Error(`Missing ${wasmName}. Extract all files from the Device MCP ZIP into the same folder and try again.`);
  }
}

export async function installWindowsBinary(source: string, destination: string): Promise<void> {
  const directory = dirname(destination);
  if (await fileInfo(directory)) {
    throw new Error(`The Device MCP install folder already exists at ${directory}. Open the installed executable, or use the PowerShell installer to repair or update it.`);
  }
  const parent = dirname(directory);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, "device-mcp-install-"));
  try {
    await copyFile(source, join(staging, executableName), constants.COPYFILE_EXCL);
    await copyFile(join(dirname(source), wasmName), join(staging, wasmName), constants.COPYFILE_EXCL);
    await rename(staging, directory);
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    throw new Error(`Could not install Device MCP at ${directory}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function launchInstalledWindowsBinary(executable: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], { cwd: homedir(), stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}
