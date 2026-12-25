import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

export const RUN_ID_ENV = "AGENT_FLEET_RUN_ID";

export interface RunProcess {
  pid: number;
  runId: string;
}

export interface EndedRunProcesses {
  isConfirmed: boolean;
  ended: RunProcess[];
  remaining: RunProcess[];
}

export type RunProcessEnder = (runIds: readonly string[]) => Promise<EndedRunProcesses>;

const SCANNED_IDS_ENV = "AGENT_FLEET_SCANNED_RUN_IDS";
const SPARED_PID_ENV = "AGENT_FLEET_SPARED_PID";
const END_TIMEOUT_MS = 10_000;
const SCAN_TIMEOUT_MS = 45_000;
const RESCAN_MS = 200;
const SCAN_COMPLETE = "scan-complete";
const NOT_CHECKED: EndedRunProcesses = { isConfirmed: false, ended: [], remaining: [] };
const REPORT_LINE = /^(ended|remaining) (\d+) (\S+)$/;

const WINDOWS_SCAN = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class RunProcesses {
  const uint QueryReadTerminateSynchronize = 0x00100411;
  const int EnvironmentLimit = 4194304;
  [StructLayout(LayoutKind.Sequential)]
  struct BasicInformation { public IntPtr ExitStatus; public IntPtr Peb; public IntPtr Affinity; public IntPtr Priority; public IntPtr Id; public IntPtr ParentId; }
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr handle, uint code);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr handle, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr handle, int kind, ref BasicInformation information, int size, out int needed);
  static byte[] Read(IntPtr handle, long address, int size) {
    byte[] buffer = new byte[size];
    IntPtr read;
    if (!ReadProcessMemory(handle, new IntPtr(address), buffer, new IntPtr(size), out read) || read.ToInt64() != size) return null;
    return buffer;
  }
  static string EnvironmentOf(IntPtr handle) {
    BasicInformation information = new BasicInformation();
    int needed;
    if (NtQueryInformationProcess(handle, 0, ref information, Marshal.SizeOf(information), out needed) != 0 || information.Peb == IntPtr.Zero) return null;
    byte[] parameters = Read(handle, information.Peb.ToInt64() + 0x20, 8);
    if (parameters == null) return null;
    long start = BitConverter.ToInt64(parameters, 0);
    byte[] address = Read(handle, start + 0x80, 8);
    byte[] size = Read(handle, start + 0x3F0, 8);
    if (address == null || size == null) return null;
    long length = BitConverter.ToInt64(size, 0);
    if (length <= 0 || length > EnvironmentLimit) return null;
    byte[] block = Read(handle, BitConverter.ToInt64(address, 0), (int)length);
    return block == null ? null : "\\0" + Encoding.Unicode.GetString(block) + "\\0";
  }
  static string RunOf(string environment, string[] ids) {
    if (environment == null) return null;
    foreach (string id in ids) if (environment.IndexOf("\\0${RUN_ID_ENV}=" + id + "\\0", StringComparison.Ordinal) >= 0) return id;
    return null;
  }
  static List<string> EndPass(string[] ids, int spared, Dictionary<string, bool> ended) {
    List<string> found = new List<string>();
    int own = Process.GetCurrentProcess().Id;
    foreach (Process process in Process.GetProcesses()) {
      int id = process.Id;
      process.Dispose();
      if (id == own || id == spared) continue;
      IntPtr handle = OpenProcess(QueryReadTerminateSynchronize, false, id);
      if (handle == IntPtr.Zero) continue;
      try {
        if (WaitForSingleObject(handle, 0) == 0) continue;
        string run = RunOf(EnvironmentOf(handle), ids);
        if (run == null) continue;
        string line = id + " " + run;
        found.Add(line);
        TerminateProcess(handle, 1);
        if (WaitForSingleObject(handle, 2000) == 0) ended[line] = true;
      } finally { CloseHandle(handle); }
    }
    return found;
  }
  public static void End(string[] ids, int spared, int timeout) {
    Dictionary<string, bool> ended = new Dictionary<string, bool>();
    Stopwatch watch = Stopwatch.StartNew();
    List<string> found = EndPass(ids, spared, ended);
    while (found.Count > 0 && watch.ElapsedMilliseconds < timeout) {
      Thread.Sleep(${RESCAN_MS});
      found = EndPass(ids, spared, ended);
    }
    foreach (string line in ended.Keys) Console.WriteLine("ended " + line);
    foreach (string line in found) if (!ended.ContainsKey(line)) Console.WriteLine("remaining " + line);
    Console.WriteLine("${SCAN_COMPLETE}");
  }
}
'@
[RunProcesses]::End($env:${SCANNED_IDS_ENV}.Split(' '), [int]$env:${SPARED_PID_ENV}, ${END_TIMEOUT_MS})
`;

export function readScanReport(output: string): EndedRunProcesses {
  const lines = output.split(/\r?\n/).map((line) => line.trim());
  if (!lines.includes(SCAN_COMPLETE)) return NOT_CHECKED;
  const processesOf = (outcome: string) =>
    lines.flatMap((line) => {
      const [, kind, pid, runId] = REPORT_LINE.exec(line) ?? [];
      return kind === outcome && pid && runId ? [{ pid: Number(pid), runId }] : [];
    });
  const remaining = processesOf("remaining");
  return { isConfirmed: remaining.length === 0, ended: processesOf("ended"), remaining };
}

function endOnWindows(runIds: readonly string[]): Promise<EndedRunProcesses> {
  const encoded = Buffer.from(WINDOWS_SCAN, "utf16le").toString("base64");
  const env = { ...process.env, [SCANNED_IDS_ENV]: runIds.join(" "), [SPARED_PID_ENV]: String(process.pid) };
  return new Promise((resolve) => {
    execFile("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { env, windowsHide: true, timeout: SCAN_TIMEOUT_MS }, (error, stdout) => resolve(error ? NOT_CHECKED : readScanReport(String(stdout))));
  });
}

async function findOnLinux(runIds: readonly string[]): Promise<RunProcess[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name)).map(Number);
  const found: RunProcess[] = [];
  for (const pid of pids) {
    if (pid === process.pid) continue;
    const environment = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "");
    const runId = runIds.find((id) => `\0${environment}\0`.includes(`\0${RUN_ID_ENV}=${id}\0`));
    if (runId) found.push({ pid, runId });
  }
  return found;
}

function killNow(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ESRCH" || error.code === "EPERM")) return;
    throw error;
  }
}

async function endOnLinux(runIds: readonly string[]): Promise<EndedRunProcesses> {
  const seen = new Map<number, RunProcess>();
  const deadline = Date.now() + END_TIMEOUT_MS;
  let found = await findOnLinux(runIds);
  while (found.length > 0 && Date.now() < deadline) {
    for (const process_ of found) {
      seen.set(process_.pid, process_);
      killNow(process_.pid);
    }
    await new Promise((done) => setTimeout(done, RESCAN_MS));
    found = await findOnLinux(runIds);
  }
  const remainingPids = new Set(found.map(({ pid }) => pid));
  return { isConfirmed: found.length === 0, ended: [...seen.values()].filter(({ pid }) => !remainingPids.has(pid)), remaining: found };
}

export async function endRunProcesses(runIds: readonly string[]): Promise<EndedRunProcesses> {
  if (runIds.length === 0) return { isConfirmed: true, ended: [], remaining: [] };
  if (process.platform === "win32") return endOnWindows(runIds);
  if (process.platform === "linux") return endOnLinux(runIds);
  return NOT_CHECKED;
}
