import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildProgram } from '../../index';
import { loadConfigFile } from '../../core/config';
import { EXCHANGES } from '../../exchanges/registry';

let tmp: string;
let out: string[];
let err: string[];
const saved = { ...process.env };

async function run(...argv: string[]) {
  out = [];
  err = [];
  const program = buildProgram().exitOverride();
  await program.parseAsync(['node', '2oolkit', ...argv]);
  return out.join('\n');
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfgcmd-'));
  process.env.TOOLKIT_HOME = tmp;
  for (const ex of EXCHANGES) for (const spec of ex.credentials) delete process.env[spec.env]; // ignore the developer's shell
  vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void err.push(a.map(String).join(' ')));
});
afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...saved };
  process.exitCode = 0;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('2oolkit config', () => {
  it('set / list (masked) / unset', async () => {
    await run('config', 'set', 'upbit', 'accessKey', 'made-up-key-id-0XYZ');
    const saved = await run('config', 'set', 'upbit', 'secretKey', 'super-secret-value-123');
    // A secret typed as an argument is in shell history: the command still works but says so (on stderr).
    expect(err.join('\n')).toMatch(/warning: secretKey was given on the command line/);
    expect(saved).toMatch(/saved upbit:default\.secretKey → .*config\.json \(22 characters\)/); // length only, to catch a bad paste
    expect(saved + err.join('\n')).not.toContain('super-secret-value-123');
    expect(loadConfigFile().upbit).toEqual({ accessKey: 'made-up-key-id-0XYZ', secretKey: 'super-secret-value-123' });

    const rows = JSON.parse(await run('config', 'list', 'upbit', '--json'));
    const byKey = Object.fromEntries(rows.map((r: { key: string }) => [r.key, r]));
    expect(byKey.secretKey.value).toBe('********'); // no part of a secret is shown
    expect(byKey.accessKey.value).toBe('made…0XYZ'); // a key id shows its ends, enough to tell two keys apart
    expect(byKey.secretKey.source).toBe('config');

    expect(byKey.region).toMatchObject({ value: 'kr', source: 'default' });
    expect(JSON.stringify(rows)).not.toContain('super-secret-value-123');

    process.env.UPBIT_SECRET_KEY = 'env-secret-override-xyz';
    const rows2 = JSON.parse(await run('config', 'list', 'upbit', '--json'));
    expect(rows2.find((r: { key: string }) => r.key === 'secretKey').source).toBe('env');

    await run('config', 'unset', 'upbit', 'secretKey');
    expect(loadConfigFile().upbit).toEqual({ accessKey: 'made-up-key-id-0XYZ' });
    await run('config', 'unset', 'upbit');
    expect(loadConfigFile().upbit).toBeUndefined();
  });

  it('rejects unknown exchanges and keys without writing', async () => {
    await run('config', 'set', 'nope', 'apiKey', 'x');
    expect(err[0]).toContain('unknown exchange "nope"');
    await run('config', 'set', 'upbit', 'apikey', 'x');
    expect(err[0]).toMatch(/upbit has no setting "apikey"\. Available: accessKey, secretKey/);
    expect(process.exitCode).toBe(1);
    expect(fs.existsSync(path.join(tmp, 'config.json'))).toBe(false);
  });

  it('exchanges lists all 16 with credential status', async () => {
    await run('config', 'set', 'upbit', 'accessKey', 'a');
    const rows = JSON.parse(await run('exchanges', '--json'));
    expect(rows).toHaveLength(16);
    expect(rows.find((r: { id: string }) => r.id === 'upbit').credentials).toBe('1/2');
    expect(rows.find((r: { id: string }) => r.id === 'okx').credentials).toBe('0/3');
  });

  it('config path honours TOOLKIT_HOME', async () => {
    expect(await run('config', 'path')).toBe(path.join(tmp, 'config.json'));
  });
});
