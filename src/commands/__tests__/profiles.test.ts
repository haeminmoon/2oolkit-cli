import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfigFile, setActiveProfile } from '../../core/config';
import { KEYCHAIN_MARK, keychainService, setSecurityRunner } from '../../core/secrets';
import { fakeKeychain } from '../../core/__tests__/fake-keychain';
import { EXCHANGES } from '../../exchanges/registry';
import { buildProgram } from '../../index';
import { findImportConflicts, looksLikeSettingName, parseDotEnv, planEnvImport, readDotEnv, unparsedLines } from '../profiles';

let tmp: string;
let out: string[];
let err: string[];
const saved = { ...process.env };

async function run(...argv: string[]) {
  out = [];
  err = [];
  await buildProgram().exitOverride().parseAsync(['node', '2oolkit', ...argv]);
  return out.join('\n');
}
const json = async (...argv: string[]) => JSON.parse(await run(...argv, '--json'));

// Throwaway values made up for these tests (not keys of any account). Distinct and long enough to grep for.
const V = {
  okxKey: 'okx-key-default-000000001',
  okxSecret: 'okx-secret-default-000000002',
  okxPass: 'okx-pass-default-000000003',
  okxKey2: 'okx-key-second-000000004',
  okxSecret2: 'okx-secret-second-000000005',
  okxPass2: 'okx-pass-second-000000006',
  bithumbKey: 'bithumb-access-000000007',
  bithumbSecret: 'bithumb-secret-000000008',
};
const ENV_FILE = [
  '# two OKX accounts and one Bithumb account',
  `OKX_API_KEY=${V.okxKey}`,
  `OKX_SECRET_KEY="${V.okxSecret}"`,
  `OKX_PASSPHASE=${V.okxPass}   # common misspelling of PASSPHRASE`,
  `export OKX_API_KEY_2=${V.okxKey2}`,
  `OKX_SECRET_KEY_2='${V.okxSecret2}'`,
  `OKX_PASSPHASE_2=${V.okxPass2}`,
  `BITHUMB_API_KEY=${V.bithumbKey}`,
  `BITHUMB_SECRET_KEY=${V.bithumbSecret}\r`,
  'OKX_ENV=demo',
  'UPBIT_ACCESS_KEY=',
  'SOME_OTHER_TOOL_TOKEN=unrelated-value-000000009',
  '',
].join('\n');

function writeEnv(text = ENV_FILE, mode = 0o600): string {
  const file = path.join(tmp, 'keys.env');
  fs.writeFileSync(file, text, { mode });
  fs.chmodSync(file, mode);
  return file;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'profcmd-'));
  process.env.TOOLKIT_HOME = path.join(tmp, 'home');
  delete process.env.TOOLKIT_PROFILE;
  delete process.env.TOOLKIT_SECRET_STORE;
  for (const ex of EXCHANGES) for (const spec of ex.credentials) delete process.env[spec.env]; // ignore the developer's shell
  delete process.env.OKX_DEMO;
  vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void err.push(a.map(String).join(' ')));
});
afterEach(() => {
  vi.restoreAllMocks();
  setSecurityRunner(undefined);
  for (const ex of EXCHANGES) setActiveProfile(ex.id, undefined);
  process.env = { ...saved };
  process.exitCode = 0;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('.env parsing and mapping', () => {
  it('parseDotEnv handles export, quotes, inline comments, CRLF, a BOM and junk lines', () => {
    const vars = parseDotEnv('\uFEFFA=1\r\nexport B = "two words" \n C=\'x # not a comment\'\nD=val # comment\nnot a line\n=nope\nE=\n');
    expect(vars).toEqual([
      { name: 'A', value: '1' },
      { name: 'B', value: 'two words' },
      { name: 'C', value: 'x # not a comment' },
      { name: 'D', value: 'val' },
      { name: 'E', value: '' },
    ]);
    // Lines that are not NAME=value are reported by number (never by content), so a mistyped key line is noticed.
    expect(unparsedLines('# comment\nA=1\n\nGRVT_API_KEY: abc\n  \nB=2\njust text')).toEqual([4, 7]);
  });

  it('a quoted value is read to its closing quote: a comment after it, several lines, escapes', () => {
    // made-up values
    expect(parseDotEnv('A="quoted value" # a comment after the closing quote\nB=\'single\'   # another\nC=`back ticks`\n')).toEqual([
      { name: 'A', value: 'quoted value' },
      { name: 'B', value: 'single' },
      { name: 'C', value: 'back ticks' },
    ]);
    // a hash inside quotes is part of the value; outside quotes it starts a comment
    expect(parseDotEnv('P="pass #1"\nQ=pass #1\n')).toEqual([
      { name: 'P', value: 'pass #1' },
      { name: 'Q', value: 'pass' },
    ]);
    // double quotes: \n and \r written out are line breaks (a key stored on one line); an escaped quote does not close the value
    expect(parseDotEnv('K="-----BEGIN X-----\\nabc\\n-----END X-----"\nL="say \\"hi\\" twice"\nM=\'no \\n here\'\n')).toEqual([
      { name: 'K', value: '-----BEGIN X-----\nabc\n-----END X-----' },
      { name: 'L', value: 'say \\"hi\\" twice' },
      { name: 'M', value: 'no \\n here' },
    ]);
    // text after the closing quote, or no closing quote at all: the line is reported, nothing is guessed
    expect(readDotEnv('A="x" y\nB=2\n')).toEqual({ vars: [{ name: 'B', value: '2', line: 2 }], skipped: [1] });
    expect(readDotEnv('A="never closed\nB=2\n').skipped).toEqual([1]);
  });

  it('a private key over several lines is one value — no line of it is taken for a variable', () => {
    // A made-up PEM body: not a key, only its shape. Two of its lines end in "=" like base64 padding does, and
    // consist of letters and digits only, which is what used to make them look like `NAME=`.
    const body = ['MADEUPmadeupMADEUPmadeup0123', 'madeupMADEUPmadeupMADEUP4567', 'MADEUPtail0123456789abcdEF=', 'Zm9v='];
    const pem = ['-----BEGIN PRIVATE KEY-----', ...body, '-----END PRIVATE KEY-----'].join('\n');

    // 1. in double quotes, over several lines
    const quoted = readDotEnv(`BINANCE_API_KEY=made-up-key-id\nBINANCE_PRIVATE_KEY="${pem}"\nBINANCE_ENV=testnet\n`);
    expect(quoted.vars.map((v) => v.name)).toEqual(['BINANCE_API_KEY', 'BINANCE_PRIVATE_KEY', 'BINANCE_ENV']);
    expect(quoted.vars[1].value).toBe(pem);
    expect(quoted.skipped).toEqual([]);

    // 2. pasted as it is, without quotes
    const bare = readDotEnv(`BINANCE_PRIVATE_KEY=${pem}\nBINANCE_ENV=testnet\n`);
    expect(bare.vars.map((v) => v.name)).toEqual(['BINANCE_PRIVATE_KEY', 'BINANCE_ENV']);
    expect(bare.vars[0].value).toBe(pem);
    expect(bare.skipped).toEqual([]);

    // 3. cut off (no END line): no key is made of it — and what the left-over lines look like is never printed
    const cut = readDotEnv(`BINANCE_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\n${body.join('\n')}\nBINANCE_ENV=testnet\n`);
    expect(cut.vars.some((v) => v.name === 'BINANCE_PRIVATE_KEY')).toBe(false);
    const leftovers = cut.vars.map((v) => v.name).filter((name) => name !== 'BINANCE_ENV');
    expect(leftovers).toEqual(['MADEUPtail0123456789abcdEF', 'Zm9v']); // read as assignments, as any dotenv reader would…
    expect(leftovers.filter(looksLikeSettingName)).toEqual([]); // …and not shown as names
    expect([looksLikeSettingName('OKX_API_KEY'), looksLikeSettingName('okx_api_key'), looksLikeSettingName('TOKEN2'), looksLikeSettingName('MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'), looksLikeSettingName('a'.repeat(65))]).toEqual([true, true, true, false, false]);
  });

  it('import: a key over several lines is stored whole, and no part of it is printed', async () => {
    const body = ['MADEUPmadeupMADEUPmadeup0123', 'madeupMADEUPmadeupMADEUP4567', 'MADEUPtail0123456789abcdEF=', 'Zm9v='];
    const pem = ['-----BEGIN PRIVATE KEY-----', ...body, '-----END PRIVATE KEY-----'].join('\n');
    const file = path.join(tmp, 'keys.env');
    fs.writeFileSync(file, `BINANCE_API_KEY=made-up-binance-key-id-0001\nBINANCE_PRIVATE_KEY="${pem}"\n`, { mode: 0o600 });
    const preview = await json('profiles', 'import', file);
    expect(preview.imports.map((r: { variable: string }) => r.variable)).toEqual(['BINANCE_API_KEY', 'BINANCE_PRIVATE_KEY']);
    expect(preview.unmappedVariables).toEqual([]);
    const printed = out.join('\n') + err.join('\n');
    for (const line of body) expect(printed).not.toContain(line.replace(/=+$/, ''));

    // the same file cut off before its END line: nothing of the key is listed
    fs.writeFileSync(file, `BINANCE_API_KEY=made-up-binance-key-id-0001\nBINANCE_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\n${body.join('\n')}\n`, { mode: 0o600 });
    const cut = await json('profiles', 'import', file);
    expect(cut.unmappedVariables).toEqual([]);
    expect(cut.warnings.join(' ')).toMatch(/2 more assignment\(s\).*do not look like a setting name|2 more assignment\(s\).*does not look like a setting name/);
    const printedCut = out.join('\n') + err.join('\n');
    for (const line of body) expect(printedCut).not.toContain(line.replace(/=+$/, ''));
  });

  it('maps env names, aliases and numeric/named suffixes to exchange:profile.key', () => {
    const names = ['OKX_API_KEY', 'OKX_PASSPHASE', 'OKX_API_KEY_2', 'OKX_SECRET_KEY_CORP', 'BITHUMB_API_KEY', 'BINANCE_FUTURES_API_KEY', 'BINANCE_API_KEY', 'UPBIT_SECRET', 'NOPE_API_KEY', 'OKX_API_KEY_Not Valid'];
    const { targets, unmapped } = planEnvImport(names);
    const to = (n: string) => {
      const t = targets.get(n)!;
      return `${t.exchange}:${t.profile}.${t.key}/${t.via}`;
    };
    expect(to('OKX_API_KEY')).toBe('okx:default.apiKey/name');
    expect(to('OKX_PASSPHASE')).toBe('okx:default.passphrase/alias');
    expect(to('OKX_API_KEY_2')).toBe('okx:2.apiKey/name');
    expect(to('OKX_SECRET_KEY_CORP')).toBe('okx:corp.secretKey/name');
    expect(to('BITHUMB_API_KEY')).toBe('bithumb:default.accessKey/alias');
    expect(to('BINANCE_FUTURES_API_KEY')).toBe('binance:default.futuresApiKey/name'); // longest name wins over BINANCE_API_KEY + suffix
    expect(to('BINANCE_API_KEY')).toBe('binance:default.apiKey/name');
    expect(to('UPBIT_SECRET')).toBe('upbit:default.secretKey/alias');
    const more = planEnvImport(['KIWOOM_APP_KEY', 'KIWOOM_SECRET_KEY', 'KIWOOM_APPKEY', 'KIWOOM_APP_SECRET_2', 'VARIATIONAL_SECRET_KEY', 'GRVT_API_SECRET']).targets;
    expect([...more.entries()].map(([n, t]) => `${n} → ${t.exchange}:${t.profile}.${t.key}/${t.via}`)).toEqual([
      'KIWOOM_APP_KEY → kiwoom:default.appKey/alias',
      'KIWOOM_SECRET_KEY → kiwoom:default.secretKey/alias',
      'KIWOOM_APPKEY → kiwoom:default.appKey/name',
      'KIWOOM_APP_SECRET_2 → kiwoom:2.secretKey/alias',
      'VARIATIONAL_SECRET_KEY → variational:default.apiSecret/alias',
      'GRVT_API_SECRET → grvt:default.apiSecret/alias',
    ]);
    expect(unmapped).toEqual(['NOPE_API_KEY', 'OKX_API_KEY_Not Valid']);
    // Every sensitive target is flagged so it goes to the secret store.
    expect([...targets.values()].every((t) => t.secret)).toBe(true);
  });

  it('--map overrides the automatic match and is validated', () => {
    const { targets } = planEnvImport(['MY_KEY'], EXCHANGES, { MY_KEY: 'okx.apiKey:corp' });
    expect(targets.get('MY_KEY')).toMatchObject({ exchange: 'okx', profile: 'corp', key: 'apiKey', via: 'map' });
    expect(() => planEnvImport(['MY_KEY'], EXCHANGES, { MY_KEY: 'okx.nope' })).toThrow(/unknown exchange or setting/);
    expect(() => planEnvImport(['MY_KEY'], EXCHANGES, { MY_KEY: 'garbage' })).toThrow(/expected <exchange>\.<key>/);
    expect(() => planEnvImport(['MY_KEY'], EXCHANGES, { MY_KEY: 'okx.apiKey:Bad Name' })).toThrow();
  });

  it('two variables giving different values for one setting are a conflict; the same value twice is not', () => {
    const { targets } = planEnvImport(['BITHUMB_API_KEY', 'BITHUMB_ACCESS_KEY']);
    expect(findImportConflicts([{ name: 'BITHUMB_API_KEY', value: 'a' }, { name: 'BITHUMB_ACCESS_KEY', value: 'b' }], targets)).toEqual(['bithumb:default.accessKey ← BITHUMB_API_KEY, BITHUMB_ACCESS_KEY']);
    expect(findImportConflicts([{ name: 'BITHUMB_API_KEY', value: 'a' }, { name: 'BITHUMB_ACCESS_KEY', value: 'a' }], targets)).toEqual([]);
    expect(findImportConflicts([{ name: 'BITHUMB_API_KEY', value: 'a' }, { name: 'BITHUMB_ACCESS_KEY', value: '' }], targets)).toEqual([]);
  });
});

describe('2oolkit profiles (keychain backend, fake security runner)', () => {
  let kc: ReturnType<typeof fakeKeychain>;
  beforeEach(() => {
    process.env.TOOLKIT_SECRET_STORE = 'keychain';
    kc = fakeKeychain();
    setSecurityRunner(kc.run);
  });
  const everythingPrinted = () => [...out, ...err].join('\n');
  const expectNoValuePrinted = () => {
    for (const v of Object.values(V)) expect(everythingPrinted()).not.toContain(v);
  };

  it('import is a dry run by default: shows names and targets, stores nothing, prints no value', async () => {
    const file = writeEnv(ENV_FILE, 0o644);
    const plan = await json('profiles', 'import', file);
    expect(plan.dryRun).toBe(true);
    expect(plan.store).toBe('keychain');
    expect(plan.imports.map((r: { variable: string; to: string; store: string }) => `${r.variable} → ${r.to} (${r.store})`)).toEqual([
      'OKX_API_KEY → okx:default.apiKey (keychain)',
      'OKX_SECRET_KEY → okx:default.secretKey (keychain)',
      'OKX_PASSPHASE → okx:default.passphrase (keychain)',
      'OKX_API_KEY_2 → okx:2.apiKey (keychain)',
      'OKX_SECRET_KEY_2 → okx:2.secretKey (keychain)',
      'OKX_PASSPHASE_2 → okx:2.passphrase (keychain)',
      'BITHUMB_API_KEY → bithumb:default.accessKey (keychain)',
      'BITHUMB_SECRET_KEY → bithumb:default.secretKey (keychain)',
      'OKX_ENV → okx:default.env (config)',
      'UPBIT_ACCESS_KEY → upbit:default.accessKey (keychain)',
    ]);
    expect(plan.imports.find((r: { variable: string }) => r.variable === 'UPBIT_ACCESS_KEY').empty).toBe(true);
    expect(plan.imports.every((r: { replaces: boolean }) => r.replaces === false)).toBe(true);
    expect(plan.unmappedVariables).toEqual(['SOME_OTHER_TOOL_TOKEN']);
    expect(plan.incompleteProfiles).toEqual([]);
    if (process.platform !== 'win32') expect(plan.warnings[0]).toMatch(/readable by other users \(mode 644\)/);
    expectNoValuePrinted();
    expect(kc.items.size).toBe(0);
    expect(fs.existsSync(path.join(tmp, 'home', 'config.json'))).toBe(false);
  });

  it('import --yes puts every key in the keychain, leaves markers in the file, and each profile resolves to its own account', async () => {
    const file = writeEnv();
    const res = await json('profiles', 'import', file, '--yes');
    expect(res.stored).toBe(9);
    expect(res.profiles).toEqual([
      { profile: 'okx:default', ready: 'ok' },
      { profile: 'okx:2', ready: 'ok' },
      { profile: 'bithumb:default', ready: 'ok' },
    ]);
    expect(res.next.join(' ')).toContain(`delete ${file}`);
    expect(res.warnings).toEqual([]);
    expectNoValuePrinted();

    const config = loadConfigFile();
    expect(config).toEqual({
      okx: { apiKey: KEYCHAIN_MARK, secretKey: KEYCHAIN_MARK, passphrase: KEYCHAIN_MARK, env: 'demo' },
      'okx:2': { apiKey: KEYCHAIN_MARK, secretKey: KEYCHAIN_MARK, passphrase: KEYCHAIN_MARK },
      bithumb: { accessKey: KEYCHAIN_MARK, secretKey: KEYCHAIN_MARK },
    });
    const onDisk = fs.readFileSync(path.join(tmp, 'home', 'config.json'), 'utf8');
    for (const v of Object.values(V)) expect(onDisk).not.toContain(v);
    const svc = keychainService(path.join(tmp, 'home'));
    expect(kc.text(svc, 'okx:default:secretKey')).toBe(V.okxSecret);
    expect(kc.text(svc, 'okx:2:secretKey')).toBe(V.okxSecret2);
    expect(kc.text(svc, 'okx:2:passphrase')).toBe(V.okxPass2);
    expect(kc.text(svc, 'bithumb:default:secretKey')).toBe(V.bithumbSecret); // the CR of a CRLF file is not part of the key

    const rows = await json('profiles', 'list');
    expect(rows).toEqual([
      { profile: 'okx:default', settings: 'apiKey(keychain) secretKey(keychain) passphrase(keychain) env(config)', ready: 'ok', warning: '' },
      { profile: 'okx:2', settings: 'apiKey(keychain) secretKey(keychain) passphrase(keychain)', ready: 'ok', warning: '' },
      { profile: 'bithumb:default', settings: 'accessKey(keychain) secretKey(keychain)', ready: 'ok', warning: '' },
    ]);
    const listed = await json('config', 'list', 'okx', '--profile', '2');
    const byKey = Object.fromEntries(listed.map((r: { key: string }) => [r.key, r]));
    expect(byKey.secretKey).toMatchObject({ value: '********', source: 'keychain', profile: '2' });
    expect(byKey.apiKey.value).toBe('okx-…0004');
    expectNoValuePrinted();

    // Importing again reports what would be replaced.
    const again = await json('profiles', 'import', file);
    expect(again.imports.filter((r: { empty: boolean }) => !r.empty).every((r: { replaces: boolean }) => r.replaces)).toBe(true);
  });

  it('a conflicting file is refused before anything is stored', async () => {
    const file = writeEnv(`BITHUMB_API_KEY=${V.bithumbKey}\nBITHUMB_ACCESS_KEY=another-access-000000010\n`);
    await run('profiles', 'import', file, '--yes');
    expect(err.join('\n')).toMatch(/different values for the same setting: bithumb:default\.accessKey ← BITHUMB_API_KEY, BITHUMB_ACCESS_KEY/);
    expect(process.exitCode).toBe(1);
    expect(kc.items.size).toBe(0);
    expectNoValuePrinted();
  });

  it('an incomplete profile and unparseable lines are pointed out in the plan', async () => {
    const plan = await json('profiles', 'import', writeEnv(`OKX_API_KEY_3=${V.okxKey}\nOKX_SECRET_KEY_3: ${V.okxSecret}\n`));
    expect(plan.incompleteProfiles).toEqual([{ ref: 'okx:3', missing: ['secretKey', 'passphrase'] }]);
    expect(plan.warnings).toEqual([expect.stringMatching(/^line 2 of .* is not NAME=value and was skipped$/)]);
    expectNoValuePrinted();
  });

  it('write previews name the profile whenever there is a choice, and --profile selects the account', async () => {
    const order = ['order', 'place', '--symbol', 'BTC-USDT', '--side', 'buy', '--type', 'limit', '--qty', '0.001', '--price', '50000'];
    // Only a default profile (or none): the preview is unchanged.
    expect((await json('okx', ...order)).profile).toBeUndefined();

    await run('profiles', 'import', writeEnv(), '--yes');
    expect((await json('okx', ...order)).profile).toBe('okx:default'); // two accounts stored: say which one
    expect((await json('okx', '--profile', '2', ...order)).profile).toBe('okx:2');
    expect((await json('okx', ...order, '-P', '2')).profile).toBe('okx:2'); // accepted after the subcommand too
    expect(await run('okx', '-P', '2', ...order)).toMatch(/^profile {3}okx:2$/m);
    process.env.TOOLKIT_PROFILE = 'okx:2';
    expect((await json('okx', ...order)).profile).toBe('okx:2');
    delete process.env.TOOLKIT_PROFILE;
    expect((await json('bithumb', 'order', 'cancel', '--id', 'C0101000000001799653')).profile).toBeUndefined(); // one account: nothing to mix up

    // A profile that does not exist is an error, never a silent fall-back to the default account.
    await run('okx', '--profile', 'nope', ...order);
    expect(err.join('\n')).toMatch(/okx has no profile "nope"/);
    expect(process.exitCode).toBe(1);
    expectNoValuePrinted();
  });

  it('secure moves plain-text keys from config.json into the keychain; list flags them until then', async () => {
    process.env.TOOLKIT_SECRET_STORE = 'file';
    await run('profiles', 'import', writeEnv(), '--yes'); // as an older version (or TOOLKIT_SECRET_STORE=file) would have stored them
    expect(loadConfigFile().okx.secretKey).toBe(V.okxSecret);
    process.env.TOOLKIT_SECRET_STORE = 'keychain';

    const rows = await json('profiles', 'list', 'okx');
    expect(rows[0].warning).toBe('plain text in config.json: apiKey,secretKey,passphrase — run: 2oolkit profiles secure');
    const plan = await json('profiles', 'secure', 'okx:2');
    expect(plan).toMatchObject({ dryRun: true, move: ['okx:2.apiKey', 'okx:2.secretKey', 'okx:2.passphrase'] });
    expect(kc.items.size).toBe(0);

    const done = await json('profiles', 'secure', '--yes');
    expect(done.moved).toHaveLength(8);
    const onDisk = fs.readFileSync(path.join(tmp, 'home', 'config.json'), 'utf8');
    for (const v of Object.values(V)) expect(onDisk).not.toContain(v);
    expect(loadConfigFile().okx).toEqual({ apiKey: KEYCHAIN_MARK, secretKey: KEYCHAIN_MARK, passphrase: KEYCHAIN_MARK, env: 'demo' });
    expect(kc.text(keychainService(path.join(tmp, 'home')), 'okx:2:secretKey')).toBe(V.okxSecret2);
    expect((await json('profiles', 'list')).every((r: { warning: string; ready: string }) => r.warning === '' && r.ready === 'ok')).toBe(true);
    expect((await json('profiles', 'secure')).hint).toBe('nothing to move');
    expectNoValuePrinted();
  });

  it('rename and remove are dry runs unless --yes, and take the keychain items with them', async () => {
    await run('profiles', 'import', writeEnv(), '--yes');
    const svc = keychainService(path.join(tmp, 'home'));
    expect(await json('profiles', 'rename', 'okx:2', 'sub')).toMatchObject({ dryRun: true, rename: 'okx:2 → okx:sub' });
    expect(Object.keys(loadConfigFile())).toContain('okx:2');
    await run('profiles', 'rename', 'okx:2', 'sub', '--yes');
    expect(Object.keys(loadConfigFile())).toEqual(['okx', 'bithumb', 'okx:sub']);
    expect(kc.text(svc, 'okx:sub:secretKey')).toBe(V.okxSecret2);
    expect(kc.text(svc, 'okx:2:secretKey')).toBeUndefined();

    expect(await json('profiles', 'remove', 'okx:sub')).toMatchObject({ dryRun: true, remove: 'okx:sub' });
    await run('profiles', 'remove', 'okx:sub', '--yes');
    expect(Object.keys(loadConfigFile())).toEqual(['okx', 'bithumb']);
    expect([...kc.items.keys()].filter((k) => k.includes('okx:sub'))).toEqual([]);
    expect(kc.text(svc, 'okx:default:secretKey')).toBe(V.okxSecret); // the other account is untouched

    await run('profiles', 'remove', 'okx:sub', '--yes');
    expect(err.join('\n')).toMatch(/okx has no profile "sub"/);
    await run('profiles', 'rename', 'okx:default', 'x', '--yes');
    expect(err.join('\n')).toMatch(/default profile cannot be renamed/);
  });

  it('help text states the dry-run default once', async () => {
    const help = buildProgram().commands.find((c) => c.name() === 'profiles')!.helpInformation();
    expect(help).not.toMatch(/\(dry run unless --yes\) \(dry run unless --yes\)/);
    expect(help.match(/dry run unless --yes/g)?.length).toBe(4); // import, secure, rename, remove
  });
});

describe('credential specs', () => {
  it('every setting that looks like a secret is flagged secret (so it is stored in the keychain and never shown)', () => {
    const unflagged = EXCHANGES.flatMap((ex) =>
      ex.credentials.filter((c) => /secret|private|passphrase|password|token|mnemonic|seed/i.test(c.key) && !/path$/i.test(c.key) && !c.secret).map((c) => `${ex.id}.${c.key}`),
    );
    expect(unflagged).toEqual([]);
  });
});
