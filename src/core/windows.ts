import { spawnSync } from 'child_process';
import * as path from 'path';

/**
 * Windows system programs, started by absolute path. A bare name such as `powershell.exe` is looked up in the current
 * folder before the PATH on Windows, so a file of that name in a cloned project would run instead — as the user, and
 * with whatever the real program was about to be given.
 */
export function systemRoot(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? '';
  return /^[A-Za-z]:\\[^"<>|?*\r\n]*$/.test(root) ? root : 'C:\\Windows';
}

export type SystemProgram = 'powershell' | 'tasklist' | 'taskkill';

export function systemProgram(name: SystemProgram, env: NodeJS.ProcessEnv = process.env): string {
  const system32 = path.win32.join(systemRoot(env), 'System32');
  if (name === 'powershell') return path.win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return path.win32.join(system32, `${name}.exe`);
}

/**
 * Arguments that run a fixed PowerShell script. The script travels as `-EncodedCommand` and must not contain a
 * value: Windows records script text (script-block logging), so anything secret goes to the script's standard input
 * instead, where the script reads it with `[Console]::In.ReadToEnd()`.
 */
export function powerShellArgs(constantScript: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(constantScript, 'utf16le').toString('base64')];
}

const PROCESS_PATH = `
$ErrorActionPreference = 'Stop'
try { [Console]::Out.Write('2OOLKIT-PATH:' + (Get-Process -Id ([int][Console]::In.ReadToEnd().Trim())).Path) } catch { exit 3 }
`;

/** The executable a process id runs, or `undefined` when there is no such process (or it cannot be looked at). */
export function windowsProcessPath(pid: number): string | undefined {
  const r = spawnSync(systemProgram('powershell'), powerShellArgs(PROCESS_PATH), { input: `${pid}\n`, encoding: 'utf8', timeout: 15_000, windowsHide: true });
  const found = /2OOLKIT-PATH:(.+)/.exec(r.stdout ?? '')?.[1]?.trim();
  return r.status === 0 && found ? found : undefined;
}
