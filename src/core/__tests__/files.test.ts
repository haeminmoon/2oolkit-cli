import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearExchangeCache, getConfigDir, setConfigValue, unsetConfigValue } from '../config';
import { privateDir, writePrivateFile } from '../files';

const unix = process.platform !== 'win32';
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'files-test-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a private file is written as a new file that replaces the old one', () => {
  it('replaces the content, for the owner only, and leaves no temporary file', () => {
    const file = path.join(dir, 'sub', 'config.json');
    writePrivateFile(file, 'one');
    writePrivateFile(file, 'two');
    expect(fs.readFileSync(file, 'utf8')).toBe('two');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['config.json']);
    if (unix) {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
  });

  it.skipIf(!unix)('a link where the file is expected is replaced, not written through', () => {
    // someone who could write to the folder once left a link that points at another file of the user
    const victim = path.join(dir, 'shell-profile');
    fs.writeFileSync(victim, 'the user’s own file\n');
    const file = path.join(dir, 'config.json');
    fs.symlinkSync(victim, file);
    writePrivateFile(file, '{"made-up":"content"}');
    expect(fs.readFileSync(victim, 'utf8')).toBe('the user’s own file\n'); // untouched
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('{"made-up":"content"}');
  });

  it.skipIf(!unix)('a folder that everyone can write to, and cannot be closed, is refused; one of the user’s own is closed', () => {
    const open = path.join(dir, 'open');
    fs.mkdirSync(open, { mode: 0o777 });
    fs.chmodSync(open, 0o777);
    expect(privateDir(open)).toBe(open); // ours: closed instead of refused
    expect(fs.statSync(open).mode & 0o777).toBe(0o700);
    // "/tmp" itself: everyone may write there, and it is not this user's to close
    const shared = os.platform() === 'darwin' ? '/private/tmp' : '/tmp';
    if (fs.existsSync(shared) && fs.statSync(shared).mode & 0o002 && fs.statSync(shared).uid !== process.getuid!()) {
      expect(() => privateDir(shared)).toThrow(/can be written to by every user of this machine|belongs to another user/);
      expect(() => writePrivateFile(path.join(shared, `2oolkit-test-${process.pid}.json`), 'x')).toThrow();
      expect(fs.existsSync(path.join(shared, `2oolkit-test-${process.pid}.json`))).toBe(false);
    }
  });
});

describe('what was derived from a key goes when the key goes', () => {
  const cache = () => path.join(getConfigDir(), 'cache');
  const plant = () => {
    fs.mkdirSync(cache(), { recursive: true });
    for (const name of ['toss-token.json', 'kiwoom-token.json', 'grvt-session-prod-abcdef0123456789.json', 'tossed-salad.json']) fs.writeFileSync(path.join(cache(), name), '{"token":"made-up-token"}');
  };
  const left = () => fs.readdirSync(cache()).sort();

  it('removing or replacing a key of an exchange forgets that exchange’s cached logins, and only those', () => {
    plant();
    clearExchangeCache('toss');
    expect(left()).toEqual(['grvt-session-prod-abcdef0123456789.json', 'kiwoom-token.json', 'tossed-salad.json']);

    plant();
    // made-up values
    setConfigValue('kiwoom', 'appKey', 'made-up-app-key-0001', { secret: true });
    expect(left()).toEqual(['grvt-session-prod-abcdef0123456789.json', 'toss-token.json', 'tossed-salad.json']);
    setConfigValue('grvt', 'env', 'testnet'); // a plain setting is not a key: nothing is forgotten
    expect(left()).toContain('grvt-session-prod-abcdef0123456789.json');
    setConfigValue('grvt', 'apiKey', 'made-up-grvt-key-0002', { secret: true });
    unsetConfigValue('grvt', 'apiKey');
    expect(left()).toEqual(['toss-token.json', 'tossed-salad.json']);
    unsetConfigValue('toss'); // nothing stored for it: nothing to do
    clearExchangeCache('nothing-cached');
  });
});
