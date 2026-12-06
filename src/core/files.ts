import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ActionableError } from './errors';

/**
 * A folder this program keeps keys, settings, logs or programs in. It is created for its owner only. On unix a
 * folder that belongs to another user (other than root), or that everyone may write to, is refused: whoever can
 * write to a folder can replace a file in it between the moment it is written and the moment it is read — a key
 * file, a settings file, a program that will be run with the keys.
 */
export function privateDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32' || typeof process.getuid !== 'function') return dir;
  const uid = process.getuid();
  let st = fs.statSync(dir);
  if (st.uid === uid && st.mode & 0o077) {
    try {
      fs.chmodSync(dir, 0o700); // ours: closed to everyone else, as it was meant to be created
      st = fs.statSync(dir);
    } catch {
      // judged below as it is
    }
  }
  if (st.uid !== uid && st.uid !== 0 && uid !== 0) {
    throw new ActionableError(`${dir} belongs to another user: keys and settings are not kept in a folder someone else controls`, 'use a folder of your own (TOOLKIT_HOME)');
  }
  if (st.mode & 0o002) {
    throw new ActionableError(`${dir} can be written to by every user of this machine: keys and settings are not kept there`, `close it (chmod 700 "${dir}") or use another folder (TOOLKIT_HOME)`);
  }
  return dir;
}

/**
 * Replace a file's content, for its owner only, without ever writing through something that is already there: the
 * content goes into a new file of a random name (created exclusively — an existing file or link at that name is an
 * error, not a destination), which then takes the place of the old one in a single step.
 */
export function writePrivateFile(file: string, content: string | Uint8Array): void {
  privateDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, content);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}
