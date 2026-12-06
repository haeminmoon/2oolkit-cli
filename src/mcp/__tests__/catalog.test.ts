import { describe, expect, it } from 'vitest';
import { EXCHANGES } from '../../exchanges/registry';
import { buildProgram } from '../../index';
import { Catalog, classify } from '../catalog';
import { demoCatalog } from './fixture';

describe('MCP access policy', () => {
  it('reads run, order/position writes need --allow-write, everything else is blocked', () => {
    expect(classify(['market', 'ticker'], false)).toEqual({ access: 'read' });
    expect(classify(['order', 'place'], true)).toEqual({ access: 'write' });
    expect(classify(['futures', 'position', 'leverage'], true)).toEqual({ access: 'write' }); // a trading segment at any depth
    expect(classify(['twap', 'create'], true).access).toBe('write');
    expect(classify(['wallet', 'withdraw'], true).access).toBe('blocked');
    expect(classify(['account', 'set-mode'], true).access).toBe('blocked');
    expect(classify(['apikey', 'create'], true).access).toBe('blocked');
    // streams and raw are unreachable even as reads
    expect(classify(['stream', 'trades'], false).access).toBe('blocked');
    expect(classify(['raw'], true).access).toBe('blocked');
    expect(classify(['raw-ws'], true).access).toBe('blocked');
    expect(classify(['margin', 'stream', 'user'], false).access).toBe('blocked'); // a stream nested under another group
    // a read that prints a token or a key is not harmless: key, login and session commands are unreachable
    for (const p of [['auth', 'token'], ['apikey', 'derive'], ['apikey', 'list'], ['subaccount', 'api-key', 'list'], ['margin', 'special-key', 'get'], ['agent', 'list'], ['twofa', 'status'], ['account', 'session'], ['account', 'logout'], ['account', 'export']]) {
      expect(classify(p, false).access, p.join(' ')).toBe('blocked');
    }
    // the trading word has to name a group, and a transfer does not become trading by living under "position"
    expect(classify(['grid', 'stop'], true).access).toBe('blocked');
    expect(classify(['strategy', 'stop'], true).access).toBe('blocked');
    expect(classify(['stop', 'create'], true).access).toBe('write');
    expect(classify(['position', 'move'], true).access).toBe('blocked');
    expect(classify(['futures', 'position', 'move'], true).access).toBe('blocked');
  });

  it('describes commands from the command tree (options the server sets itself are hidden)', () => {
    const c = demoCatalog();
    const place = c.find('demo', '  order   place ')!;
    expect(place).toMatchObject({ command: 'order place', isWrite: true, access: 'write' });
    expect(place.options.map((o) => o.name)).toEqual(['symbol', 'side', 'qty', 'reduce-only', 'no-check', 'tag', 'tp']);
    expect(place.options.find((o) => o.name === 'symbol')).toMatchObject({ mandatory: true, takesValue: true });
    expect(place.options.find((o) => o.name === 'reduce-only')).toMatchObject({ alias: 'reduceOnly', takesValue: false });
    expect(place.options.find((o) => o.name === 'no-check')).toMatchObject({ negate: true });
    expect(place.options.find((o) => o.name === 'tag')).toMatchObject({ variadic: true });
    expect(c.find('demo', 'market ticker')!.positional).toEqual([{ name: 'symbol', required: true, variadic: false, description: '', choices: undefined }]);
    expect(c.find('demo', 'nope')).toBeUndefined();
    expect(c.commands('other')).toBeUndefined();
  });
});

describe('MCP access policy over the real CLI', () => {
  const catalog = new Catalog(buildProgram(), EXCHANGES.map((ex) => ex.id));
  const all = catalog.exchanges().flatMap((id) => catalog.commands(id)!);

  it('covers every exchange command', () => {
    expect(catalog.exchanges()).toHaveLength(16);
    expect(all.length).toBeGreaterThan(2300);
    for (const id of catalog.exchanges()) expect(catalog.commands(id)!.length, id).toBeGreaterThan(0);
  });

  it('never exposes a command that moves funds or manages keys, whatever group it lives in', () => {
    // A new write command lands here only when one of its path segments is order/position/algo/twap/stop/conditional.
    // If this fails, the command is trading-adjacent but touches funds or keys: block it in `classify`.
    const sensitive = /withdraw|transfer|deposit|api-?key|(^| )keys?( |$)|approve|borrow|repay|loan|redeem|convert|claim|stake|sub-?account|whitelist|(^| )send/;
    const exposed = all.filter((c) => c.access === 'write').map((c) => `${c.exchange} ${c.command}`);
    expect(exposed.filter((c) => sensitive.test(c))).toEqual([]);
    expect(exposed.length).toBeGreaterThan(150);
    for (const c of all.filter((x) => x.access === 'write')) expect(c.isWrite, `${c.exchange} ${c.command}`).toBe(true);
  });

  it('no exposed command, read or write, is about keys, logins or exports, takes a file, or borrows as a side effect', () => {
    const exposed = all.filter((c) => c.access !== 'blocked');
    // A new command lands here when its name suggests it shows or changes a credential. Either block its group in
    // `classify` or, when it truly shows nothing secret, rename it — do not add an exception for a name like these.
    const credential = /(^| )(auth|api-?keys?|apikey|special-key|agent|twofa|session|login|logout|export|derive|generate|sign|credentials?|secret|password)( |$)/;
    expect(exposed.filter((c) => credential.test(c.command)).map((c) => `${c.exchange} ${c.command}`)).toEqual([]);
    const secretOption = /secret|passphrase|password|private-key|recovery|totp|two-factor|^file$|borrow|^auto-lend|side-effect|^credit/;
    expect(exposed.flatMap((c) => c.options.filter((o) => secretOption.test(o.name)).map((o) => `${c.exchange} ${c.command} --${o.name}`))).toEqual([]);
    // An option that names another account or an address turns a trade into a transfer.
    const destination = /(^|-)(uid|address|recipient|destination|to-account|to-sub)(-|$)/;
    expect(all.filter((c) => c.access === 'write').flatMap((c) => c.options.filter((o) => destination.test(o.name)).map((o) => `${c.exchange} ${c.command} --${o.name}`))).toEqual([]);
  });

  it('no state-changing command is ever classified as a read, and streams/raw are unreachable', () => {
    expect(all.filter((c) => c.access === 'read' && c.isWrite)).toEqual([]);
    expect(all.filter((c) => c.path.some((s) => ['stream', 'raw', 'raw-ws'].includes(s)) && c.access !== 'blocked')).toEqual([]);
    const blockedWrites = all.filter((c) => c.isWrite && c.access === 'blocked').map((c) => `${c.exchange} ${c.command}`);
    for (const expected of ['okx wallet withdraw', 'okx wallet transfer', 'upbit wallet withdraw', 'hyperliquid account approve-agent', 'okx raw']) expect(blockedWrites).toContain(expected);
  });

  it('every command that can be run accepts --json (the server always asks for it)', () => {
    const program = buildProgram();
    const missing: string[] = [];
    for (const c of all.filter((x) => x.access !== 'blocked')) {
      let cmd = program.commands.find((x) => x.name() === c.exchange)!;
      for (const segment of c.path) cmd = cmd.commands.find((x) => x.name() === segment)!;
      if (!cmd.options.some((o) => o.long === '--json')) missing.push(`${c.exchange} ${c.command}`);
    }
    expect(missing).toEqual([]);
  });
});
