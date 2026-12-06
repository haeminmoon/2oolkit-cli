import * as fs from 'fs';

/**
 * Who is on the other end of a connection to the key registration page.
 *
 * The page listens on 127.0.0.1, which every user of the machine can reach, and on Linux the session address is handed
 * to the browser as an argument of `xdg-open` — the one place where the token appears on a command line, which other
 * users can read (`ps`). So on Linux a connection is also checked for whose it is: the kernel's connection table says
 * which user owns the socket that connected. Another user's connection is refused even with the right token.
 *
 * A connection the table does not list (a forwarded one, a table that cannot be read) is left to the other checks,
 * and one owned by root is accepted: root can read this process anyway, and relays (WSL's localhost forwarding) run
 * as root.
 */
export type PeerCheck = (clientPort: number, serverPort: number) => boolean;

/** 127.0.0.1 as a little-endian and as a big-endian machine prints it in the table. */
const LOOPBACK = /^(0100007F|7F000001):/;
const hexPort = (port: number) => port.toString(16).toUpperCase().padStart(4, '0');

/**
 * The user id that owns the loopback socket `clientPort → serverPort`, from the text of `/proc/net/tcp`
 * (columns: sl, local_address, rem_address, st, tx/rx queue, timer, retransmits, uid, …). `undefined` when not listed.
 */
export function ownerOfConnection(table: string, clientPort: number, serverPort: number): number | undefined {
  const local = `:${hexPort(clientPort)}`;
  const remote = `:${hexPort(serverPort)}`;
  for (const line of table.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 8 || !LOOPBACK.test(f[1]) || !LOOPBACK.test(f[2])) continue;
    if (!f[1].endsWith(local) || !f[2].endsWith(remote)) continue;
    if (!/^\d+$/.test(f[7])) continue;
    return Number(f[7]);
  }
  return undefined;
}

export const peerIsThisUser: PeerCheck = (clientPort, serverPort) => {
  if (process.platform !== 'linux' || typeof process.getuid !== 'function') return true;
  let table: string;
  try {
    table = fs.readFileSync('/proc/net/tcp', 'utf8');
  } catch {
    return true;
  }
  const owner = ownerOfConnection(table, clientPort, serverPort);
  return owner === undefined || owner === 0 || owner === process.getuid();
};
