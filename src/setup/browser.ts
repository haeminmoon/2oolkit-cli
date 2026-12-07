import { spawn } from 'child_process';
import { powerShellArgs, systemProgram } from '../core/windows';

/** Opens an address in the default browser of this machine. Rejects when no browser could be started. */
export type BrowserOpener = (url: string) => Promise<void>;

/** Only what a local setup address consists of — nothing a shell or a script string could give another meaning to. */
const SAFE_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/(#[A-Za-z0-9_-]+)?$/;

/** Fixed script: the address is read from standard input, so it is in no command line and in no recorded script text. */
const OPEN_FROM_STDIN = "Start-Process ([Console]::In.ReadToEnd().Trim())";

function run(command: string, args: string[], stdin?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: [stdin === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'], windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${command} did not finish`));
    }, 15_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code}`));
    });
    if (stdin !== undefined) child.stdin?.end(stdin);
  });
}

/**
 * The address carries the session token, and a command line is visible to every user of the machine (`ps`). So where
 * the platform allows it the address is handed over on stdin instead of as an argument: AppleScript read from stdin on
 * macOS, a fixed PowerShell script that reads it from stdin on Windows (PowerShell by its absolute path). `xdg-open`
 * takes it only as an argument — which is why, on Linux, the page also checks that a connection comes from a process
 * of this user (`peer.ts`): a token another user read from the process list does not get them in.
 *
 * Tests never open a browser (VITEST), and `TOOLKIT_NO_BROWSER=1` turns it off for a machine without a screen.
 */
/**
 * For a page that runs on a machine without a screen: the command to run on one's own computer so that its browser
 * reaches the page (an SSH tunnel to the same port — the page checks that it is asked for under its own address).
 * Inside an SSH session the server's address and port are the ones that session came in on.
 */
export function tunnelCommand(port: number, user: string, env: NodeJS.ProcessEnv = process.env): string {
  const [, , host, sshPort] = (env.SSH_CONNECTION ?? '').split(' ');
  const known = !!host && /^[0-9A-Fa-f:.]{2,45}$/.test(host);
  const via = known && /^\d{1,5}$/.test(sshPort ?? '') && sshPort !== '22' ? ` -p ${sshPort}` : '';
  const name = /^[A-Za-z0-9._-]{1,64}$/.test(user) ? user : '<user>';
  return `ssh -L ${port}:127.0.0.1:${port}${via} ${name}@${known ? host : '<this server>'}`;
}

export const openInBrowser: BrowserOpener = async (url) => {
  if (!SAFE_URL.test(url)) throw new Error('refusing to open an address that is not a local setup page');
  if (process.env.VITEST || process.env.TOOLKIT_NO_BROWSER) throw new Error('opening a browser is turned off here');
  if (process.platform === 'darwin') return run('/usr/bin/osascript', ['-'], `open location "${url}"\n`);
  if (process.platform === 'win32') return run(systemProgram('powershell'), powerShellArgs(OPEN_FROM_STDIN), `${url}\n`);
  return run('xdg-open', [url]);
};
