import { mkdtempSync } from 'fs';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { Command } from 'commander';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';
import { ActionableError } from '../../../core/errors';
import { registerVariationalCommands, streamPrices } from '../commands';
import {
  checkPriceInstrument,
  normalizePriceSymbol,
  priceCandidates,
  priceInstrumentFromKey,
  priceKey,
  priceSymbolOf,
  VariationalPriceStream,
  type VariationalPrice,
  type VariationalPriceRejection,
  type VariationalPriceStreamState,
} from '../prices';

/**
 * The price socket of the Omni web app, played by a local server. Its rules are written here on their own, from what
 * the live socket did on 2026-12-12 (COVERAGE.md): it names an instrument by a key, serves some keys, refuses another
 * instrument with "unsupported instrument: <key>" and keeps the connection, refuses a malformed request with a text and
 * closes the connection, takes at most 500 instruments a message, and closes a connection whose last subscription went.
 */
const CODE: Record<string, string> = { equity: 'EQY', etf: 'ETF', commodity: 'CMD', index: 'IDX', fx: 'FX' };

/** Keys the live socket streamed on 2026-12-12. */
const SERVED = new Set(['P-BTC-USDC-3600', 'P-ETH-USDC-3600', 'P-RWA/EQY-NVDA-USDC', 'C-CMD-XAUS-USDC-0', 'C-CMD-USOILP-USDC-0']);

/* eslint-disable @typescript-eslint/no-explicit-any */
function keyOf(i: any): string | { refuse: string } {
  if (i.instrument_type === 'perpetual_future') return i.funding_interval_s === 3600 ? `P-${i.underlying}-USDC-3600` : { refuse: 'invalid instrument in request' };
  if (!(i.kind in CODE)) return { refuse: 'unexpected request format' };
  if (i.instrument_type === 'perpetual_rwa_future') return `P-RWA/${CODE[i.kind]}-${i.underlying}-USDC`;
  if (i.instrument_type === 'swap') return `C-${CODE[i.kind]}-${i.underlying}-USDC-${i.funding_interval_s ?? 0}`;
  return { refuse: 'unexpected request format' };
}

class FakePriceSocket {
  readonly sockets: ServerSocket[] = [];
  readonly received: Array<{ socket: number; action: string; instruments: any[] }> = [];
  private readonly subs = new Map<ServerSocket, Set<string>>();
  /** An underlying whose subscription is refused with a text that closes the connection (a change on Variational's side). */
  refuseUnderlying?: string;

  private constructor(private readonly server: WebSocketServer) {
    server.on('connection', (socket) => {
      const n = this.sockets.push(socket) - 1;
      this.subs.set(socket, new Set());
      socket.on('message', (data) => this.onMessage(socket, n, data.toString()));
    });
  }

  static async start(): Promise<FakePriceSocket> {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    return new FakePriceSocket(server);
  }

  get url(): string {
    return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}/prices`;
  }

  private onMessage(socket: ServerSocket, n: number, text: string): void {
    const msg = JSON.parse(text);
    this.received.push({ socket: n, action: msg.action, instruments: msg.instruments });
    const refuse = (why: string) => {
      socket.send(why);
      socket.close();
    };
    if ((msg.action !== 'subscribe' && msg.action !== 'unsubscribe') || !Array.isArray(msg.instruments)) return refuse('unexpected request format');
    if (msg.instruments.length > 500) return refuse('too many instruments, max 500 per request');
    const subs = this.subs.get(socket)!;
    for (const i of msg.instruments) {
      const key = keyOf(i);
      if (typeof key !== 'string') return refuse(key.refuse);
      if (msg.action === 'unsubscribe') subs.delete(key);
      else if (i.underlying === this.refuseUnderlying) return refuse('invalid instrument in request');
      else if (SERVED.has(key)) subs.add(key);
      else socket.send(`unsupported instrument: ${key}`);
    }
    if (subs.size === 0) refuse('no subscriptions open, closing connection');
  }

  /** One price frame for every subscription of every open connection, shaped like a live one. */
  tick(price = '100.5'): void {
    for (const [socket, subs] of this.subs) {
      if (socket.readyState !== socket.OPEN) continue;
      for (const key of subs) {
        socket.send(JSON.stringify({ channel: `instrument_price:${key}`, pricing: { price, native_price: '0.9994', delta: '1', underlying_price: '100.6', interest_rate: '0', timestamp: '2026-12-12T07:25:03.772130Z' } }));
      }
    }
  }

  heartbeat(): void {
    for (const socket of this.sockets) if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ timestamp: '2026-12-12T07:25:03.487848715Z', type: 'heartbeat' }));
  }

  subscribed(key: string): boolean {
    return [...this.subs.values()].some((s) => s.has(key));
  }

  /** End every connection from the server side, as a network drop or a deploy would. */
  dropAll(): void {
    for (const socket of this.sockets) socket.terminate();
  }

  close(): Promise<void> {
    for (const socket of this.sockets) socket.terminate();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('price socket keys and shapes', () => {
  it('builds the keys the live socket echoed on 2026-12-12', () => {
    expect(priceKey({ underlying: 'BTC', instrument_type: 'perpetual_future', settlement_asset: 'USDC', funding_interval_s: 3600 })).toBe('P-BTC-USDC-3600');
    expect(priceKey({ underlying: 'NVDA', instrument_type: 'perpetual_rwa_future', settlement_asset: 'USDC', kind: 'equity' })).toBe('P-RWA/EQY-NVDA-USDC');
    expect(priceKey({ underlying: 'XAUS', instrument_type: 'swap', settlement_asset: 'USDC', kind: 'commodity', funding_interval_s: 0 })).toBe('C-CMD-XAUS-USDC-0');
    expect(priceKey({ underlying: 'EWY', instrument_type: 'perpetual_rwa_future', settlement_asset: 'USDC', kind: 'etf' })).toBe('P-RWA/ETF-EWY-USDC');
  });

  it('reads a key back, with or without the channel prefix; another shape is not a key', () => {
    for (const key of ['P-BTC-USDC-3600', 'P-RE_ETH-USDC-3600', 'P-RWA/CMD-XAU-USDC', 'P-RWA/IDX-GPRO-USDC', 'C-FX-EURUSDS-USDC-0', 'C-IDX-VXIP-USDC-0']) {
      expect(priceKey(priceInstrumentFromKey(key)!)).toBe(key);
      expect(priceKey(priceInstrumentFromKey(`instrument_price:${key}`)!)).toBe(key);
    }
    expect(priceInstrumentFromKey('P-RWA/EQY-NVDA-USDC')).toEqual({ underlying: 'NVDA', instrument_type: 'perpetual_rwa_future', settlement_asset: 'USDC', kind: 'equity' });
    for (const other of ['P-BTC-USDC-28800', 'P-RWA/XYZ-NVDA-USDC', 'C-CMD-XAUS-USDC-86400', 'P-btc-USDC-3600', 'Unknown CFD', '']) expect(priceInstrumentFromKey(other), other).toBeUndefined();
  });

  it('offers six shapes for a perpetual and ten for a swap, crypto first', () => {
    const perp = priceCandidates('nvda').map(priceKey);
    expect(perp).toEqual(['P-NVDA-USDC-3600', 'P-RWA/EQY-NVDA-USDC', 'P-RWA/ETF-NVDA-USDC', 'P-RWA/CMD-NVDA-USDC', 'P-RWA/IDX-NVDA-USDC', 'P-RWA/FX-NVDA-USDC']);
    const swap = priceCandidates('XAU-SWAP').map(priceKey);
    expect(swap).toHaveLength(10);
    expect(swap).toContain('C-CMD-XAUS-USDC-0');
    expect(swap).toContain('C-CMD-XAUP-USDC-0');
    expect(swap.every((k) => k.startsWith('C-'))).toBe(true);
  });

  it('names symbols as the Omni API does and refuses what cannot be one', () => {
    expect(normalizePriceSymbol(' btc ')).toBe('BTC-PERP');
    expect(normalizePriceSymbol('xau-swap')).toBe('XAU-SWAP');
    expect(normalizePriceSymbol('OPN_OPINION-PERP')).toBe('OPN_OPINION-PERP');
    for (const bad of ['', 'BTC-USD', 'BTC PERP', 'BTC-PERP-X', 'B/TC', `${'A'.repeat(32)}-PERP`]) expect(() => normalizePriceSymbol(bad), bad).toThrow(/looks like BTC-PERP/);
    expect(priceSymbolOf(priceInstrumentFromKey('C-CMD-USOILP-USDC-0')!)).toBe('USOIL-SWAP');
    expect(priceSymbolOf(priceInstrumentFromKey('P-RWA/EQY-NVDA-USDC')!)).toBe('NVDA-PERP');
  });

  it('checks an instrument given in full: what would close the connection throws, unknown fields are left out', () => {
    const base = { underlying: 'BTC', settlement_asset: 'USDC' };
    expect(() => checkPriceInstrument({ ...base, instrument_type: 'perpetual_future', funding_interval_s: 28800 } as never)).toThrow(/3600/);
    expect(() => checkPriceInstrument({ ...base, instrument_type: 'perpetual_rwa_future', kind: 'crypto' } as never)).toThrow(/kind/);
    expect(() => checkPriceInstrument({ ...base, underlying: 'btc', instrument_type: 'perpetual_future', funding_interval_s: 3600 } as never)).toThrow(/underlying/);
    expect(() => checkPriceInstrument({ ...base, settlement_asset: 'USDT', instrument_type: 'perpetual_future', funding_interval_s: 3600 } as never)).toThrow(/USDC/);
    expect(() => checkPriceInstrument({ ...base, instrument_type: 'swap', kind: 'commodity', funding_interval_s: 86400 } as never)).toThrow(/0/);
    expect(() => checkPriceInstrument({ ...base, instrument_type: 'perpetual_cfd' } as never)).toThrow(/instrument_type/);
    expect(checkPriceInstrument({ ...base, underlying: 'NVDA', instrument_type: 'perpetual_rwa_future', kind: 'equity', funding_interval_s: 3600, extra: 1 } as never)).toEqual({
      underlying: 'NVDA',
      instrument_type: 'perpetual_rwa_future',
      settlement_asset: 'USDC',
      kind: 'equity',
    });
  });
});

describe('VariationalPriceStream against a local price socket', () => {
  let fake: FakePriceSocket;
  let stream: VariationalPriceStream | undefined;
  beforeEach(async () => {
    fake = await FakePriceSocket.start();
  });
  afterEach(async () => {
    stream?.close();
    stream = undefined;
    await fake.close();
  });

  function watch(s: VariationalPriceStream) {
    const seen = { prices: [] as VariationalPrice[], rejected: [] as VariationalPriceRejection[], states: [] as Array<[VariationalPriceStreamState, Record<string, unknown>]>, errors: [] as string[] };
    s.on('price', (p) => seen.prices.push(p));
    s.on('rejected', (r) => seen.rejected.push(r));
    s.on('state', (state, info) => seen.states.push([state, { ...info }]));
    s.on('error', (e) => seen.errors.push(e.message));
    return seen;
  }

  it('offers every shape of a symbol in one request, keeps the one that streams and drops a symbol nothing serves', async () => {
    stream = new VariationalPriceStream({ url: fake.url });
    const seen = watch(stream);
    expect(stream.subscribe(['btc', 'NVDA-PERP', 'XAU-SWAP', 'NOPE-PERP'])).toEqual(['BTC-PERP', 'NVDA-PERP', 'XAU-SWAP', 'NOPE-PERP']);
    await until(() => seen.rejected.length === 1);
    expect(fake.received).toHaveLength(1);
    expect(fake.received[0].action).toBe('subscribe');
    expect(fake.received[0].instruments).toHaveLength(6 + 6 + 10 + 6);
    expect(seen.rejected[0]).toEqual({ symbol: 'NOPE-PERP', reason: expect.stringContaining('none of the shapes'), keys: priceCandidates('NOPE-PERP').map(priceKey) });

    fake.tick();
    await until(() => seen.prices.length === 3);
    expect(seen.prices.map((p) => [p.symbol, p.key, p.underlying, p.markPrice, p.indexPrice]).sort()).toEqual([
      ['BTC-PERP', 'P-BTC-USDC-3600', 'BTC', '100.5', '100.6'],
      ['NVDA-PERP', 'P-RWA/EQY-NVDA-USDC', 'NVDA', '100.5', '100.6'],
      ['XAU-SWAP', 'C-CMD-XAUS-USDC-0', 'XAUS', '100.5', '100.6'],
    ]);
    expect(stream.subscriptions().map((s) => [s.symbol, s.pending, s.key])).toEqual([
      ['BTC-PERP', false, 'P-BTC-USDC-3600'],
      ['NVDA-PERP', false, 'P-RWA/EQY-NVDA-USDC'],
      ['XAU-SWAP', false, 'C-CMD-XAUS-USDC-0'],
    ]);
    const btc = stream.last('BTC')!;
    expect(btc.timestamp).toBe('2026-12-12T07:25:03.772130Z');
    expect(btc.timestampMs).toBe(Date.parse('2026-12-12T07:25:03.772Z'));
    expect(Date.now() - btc.receivedAt).toBeLessThan(2000);
    expect(btc.pricing).toMatchObject({ native_price: '0.9994', delta: '1' });
    expect(Object.isFrozen(btc)).toBe(true);
    expect(stream.prices()).toHaveLength(3);
    expect(seen.errors).toEqual([]); // the shapes refused one by one are expected answers, not errors
  });

  it('after the connection drops it subscribes again, with the shape that streamed only', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 10 });
    const seen = watch(stream);
    stream.subscribe(['BTC-PERP', 'NVDA-PERP', 'XAU-SWAP']);
    await until(() => fake.subscribed('C-CMD-XAUS-USDC-0'));
    fake.tick();
    await until(() => seen.prices.length === 3);
    fake.dropAll();
    await until(() => fake.received.some((r) => r.socket === 1));
    const again = fake.received.filter((r) => r.socket === 1);
    expect(again).toHaveLength(1);
    expect(again[0].instruments.map(priceKey).sort()).toEqual(['C-CMD-XAUS-USDC-0', 'P-BTC-USDC-3600', 'P-RWA/EQY-NVDA-USDC']);
    expect(seen.states.map(([s]) => s)).toEqual(['connecting', 'open', 'reconnecting', 'connecting', 'open']);
    expect(seen.states[2][1]).toMatchObject({ attempt: 1, delayMs: 10 });
    fake.tick('101');
    await until(() => seen.prices.length === 6);
    expect(stream.last('BTC-PERP')!.markPrice).toBe('101');
  });

  it('renews a connection that went silent; heartbeats keep one alive', async () => {
    stream = new VariationalPriceStream({ url: fake.url, silenceMs: 150, minReconnectDelayMs: 10 });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    const beat = setInterval(() => fake.heartbeat(), 40);
    await sleep(450);
    clearInterval(beat);
    expect(seen.states.map(([s]) => s)).toEqual(['connecting', 'open']);
    await until(() => seen.states.some(([s]) => s === 'reconnecting'));
    expect(seen.states.find(([s]) => s === 'reconnecting')![1]).toMatchObject({ reason: 'nothing arrived for 150 ms' });
    await until(() => fake.sockets.length === 2 && fake.subscribed('P-BTC-USDC-3600'));
  });

  it('unsubscribe sends the shape that streamed and forgets its price; the last one lets the connection go', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 10 });
    const seen = watch(stream);
    stream.subscribe(['BTC-PERP', 'NVDA-PERP']);
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 2);
    stream.unsubscribe('nvda');
    await until(() => fake.received.length === 2);
    expect(fake.received[1]).toEqual({ socket: 0, action: 'unsubscribe', instruments: [{ underlying: 'NVDA', instrument_type: 'perpetual_rwa_future', settlement_asset: 'USDC', kind: 'equity' }] });
    expect(stream.last('NVDA-PERP')).toBeUndefined();
    expect(stream.last('BTC-PERP')).toBeDefined();
    stream.unsubscribe(['BTC-PERP', 'NOTSUBSCRIBED']);
    expect(stream.state).toBe('idle');
    await sleep(100);
    expect(fake.sockets).toHaveLength(1); // no reconnect without subscriptions
    stream.subscribe('ETH');
    await until(() => fake.sockets.length === 2 && fake.subscribed('P-ETH-USDC-3600'));
  });

  it('a request the socket refuses closes the connection: what had not streamed on it is dropped, the rest comes back', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 10 });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    fake.refuseUnderlying = 'BAD';
    stream.subscribe('BAD-PERP');
    await until(() => seen.rejected.length === 1);
    expect(seen.rejected[0]).toMatchObject({ symbol: 'BAD-PERP', reason: 'invalid instrument in request' });
    expect(seen.errors).toContain('[variational] price socket: invalid instrument in request');
    await until(() => fake.received.some((r) => r.socket === 1));
    expect(fake.received.filter((r) => r.socket === 1).map((r) => r.instruments.map(priceKey))).toEqual([['P-BTC-USDC-3600']]);
    expect(stream.subscriptions().map((s) => s.symbol)).toEqual(['BTC-PERP']);
  });

  it('sends at most 500 instruments a message; when every symbol is refused the connection goes and none is made again', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 10 });
    const seen = watch(stream);
    const symbols = Array.from({ length: 90 }, (_, n) => `S${n}-PERP`);
    stream.subscribe(symbols);
    await until(() => seen.rejected.length === 90 && stream!.state === 'idle');
    expect(fake.received.slice(0, 2).map((r) => [r.socket, r.instruments.length])).toEqual([[0, 500], [0, 40]]);
    // The socket closes the connection once a message leaves it nothing (here the first), so the second message may
    // never be read: its symbols are offered again on a new connection and refused there.
    expect(fake.received.every((r) => r.instruments.length <= 500)).toBe(true);
    const sockets = fake.sockets.length;
    await sleep(100);
    expect(fake.sockets).toHaveLength(sockets);
  });

  it('on a new connection the shapes that streamed go first, so a refused offer cannot end it before they are read', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 10 });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    fake.dropAll();
    stream.subscribe(Array.from({ length: 90 }, (_, n) => `S${n}-PERP`)); // offered while the stream reconnects
    await until(() => seen.rejected.length === 90);
    const first = fake.received.find((r) => r.socket === 1)!;
    expect(priceKey(first.instruments[0])).toBe('P-BTC-USDC-3600');
    expect(stream.subscriptions().map((s) => s.symbol)).toEqual(['BTC-PERP']);
    expect(fake.subscribed('P-BTC-USDC-3600')).toBe(true);
  });

  it('keeps going when a listener throws, with or without an error listener', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 10 });
    const errors: string[] = [];
    stream.on('state', (state) => {
      if (state === 'reconnecting') throw new Error('a state listener that throws');
    });
    stream.on('price', () => {
      throw new Error('a price listener that throws');
    });
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => stream!.last('BTC-PERP') !== undefined); // no error listener yet: nothing thrown out of the socket
    stream.on('error', (e) => void errors.push(e.message));
    fake.tick();
    await until(() => errors.includes('a price listener that throws'));
    fake.dropAll();
    await until(() => errors.includes('a state listener that throws'));
    await until(() => fake.sockets.length === 2 && fake.subscribed('P-BTC-USDC-3600')); // the reconnect was still made
  });

  it('close() ends it: no reconnect, and a frame on its way is not handled', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 10 });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    const socket = (stream as unknown as { ws: import('ws').WebSocket }).ws;
    stream.close();
    socket.emit('message', Buffer.from(JSON.stringify({ channel: 'instrument_price:P-BTC-USDC-3600', pricing: { price: '999', underlying_price: '999' } })));
    await sleep(80);
    expect(seen.prices).toHaveLength(1);
    expect(stream.state).toBe('closed');
    expect(fake.sockets).toHaveLength(1);
    expect(stream.last('BTC-PERP')!.markPrice).toBe('100.5'); // kept after close
  });

  it('connect() rejects when nothing answers; with reconnect off the stream ends closed', async () => {
    const dead = new VariationalPriceStream({ url: 'ws://127.0.0.1:1/prices', reconnect: false });
    const states: string[] = [];
    dead.on('state', (s) => states.push(s));
    dead.subscribe('BTC-PERP');
    await expect(dead.connect()).rejects.toThrow(/no connection/);
    expect(states).toEqual(['connecting', 'closed']);
    dead.close();
  });
});

describe('variational stream prices', () => {
  let fake: FakePriceSocket;
  let errs: string[];
  beforeAll(() => {
    process.env.TOOLKIT_HOME = mkdtempSync(join(tmpdir(), 'variational-prices-test-'));
  });
  beforeEach(async () => {
    fake = await FakePriceSocket.start();
    errs = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errs.push(a.map(String).join(' ')));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fake.close();
    process.exitCode = undefined;
  });

  it('prints one JSON object per price until --count and says a refused symbol on stderr', async () => {
    const lines: string[] = [];
    const stream = new VariationalPriceStream({ url: fake.url });
    const done = streamPrices(stream, ['btc', 'NOPE-PERP'], { count: 2 }, (l) => void lines.push(l));
    await until(() => fake.subscribed('P-BTC-USDC-3600') && errs.length === 1);
    fake.tick();
    fake.tick('100.7');
    fake.tick('100.9');
    await done;
    expect(lines.every((l) => l.endsWith('\n'))).toBe(true);
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      { symbol: 'BTC-PERP', mark_price: '100.5', index_price: '100.6', timestamp: '2026-12-12T07:25:03.772130Z', received_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/), key: 'P-BTC-USDC-3600' },
      { symbol: 'BTC-PERP', mark_price: '100.7', index_price: '100.6', timestamp: '2026-12-12T07:25:03.772130Z', received_at: expect.any(String), key: 'P-BTC-USDC-3600' },
    ]);
    expect(errs[0]).toMatch(/^NOPE-PERP: not streamed \(/);
    expect(stream.state).toBe('closed');
  });

  it('fails when the socket serves none of the symbols', async () => {
    const stream = new VariationalPriceStream({ url: fake.url });
    await expect(streamPrices(stream, ['NOPE-PERP'], {}, () => undefined)).rejects.toBeInstanceOf(ActionableError);
    expect(stream.state).toBe('closed');
  });

  it('stops after --duration', async () => {
    const stream = new VariationalPriceStream({ url: fake.url });
    const started = Date.now();
    await streamPrices(stream, ['BTC-PERP'], { duration: 1 }, () => undefined);
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(stream.state).toBe('closed');
  });

  it('refuses a symbol that cannot be one, and --env testnet, before any connection', async () => {
    const run = async (...args: string[]) => {
      const program = new Command('2oolkit').exitOverride();
      registerVariationalCommands(program.command('variational'));
      await program.parseAsync(['node', '2oolkit', 'variational', ...args]);
    };
    await run('stream', 'prices', 'BTC/USD');
    expect(errs.join('\n')).toMatch(/looks like BTC-PERP/);
    expect(process.exitCode).toBe(1);
    errs.length = 0;
    await run('--env', 'testnet', 'stream', 'prices', 'BTC-PERP');
    expect(errs.join('\n')).toMatch(/mainnet prices only/);
    expect(fake.sockets).toHaveLength(0);
  });
});

describe.skipIf(!process.env.LIVE)('variational price socket (live, public, no key)', () => {
  it('streams a crypto perpetual, a stock perpetual and a swap, each under the key it resolved to', { timeout: 30_000 }, async () => {
    const stream = new VariationalPriceStream();
    const rejected: VariationalPriceRejection[] = [];
    stream.on('rejected', (r) => rejected.push(r));
    try {
      stream.subscribe(['BTC-PERP', 'NVDA-PERP', 'XAU-SWAP']);
      await until(() => stream.prices().length === 3 || rejected.length > 0, 20_000);
      expect(rejected).toEqual([]);
      expect(stream.subscriptions().map((s) => [s.symbol, s.key])).toEqual([
        ['BTC-PERP', 'P-BTC-USDC-3600'],
        ['NVDA-PERP', 'P-RWA/EQY-NVDA-USDC'],
        ['XAU-SWAP', 'C-CMD-XAUS-USDC-0'],
      ]);
      for (const p of stream.prices()) {
        expect(p.markPrice, p.symbol).toMatch(/^\d+(\.\d+)?$/);
        expect(p.indexPrice, p.symbol).toMatch(/^\d+(\.\d+)?$/);
        expect(p.timestampMs, p.symbol).toBeGreaterThan(Date.parse('2026-01-01'));
      }
    } finally {
      stream.close();
    }
  });
});
