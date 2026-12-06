import { describe, expect, it } from 'vitest';
import { powerShellArgs, systemProgram, systemRoot, windowsProcessPath } from '../windows';

/** Windows system programs are started by absolute path, and no value ever becomes PowerShell script text. */
describe('Windows system programs', () => {
  it('are named by their absolute path under the system folder, never by a bare name', () => {
    const env = { SystemRoot: 'D:\\Windows' };
    expect(systemProgram('powershell', env)).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(systemProgram('tasklist', env)).toBe('D:\\Windows\\System32\\tasklist.exe');
    expect(systemProgram('taskkill', env)).toBe('D:\\Windows\\System32\\taskkill.exe');
    expect(systemRoot({ windir: 'C:\\WINDOWS' })).toBe('C:\\WINDOWS');
  });

  it('fall back to C:\\Windows when the environment gives nothing usable', () => {
    for (const env of [{}, { SystemRoot: '' }, { SystemRoot: 'relative\\path' }, { SystemRoot: '\\\\server\\share' }, { SystemRoot: 'C:\\Win"dows' }]) {
      expect(systemRoot(env), JSON.stringify(env)).toBe('C:\\Windows');
    }
  });

  it('a script is passed encoded and whole: nothing of it is left for a shell to split', () => {
    const script = "Write-Output 'a b' ; \"quoted\" | % { $_ }";
    const args = powerShellArgs(script);
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    expect(Buffer.from(args[3], 'base64').toString('utf16le')).toBe(script);
    expect(args[3]).toMatch(/^[A-Za-z0-9+/=]+$/);
  });

  it.runIf(process.platform === 'win32')('finds the executable of a running process, and nothing for a process id nobody has', () => {
    expect(windowsProcessPath(process.pid)?.toLowerCase()).toBe(process.execPath.toLowerCase());
    expect(windowsProcessPath(2_000_000_000)).toBeUndefined();
  }, 60_000);
});
