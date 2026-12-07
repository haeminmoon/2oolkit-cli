import * as fs from 'fs';

/**
 * Who is on the other end of a connection to the key registration page.
 *
 * The page listens on 127.0.0.1, which every user of the machine can reach, and on Linux the session address is handed
 * to the browser as an argument of `xdg-open` — the one place where the token appears on a command line, which other
 * users can read (`ps`). So on Linux a connection is also checked for whose it is: the kernel's connection tables
 * (`/proc/net/tcp` and `/proc/net/tcp6` — a connection made through an IPv6 socket to `::ffff:127.0.0.1` is listed
 * only in the second) say which user owns the socket that connected. Another user's connection is refused even with
 * the right token.
 *
 * Fail closed: where the tables work — they list this page's own listening socket — a connection they do not list is
 * refused. Only where they list nothing of this page (a system whose tables are empty or cannot be read) is the
 * connection left to the other checks. One owned by root is accepted: root can read this process anyway, and relays
 * (WSL's localhost forwarding) run as root.
 */
export type PeerCheck = (clientPort: number, serverPort: number) => boolean;

/** 127.0.0.1 as the tables print it: IPv4 in either byte order, or IPv4-mapped IPv6 in either order of its words. */
const SERVER_ADDRESS = /^(0100007F|7F000001|0000000000000000FFFF00000100007F|00000000000000000000FFFF7F000001)$/;
const hexPort = (port: number) => port.toString(16).toUpperCase().padStart(4, '0');

export interface ConnectionOwner {
  /** The user id owning the client socket `clientPort → 127.0.0.1:serverPort`; `undefined` when not listed. */
  owner?: number;
  /** The tables list the page's own listening socket: they can be relied on. */
  listed: boolean;
}

/**
 * The owner of the socket `clientPort → 127.0.0.1:serverPort`, from the text of `/proc/net/tcp` and `/proc/net/tcp6`
 * (columns: sl, local_address, rem_address, st, tx/rx queue, timer, retransmits, uid, …).
 */
export function ownerOfConnection(table: string, clientPort: number, serverPort: number): ConnectionOwner {
  const client = hexPort(clientPort);
  const server = hexPort(serverPort);
  let listed = false;
  let owner: number | undefined;
  for (const line of table.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 8) continue;
    const [localAddress, localPort] = f[1].split(':');
    const [remoteAddress, remotePort] = f[2].split(':');
    if (localPort === server && SERVER_ADDRESS.test(localAddress) && f[3] === '0A') listed = true; // the page, listening
    if (owner !== undefined || localPort !== client || remotePort !== server || !SERVER_ADDRESS.test(remoteAddress)) continue;
    if (/^\d+$/.test(f[7])) owner = Number(f[7]);
  }
  return { owner, listed };
}

function readTable(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

export const peerIsThisUser: PeerCheck = (clientPort, serverPort) => {
  if (process.platform !== 'linux' || typeof process.getuid !== 'function') return true;
  const { owner, listed } = ownerOfConnection(`${readTable('/proc/net/tcp')}\n${readTable('/proc/net/tcp6')}`, clientPort, serverPort);
  if (owner === undefined) return !listed;
  return owner === 0 || owner === process.getuid();
};
