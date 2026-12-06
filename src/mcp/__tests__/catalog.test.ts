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
