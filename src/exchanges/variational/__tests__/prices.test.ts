import { errorMonitor as EventEmitterMonitor, type EventEmitter } from 'events';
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
  type VariationalPriceStateInfo,
  type VariationalPriceStreamState,
} from '../prices';

/**
 * The price socket of the Omni web app, played by a local server. Its rules are written here on their own, from what
 * the live socket did on 2026-12-12 (COVERAGE.md): it names an instrument by a key, serves some keys, refuses another
 * instrument with "unsupported instrument: <key>" and keeps the connection, refuses a malformed request with a text and
 * closes the connection, takes at most 500 instruments a message, closes a connection left with no subscription, and
 * reads nothing after the message that ended a connection.
 */
const CODE: Record<string, string> = { equity: 'EQY', etf: 'ETF', commodity: 'CMD', index: 'IDX', fx: 'FX' };

/** Keys the live socket streamed on 2026-12-12. */
const SERVED = ['P-BTC-USDC-3600', 'P-ETH-USDC-3600', 'P-RWA/EQY-NVDA-USDC', 'C-CMD-XAUS-USDC-0', 'C-CMD-USOILP-USDC-0'];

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
  /** Every message that arrived; `read` is false for one that came after the connection was being ended. */
  readonly received: Array<{ socket: number; action: string; instruments: any[]; read: boolean }> = [];
  readonly served = new Set(SERVED);
  private readonly subs = new Map<ServerSocket, Set<string>>();
  private readonly ending = new Set<ServerSocket>();
  private held: Array<[ServerSocket, string]> = [];
  /** Instruments whose request is refused as a whole (a change on Variational's side). */
  refuse?: (instrument: any) => boolean;
  /** Whether a refused request ends the connection (it does on the live socket). */
  closeOnRefusal = true;
  maxPerRequest = 500;
  /** Hold the "unsupported instrument" texts back until release(). */
  holdRefusals = false;
  /** End every new connection at once. */
  dropOnConnect = false;

  private constructor(private readonly server: WebSocketServer) {
    server.on('connection', (socket) => {
      const n = this.sockets.push(socket) - 1;
      if (this.dropOnConnect) {
        socket.terminate();
        return;
      }
      this.subs.set(socket, new Set());
      socket.on('message', (data) => this.onMessage(socket, n, data.toString()));
      socket.on('close', () => this.subs.delete(socket));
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

  private live(socket: ServerSocket): boolean {
    return socket.readyState === socket.OPEN && !this.ending.has(socket);
  }

  private onMessage(socket: ServerSocket, n: number, text: string): void {
    const msg = JSON.parse(text);
    const read = this.live(socket);
    this.received.push({ socket: n, action: msg.action, instruments: msg.instruments, read });
    if (!read) return;
    const end = (why: string) => {
      if (!this.closeOnRefusal && why !== 'no subscriptions open, closing connection') {
        socket.send(why); // refused, the connection stays
        return;
      }
      this.ending.add(socket);
      socket.send(why);
      socket.close();
    };
    if ((msg.action !== 'subscribe' && msg.action !== 'unsubscribe') || !Array.isArray(msg.instruments)) return end('unexpected request format');
    if (msg.instruments.length > this.maxPerRequest) return end(`too many instruments, max ${this.maxPerRequest} per request`);
    // The whole request is checked first: a refused one gets no other answer (live probe 2026-12-12).
    const keys = msg.instruments.map(keyOf);
    const refusal = keys.find((k: ReturnType<typeof keyOf>) => typeof k !== 'string') as { refuse: string } | undefined;
    if (refusal) return end(refusal.refuse);
    if (msg.action === 'subscribe' && this.refuse && msg.instruments.some((i: any) => this.refuse!(i))) return end('invalid instrument in request');
    const subs = this.subs.get(socket)!;
    for (const key of keys as string[]) {
      if (msg.action === 'unsubscribe') subs.delete(key);
      else if (this.served.has(key)) subs.add(key);
      else if (this.holdRefusals) this.held.push([socket, `unsupported instrument: ${key}`]);
      else socket.send(`unsupported instrument: ${key}`);
    }
    if (subs.size === 0) end('no subscriptions open, closing connection');
  }

  release(): void {
    for (const [socket, text] of this.held.splice(0)) if (this.live(socket)) socket.send(text);
  }

  /** One price frame for every subscription of every live connection, shaped like a live one. */
  tick(price = '100.5'): void {
    for (const [socket, subs] of this.subs) {
      if (!this.live(socket)) continue;
      for (const key of subs) {
        socket.send(JSON.stringify({ channel: `instrument_price:${key}`, pricing: { price, native_price: '0.9994', delta: '1', underlying_price: '100.6', interest_rate: '0', timestamp: '2026-12-12T07:25:03.772130Z' } }));
      }
    }
  }

  heartbeat(): void {
    for (const socket of this.sockets) if (this.live(socket)) socket.send(JSON.stringify({ timestamp: '2026-12-12T07:25:03.487848715Z', type: 'heartbeat' }));
  }

  /** Subscribed on a connection that is still up. */
  subscribed(key: string): boolean {
    return [...this.subs].some(([socket, subs]) => this.live(socket) && subs.has(key));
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

/** The instruments of a message without the probe that ends every subscribe. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const real = (instruments: any[]) => instruments.filter((i) => !/^ACKPROBE\d+$/.test(i.underlying));

async function until(cond: () => boolean, ms = 4000): Promise<void> {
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
    for (const other of ['P-BTC-USDC-28800', 'P-RWA/XYZ-NVDA-USDC', 'C-CMD-XAUS-USDC-86400', 'C-CMD-XAU-USDC-0', 'P-btc-USDC-3600', 'Unknown CFD', '']) {
      expect(priceInstrumentFromKey(other), other).toBeUndefined();
    }
  });

  it('offers six shapes for a perpetual and ten for a swap, crypto first', () => {
    const perp = priceCandidates('nvda').map(priceKey);
    expect(perp).toEqual(['P-NVDA-USDC-3600', 'P-RWA/EQY-NVDA-USDC', 'P-RWA/ETF-NVDA-USDC', 'P-RWA/CMD-NVDA-USDC', 'P-RWA/IDX-NVDA-USDC', 'P-RWA/FX-NVDA-USDC']);
    const swap = priceCandidates('XAU-SWAP').map(priceKey);
    expect(swap).toHaveLength(10);
    expect(swap).toContain('C-CMD-XAUS-USDC-0');
    expect(swap).toContain('C-CMD-XAUP-USDC-0');
    expect(swap.every((k) => k.startsWith('C-'))).toBe(true);
    expect(Object.isFrozen(priceCandidates('BTC')[0])).toBe(true);
  });

  it('names symbols as the Omni API does and refuses what cannot be one', () => {
    expect(normalizePriceSymbol(' btc ')).toBe('BTC-PERP');
    expect(normalizePriceSymbol('xau-swap')).toBe('XAU-SWAP');
    expect(normalizePriceSymbol('OPN_OPINION-PERP')).toBe('OPN_OPINION-PERP');
    expect(normalizePriceSymbol(`${'A'.repeat(32)}-PERP`)).toBe(`${'A'.repeat(32)}-PERP`);
    for (const bad of ['', 'BTC-USD', 'BTC PERP', 'BTC-PERP-X', 'B/TC', `${'A'.repeat(33)}-PERP`]) expect(() => normalizePriceSymbol(bad), bad).toThrow(/looks like BTC-PERP/);
    expect(priceSymbolOf(priceInstrumentFromKey('C-CMD-USOILP-USDC-0')!)).toBe('USOIL-SWAP');
    expect(priceSymbolOf(priceInstrumentFromKey('P-RWA/EQY-NVDA-USDC')!)).toBe('NVDA-PERP');
  });

  it('checks an instrument given in full: what would close the connection throws, unknown fields are left out', () => {
    const base = { underlying: 'BTC', settlement_asset: 'USDC' };
    expect(() => checkPriceInstrument({ ...base, instrument_type: 'perpetual_future', funding_interval_s: 28800 } as never)).toThrow(/3600/);
    expect(() => checkPriceInstrument({ ...base, instrument_type: 'perpetual_rwa_future', kind: 'crypto' } as never)).toThrow(/kind/);
    expect(() => checkPriceInstrument({ ...base, underlying: 'btc', instrument_type: 'perpetual_future', funding_interval_s: 3600 } as never)).toThrow(/underlying/);
    expect(() => checkPriceInstrument({ ...base, underlying: 'A'.repeat(33), instrument_type: 'perpetual_future', funding_interval_s: 3600 } as never)).toThrow(/underlying/);
    expect(() => checkPriceInstrument({ ...base, settlement_asset: 'USDT', instrument_type: 'perpetual_future', funding_interval_s: 3600 } as never)).toThrow(/USDC/);
    expect(() => checkPriceInstrument({ ...base, underlying: 'XAUS', instrument_type: 'swap', kind: 'commodity', funding_interval_s: 86400 } as never)).toThrow(/0/);
    expect(() => checkPriceInstrument({ ...base, underlying: 'XAU', instrument_type: 'swap', kind: 'commodity', funding_interval_s: 0 } as never)).toThrow(/product code/);
    expect(() => checkPriceInstrument({ ...base, instrument_type: 'perpetual_cfd' } as never)).toThrow(/instrument_type/);
    const nvda = checkPriceInstrument({ ...base, underlying: 'NVDA', instrument_type: 'perpetual_rwa_future', kind: 'equity', funding_interval_s: 3600, extra: 1 } as never);
    expect(nvda).toEqual({ underlying: 'NVDA', instrument_type: 'perpetual_rwa_future', settlement_asset: 'USDC', kind: 'equity' });
    expect(Object.isFrozen(nvda)).toBe(true);
    expect(() => new VariationalPriceStream({ url: 'https://example.invalid/prices' })).toThrow(/ws:\/\//);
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
    const seen = {
      prices: [] as VariationalPrice[],
      rejected: [] as VariationalPriceRejection[],
      states: [] as Array<[VariationalPriceStreamState, VariationalPriceStateInfo]>,
      errors: [] as string[],
    };
    s.on('price', (p) => seen.prices.push(p));
    s.on('rejected', (r) => seen.rejected.push(r));
    s.on('state', (state, info) => seen.states.push([state, { ...info }]));
    s.on('error', (e) => seen.errors.push(e.message));
    return seen;
  }
  const subscribedOn = (n: number) => fake.received.filter((r) => r.socket === n && r.action === 'subscribe');

  it('offers every shape of a symbol in one request, keeps the one that streams and drops a symbol nothing serves', async () => {
    stream = new VariationalPriceStream({ url: fake.url });
    const seen = watch(stream);
    expect(stream.subscribe(['btc', 'NVDA-PERP', 'XAU-SWAP', 'NOPE-PERP'])).toEqual(['BTC-PERP', 'NVDA-PERP', 'XAU-SWAP', 'NOPE-PERP']);
    await until(() => seen.rejected.length === 1);
    expect(fake.received).toHaveLength(1);
    expect(fake.received[0].action).toBe('subscribe');
    expect(real(fake.received[0].instruments)).toHaveLength(6 + 6 + 10 + 6);
    expect(fake.received[0].instruments.at(-1)).toEqual({ underlying: 'ACKPROBE1', instrument_type: 'perpetual_future', settlement_asset: 'USDC', funding_interval_s: 3600 });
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
    expect(fake.received.filter((r) => r.action === 'unsubscribe')).toEqual([]); // every other shape was refused before a frame
    expect(seen.errors).toEqual([]); // shapes refused one by one are expected answers, not errors
  });

  it('after the connection drops it subscribes again, with the shape that streamed only, before telling `open`', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    const sentWhenOpen: number[] = [];
    stream.on('state', (s) => {
      if (s === 'open') sentWhenOpen.push(fake.received.length);
    });
    stream.subscribe(['BTC-PERP', 'NVDA-PERP', 'XAU-SWAP']);
    await until(() => fake.subscribed('C-CMD-XAUS-USDC-0'));
    fake.tick();
    await until(() => seen.prices.length === 3);
    fake.dropAll();
    await until(() => subscribedOn(1).length === 1 && fake.subscribed('P-BTC-USDC-3600'));
    expect(real(subscribedOn(1)[0].instruments).map(priceKey).sort()).toEqual(['C-CMD-XAUS-USDC-0', 'P-BTC-USDC-3600', 'P-RWA/EQY-NVDA-USDC']);
    expect(seen.states.map(([s]) => s)).toEqual(['connecting', 'open', 'reconnecting', 'connecting', 'open']);
    expect(seen.states[2][1]).toMatchObject({ attempt: 1, delayMs: 100 });
    fake.tick('101');
    await until(() => seen.prices.length === 6);
    expect(stream.last('BTC-PERP')!.markPrice).toBe('101');
    expect(sentWhenOpen.length).toBe(2);
  });

  it('renews a connection that went silent; heartbeats keep one alive; the new connection is subscribed', async () => {
    stream = new VariationalPriceStream({ url: fake.url, silenceMs: 300, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    const beats: Array<string | undefined> = [];
    stream.on('heartbeat', (t) => beats.push(t));
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    const beat = setInterval(() => fake.heartbeat(), 50);
    await sleep(700);
    clearInterval(beat);
    expect(seen.states.map(([s]) => s)).toEqual(['connecting', 'open']);
    expect(beats[0]).toBe('2026-12-12T07:25:03.487848715Z');
    await until(() => seen.states.some(([s]) => s === 'reconnecting'));
    expect(seen.states.find(([s]) => s === 'reconnecting')![1]).toMatchObject({ reason: 'nothing arrived for 300 ms' });
    await until(() => fake.sockets.length === 2 && fake.subscribed('P-BTC-USDC-3600'));
    expect(subscribedOn(1).map((r) => real(r.instruments).map(priceKey))).toEqual([['P-BTC-USDC-3600']]);
  });

  it('unsubscribe sends the shape that streamed and forgets its price; the last one lets the connection go', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.subscribe(['BTC-PERP', 'NVDA-PERP']);
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 2);
    stream.unsubscribe('nvda');
    await until(() => fake.received.length === 2);
    expect(fake.received[1]).toEqual({ socket: 0, action: 'unsubscribe', instruments: [{ underlying: 'NVDA', instrument_type: 'perpetual_rwa_future', settlement_asset: 'USDC', kind: 'equity' }], read: true });
    expect(stream.last('NVDA-PERP')).toBeUndefined();
    expect(stream.last('BTC-PERP')).toBeDefined();
    stream.unsubscribe(['BTC-PERP', 'NOTSUBSCRIBED']);
    expect(stream.state).toBe('idle');
    await sleep(250);
    expect(fake.sockets).toHaveLength(1); // no reconnect without subscriptions
    stream.subscribe('ETH');
    await until(() => fake.sockets.length === 2 && fake.subscribed('P-ETH-USDC-3600'));
  });

  it('unsubscribing a symbol still being looked up sends all its shapes; refusals that come later are ignored', async () => {
    stream = new VariationalPriceStream({ url: fake.url });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.holdRefusals = true;
    stream.subscribe('NVDA-PERP');
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    stream.unsubscribe('NVDA-PERP');
    await until(() => fake.received.some((r) => r.action === 'unsubscribe'));
    expect(fake.received.find((r) => r.action === 'unsubscribe')!.instruments.map(priceKey)).toEqual(priceCandidates('NVDA-PERP').map(priceKey));
    fake.release();
    fake.tick();
    await until(() => seen.prices.length === 1);
    expect(fake.subscribed('P-RWA/EQY-NVDA-USDC')).toBe(false);
    expect(seen.rejected).toEqual([]);
    expect(stream.subscriptions().map((s) => s.symbol)).toEqual(['BTC-PERP']);
  });

  it('a symbol served in two shapes: the first to stream is kept, the other is unsubscribed', async () => {
    fake.served.add('P-RWA/EQY-BTC-USDC');
    stream = new VariationalPriceStream({ url: fake.url });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-RWA/EQY-BTC-USDC'));
    fake.tick();
    await until(() => seen.prices.length >= 1);
    await until(() => !fake.subscribed('P-RWA/EQY-BTC-USDC'));
    expect(fake.received.filter((r) => r.action === 'unsubscribe').map((r) => r.instruments.map(priceKey))).toEqual([['P-RWA/EQY-BTC-USDC']]);
    fake.tick();
    await sleep(80);
    expect(seen.prices.map((p) => p.key)).toEqual(['P-BTC-USDC-3600', 'P-BTC-USDC-3600']);
  });

  it('a refused request drops only its own symbols: not those that streamed, not those of messages it never read', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.subscribe(['BTC-PERP', 'NVDA-PERP']);
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 2);
    fake.refuse = (i) => i.underlying === 'BAD';
    let opens = 0;
    stream.on('state', (s) => {
      // right after a reconnect, before any frame: the subscribe again of BTC and NVDA has no answer yet
      if (s === 'open' && ++opens === 1) {
        stream!.subscribe('BAD-PERP');
        stream!.subscribe('ETH-PERP');
      }
    });
    fake.dropAll();
    await until(() => seen.rejected.length === 1);
    expect(seen.rejected[0]).toMatchObject({ symbol: 'BAD-PERP', reason: 'invalid instrument in request' });
    expect(seen.errors).toContain('[variational] price socket: invalid instrument in request');
    await until(() => fake.sockets.length === 3 && fake.subscribed('P-ETH-USDC-3600'));
    expect(subscribedOn(1).map((r) => [r.read, real(r.instruments).length])).toEqual([
      [true, 2],
      [true, 6],
      [false, 6], // ETH's offer came after the refused one and was never read
    ]);
    fake.tick();
    await until(() => stream!.prices().some((p) => p.symbol === 'ETH-PERP'));
    expect(stream.subscriptions().map((s) => s.symbol)).toEqual(['BTC-PERP', 'NVDA-PERP', 'ETH-PERP']);
    expect(seen.rejected).toHaveLength(1);
  });

  it('sends at most 500 instruments a message; when every symbol is refused the connection goes and none is made again', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.subscribe(Array.from({ length: 90 }, (_, n) => `S${n}-PERP`));
    await until(() => seen.rejected.length === 90 && stream!.state === 'idle');
    expect(fake.received.slice(0, 2).map((r) => [r.socket, r.instruments.length])).toEqual([
      [0, 500], // 499 shapes and the probe
      [0, 42],
    ]);
    // the first message left the connection with nothing, so the second was not read: its symbols went out again
    expect(fake.received[1].read).toBe(false);
    expect(fake.received.every((r) => r.instruments.length <= 500)).toBe(true);
    const sockets = fake.sockets.length;
    await sleep(250);
    expect(fake.sockets).toHaveLength(sockets);
  });

  it('takes the smaller message size the socket asks for, and drops nothing for it', async () => {
    fake.maxPerRequest = 4;
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    expect(subscribedOn(0).map((r) => r.instruments.length)).toEqual([7]);
    expect(subscribedOn(1).map((r) => r.instruments.length)).toEqual([4, 4]); // three shapes and the probe each
    expect(seen.rejected).toEqual([]);
    expect(seen.states[2][1].reason).toBe('too many instruments, max 4 per request');
  });

  it('on a new connection the shapes that streamed go first, so a refused offer cannot end it before they are read', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    fake.dropAll();
    stream.subscribe(Array.from({ length: 90 }, (_, n) => `S${n}-PERP`)); // offered while the stream reconnects
    await until(() => seen.rejected.length === 90);
    expect(priceKey(subscribedOn(1)[0].instruments[0])).toBe('P-BTC-USDC-3600');
    expect(stream.subscriptions().map((s) => s.symbol)).toEqual(['BTC-PERP']);
    expect(fake.subscribed('P-BTC-USDC-3600')).toBe(true);
  });

  it('a listener that subscribes a symbol nothing serves on every `open` cannot keep the others from streaming', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.on('state', (s) => {
      if (s === 'open') stream!.subscribe('GONE-PERP');
    });
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600') && seen.rejected.length === 1);
    fake.dropAll();
    await until(() => fake.sockets.length === 2 && fake.subscribed('P-BTC-USDC-3600') && seen.rejected.length === 2);
    fake.tick();
    await until(() => seen.prices.length === 1);
    await sleep(300);
    expect(fake.sockets).toHaveLength(2);
  });

  it('a listener that subscribes or connects while the connection ends leaves no stray reconnect behind', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.on('state', (s) => {
      if (s !== 'reconnecting') return;
      void stream!.connect().catch(() => undefined);
      stream!.subscribe('BTC-PERP'); // already subscribed: nothing more
    });
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.dropAll();
    await until(() => fake.sockets.length === 2 && fake.subscribed('P-BTC-USDC-3600'));
    stream.unsubscribe('BTC-PERP');
    expect(stream.state).toBe('idle');
    await sleep(400);
    expect(fake.sockets).toHaveLength(2);
    expect(seen.states.map(([s]) => s)).toEqual(['connecting', 'open', 'reconnecting', 'connecting', 'open', 'idle']);
  });

  it('a listener that subscribes when the stream goes idle opens it again, and every listener sees the states in order', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const first: string[] = [];
    const second: string[] = [];
    stream.on('state', (s) => {
      first.push(s);
      if (s === 'idle' && first.filter((x) => x === 'idle').length === 1) stream!.subscribe('ETH-PERP');
    });
    stream.on('state', (s) => void second.push(s));
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    stream.unsubscribe('BTC-PERP');
    await until(() => fake.subscribed('P-ETH-USDC-3600'));
    expect(first).toEqual(['connecting', 'open', 'idle', 'connecting', 'open']);
    expect(second).toEqual(first);
  });

  it('subscribe() after close() opens a connection again with the same subscriptions', async () => {
    stream = new VariationalPriceStream({ url: fake.url });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    stream.close();
    expect(stream.state).toBe('closed');
    expect(stream.subscribe('BTC-PERP')).toEqual(['BTC-PERP']);
    await until(() => fake.sockets.length === 2 && fake.subscribed('P-BTC-USDC-3600'));
    expect(stream.state).toBe('open');
    expect(subscribedOn(1).map((r) => real(r.instruments).map(priceKey))).toEqual([['P-BTC-USDC-3600']]);
  });

  it('the wait between retries doubles and starts over once a connection delivers a price; it is never below 100 ms', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 0, maxReconnectDelayMs: 250 });
    const seen = watch(stream);
    const retries = () => seen.states.filter(([s]) => s === 'reconnecting').map(([, i]) => [i.attempt, i.delayMs]);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    fake.dropOnConnect = true;
    fake.dropAll();
    await until(() => retries().length === 3);
    fake.dropOnConnect = false;
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 2);
    fake.dropAll();
    await until(() => retries().length === 4);
    expect(retries()).toEqual([
      [1, 100],
      [2, 200],
      [3, 250],
      [1, 100],
    ]);
  });

  it('every listener gets each event, also when one before it throws; with or without an error listener', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const errors: string[] = [];
    const prices: string[] = [];
    stream.on('state', (state) => {
      if (state === 'reconnecting') throw new Error('a state listener that throws');
    });
    stream.on('price', () => {
      throw new Error('a price listener that throws');
    });
    stream.on('price', (p) => void prices.push(p.markPrice));
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => prices.length === 1); // no error listener yet: nothing thrown out of the socket
    stream.on('error', (e) => void errors.push(e.message));
    fake.tick('100.7');
    await until(() => errors.includes('a price listener that throws') && prices.length === 2);
    fake.dropAll();
    await until(() => errors.includes('a state listener that throws'));
    await until(() => fake.sockets.length === 2 && fake.subscribed('P-BTC-USDC-3600')); // the reconnect was still made
  });

  it('last() and prices() keep the latest price; with maxAgeMs only a recent one', async () => {
    stream = new VariationalPriceStream({ url: fake.url });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    expect(stream.last('BTC-PERP', 10_000)).toBeDefined();
    await sleep(80);
    expect(stream.last('BTC-PERP', 50)).toBeUndefined();
    expect(stream.prices(50)).toEqual([]);
    expect(stream.prices()).toHaveLength(1);
    expect(stream.last('BTC-PERP')).toBe(seen.prices[0]);
  });

  it('close() ends it: no reconnect, and a frame on its way is not handled', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    const socket = (stream as unknown as { ws: import('ws').WebSocket }).ws;
    stream.close();
    socket.emit('message', Buffer.from(JSON.stringify({ channel: 'instrument_price:P-BTC-USDC-3600', pricing: { price: '999', underlying_price: '999' } })));
    await sleep(250);
    expect(seen.prices).toHaveLength(1);
    expect(stream.state).toBe('closed');
    expect(fake.sockets).toHaveLength(1);
    expect(stream.last('BTC-PERP')!.markPrice).toBe('100.5'); // kept after close
  });

  it('the refused message is the first without an answer: a symbol given in full before it is not blamed', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    fake.refuse = (i) => i.underlying === 'BAD';
    stream.subscribe({ underlying: 'BTC', instrument_type: 'perpetual_future', settlement_asset: 'USDC', funding_interval_s: 3600 });
    await until(() => fake.subscribed('P-BTC-USDC-3600')); // subscribed, no frame yet: only its probe says it was read
    stream.subscribe('BAD-PERP');
    await until(() => seen.rejected.length === 1);
    expect(seen.rejected[0]).toMatchObject({ symbol: 'BAD-PERP', reason: 'invalid instrument in request' });
    await until(() => fake.sockets.length === 2 && fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    expect(stream.subscriptions().map((s) => s.symbol)).toEqual(['BTC-PERP']);
  });

  it('several symbols in a refused message go alone on the next connection, and only the one at fault is dropped', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    fake.refuse = (i) => i.underlying === 'BAD';
    stream.subscribe(['ETH-PERP', 'BAD-PERP', 'NVDA-PERP']); // one message
    await until(() => seen.rejected.length === 1);
    expect(seen.rejected[0]).toMatchObject({ symbol: 'BAD-PERP', reason: 'invalid instrument in request' });
    expect(subscribedOn(0).map((r) => real(r.instruments).length)).toEqual([18]);
    // on the next connection each went alone: ETH, then BAD (refused), and NVDA's was not read
    expect(subscribedOn(1).map((r) => [r.read, [...new Set(real(r.instruments).map((i: { underlying: string }) => i.underlying))]])).toEqual([
      [true, ['ETH']],
      [true, ['BAD']],
      [false, ['NVDA']],
    ]);
    await until(() => fake.subscribed('P-ETH-USDC-3600') && fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 2);
    expect(stream.subscriptions().map((s) => s.symbol).sort()).toEqual(['ETH-PERP', 'NVDA-PERP']);
    expect(seen.rejected).toHaveLength(1);
  });

  it('when the socket starts refusing a shape that streamed, that symbol alone is dropped', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.subscribe(['BTC-PERP', 'NVDA-PERP']);
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 2);
    fake.refuse = (i) => i.underlying === 'BTC';
    fake.dropAll();
    await until(() => seen.rejected.length === 1);
    expect(seen.rejected[0]).toMatchObject({ symbol: 'BTC-PERP', reason: 'invalid instrument in request' });
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 3);
    expect(stream.subscriptions().map((s) => s.symbol)).toEqual(['NVDA-PERP']);
  });

  it('a symbol re-offered with the one shape still open is not blamed for the refused message after it', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    const entries = (stream as unknown as { entries: Map<string, { candidates: Map<string, unknown> }> }).entries;
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    stream.subscribe('NVDA-PERP');
    await until(() => entries.get('NVDA-PERP')?.candidates.size === 1); // five shapes refused, no frame yet
    fake.refuse = (i) => i.underlying === 'BAD';
    let opens = 0;
    stream.on('state', (s) => {
      if (s === 'open' && ++opens === 1) stream!.subscribe('BAD-PERP');
    });
    fake.dropAll();
    await until(() => seen.rejected.length === 1);
    expect(seen.rejected[0].symbol).toBe('BAD-PERP');
    expect(subscribedOn(1).map((r) => real(r.instruments).map(priceKey))).toEqual([['P-BTC-USDC-3600'], ['P-RWA/EQY-NVDA-USDC'], priceCandidates('BAD').map(priceKey)]);
    await until(() => fake.sockets.length === 3 && fake.subscribed('P-RWA/EQY-NVDA-USDC') && fake.subscribed('P-BTC-USDC-3600'));
    expect(stream.subscriptions().map((s) => s.symbol)).toEqual(['BTC-PERP', 'NVDA-PERP']);
  });

  it('a frame of an earlier subscribe of the same shape does not count as an answer to the new message', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.subscribe(['BTC-PERP', 'NVDA-PERP']); // NVDA keeps the connection when BTC goes
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 2);
    fake.refuse = (i) => i.underlying === 'BAD';
    stream.unsubscribe('BTC-PERP');
    stream.subscribe(['BTC-PERP', 'BAD-PERP']);
    stream.subscribe('ETH-PERP');
    expect(fake.sockets).toHaveLength(1);
    // a BTC frame of the first subscribe, still on its way when the new messages left
    (stream as unknown as { handle(t: string): void }).handle(JSON.stringify({ channel: 'instrument_price:P-BTC-USDC-3600', pricing: { price: '100.5', underlying_price: '100.6' } }));
    await until(() => seen.rejected.length === 1);
    expect(seen.rejected[0].symbol).toBe('BAD-PERP');
    await until(() => fake.subscribed('P-ETH-USDC-3600') && fake.subscribed('P-BTC-USDC-3600'));
    expect(stream.subscriptions().map((s) => s.symbol).sort()).toEqual(['BTC-PERP', 'ETH-PERP', 'NVDA-PERP']);
    expect(seen.rejected).toHaveLength(1);
  });

  it('should the socket start refusing the probe, the stream asks it alone, goes on without it and keeps its symbols', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.subscribe(['BTC-PERP', 'NVDA-PERP']);
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 2);
    fake.refuse = (i) => /^ACKPROBE/.test(i.underlying);
    fake.dropAll();
    await until(() => fake.sockets.length === 4 && fake.subscribed('P-BTC-USDC-3600') && fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    expect(subscribedOn(1).map((r) => r.instruments.length)).toEqual([3]); // two shapes and the probe: refused
    expect(subscribedOn(2).map((r) => r.instruments.map((i: { underlying: string }) => i.underlying))).toEqual([['ACKPROBE3']]); // the probe alone: refused
    expect(subscribedOn(3).map((r) => r.instruments.length)).toEqual([2]); // no probe any more
    stream.subscribe('ETH-PERP');
    await until(() => fake.subscribed('P-ETH-USDC-3600'));
    expect(subscribedOn(3).at(-1)!.instruments.map(priceKey)).toEqual(priceCandidates('ETH').map(priceKey));
    fake.tick();
    await until(() => seen.prices.length === 5);
    expect(seen.rejected).toEqual([]);
  });

  it('should the socket start refusing a shape that streamed, the probe is asked alone and only that symbol is dropped', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    stream.subscribe(['NVDA-PERP', 'BTC-PERP']); // NVDA first: a guess would blame it
    await until(() => fake.subscribed('P-BTC-USDC-3600') && fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 2);
    fake.refuse = (i) => i.underlying === 'BTC';
    fake.dropAll();
    await until(() => seen.rejected.length === 1);
    expect(seen.rejected[0]).toMatchObject({ symbol: 'BTC-PERP', reason: 'invalid instrument in request' });
    // the probe alone first, answered; then each symbol alone on the next connection
    expect(subscribedOn(2).map((r) => [r.read, r.instruments.map((i: { underlying: string }) => i.underlying)])).toEqual([[true, ['ACKPROBE3']]]);
    expect(subscribedOn(3).map((r) => r.instruments.map((i: { underlying: string }) => i.underlying))).toEqual([
      ['NVDA', 'ACKPROBE4'],
      ['BTC', 'ACKPROBE5'],
    ]);
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 3);
    expect(stream.subscriptions().map((s) => s.symbol)).toEqual(['NVDA-PERP']);
    expect(seen.rejected).toHaveLength(1);
  });

  it('the trust a probe check gives covers the symbols it sent alone, not what comes after them', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100, maxReconnectDelayMs: 200 });
    const seen = watch(stream);
    stream.subscribe(['NVDA-PERP', 'BTC-PERP']);
    await until(() => fake.subscribed('P-BTC-USDC-3600') && fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    fake.tick();
    await until(() => seen.prices.length === 2);
    fake.refuse = (i) => i.underlying === 'BTC';
    fake.dropAll();
    await until(() => seen.rejected.length === 1 && fake.subscribed('P-RWA/EQY-NVDA-USDC'));
    // NVDA went alone and was read, no frame yet: now the socket starts refusing the probe
    fake.refuse = (i) => /^ACKPROBE/.test(i.underlying);
    fake.dropAll();
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC') && subscribedOn(fake.sockets.length - 1).some((r) => r.instruments.length === 1 && r.instruments[0].underlying === 'NVDA'));
    fake.tick();
    await until(() => seen.prices.length === 3);
    expect(seen.rejected.map((r) => r.symbol)).toEqual(['BTC-PERP']);
  });

  it('a refused request ends the connection from this side too, should the socket ever keep it', async () => {
    fake.closeOnRefusal = false;
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 100 });
    const seen = watch(stream);
    fake.refuse = (i) => i.underlying === 'BAD';
    stream.subscribe(['ETH-PERP', 'BAD-PERP']);
    await until(() => seen.rejected.length === 1);
    expect(seen.rejected[0].symbol).toBe('BAD-PERP');
    // the socket kept both connections that refused a request; the stream ended them itself and went on
    await until(() => fake.sockets.length === 3 && fake.sockets.slice(0, 2).every((s) => s.readyState === s.CLOSED) && fake.subscribed('P-ETH-USDC-3600'));
    fake.tick();
    await until(() => seen.prices.length === 1);
    expect(seen.prices[0].symbol).toBe('ETH-PERP');
  });

  it('every subscribe message ends with its own probe; no symbol or instrument may take its name', async () => {
    stream = new VariationalPriceStream({ url: fake.url });
    watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    stream.subscribe(['NVDA-PERP', 'XAU-SWAP']);
    await until(() => fake.subscribed('P-RWA/EQY-NVDA-USDC') && fake.subscribed('C-CMD-XAUS-USDC-0'));
    const subs = fake.received.filter((r) => r.action === 'subscribe');
    expect(subs.map((r) => r.instruments.at(-1).underlying)).toEqual(['ACKPROBE1', 'ACKPROBE2']);
    expect(subs.flatMap((r) => r.instruments.slice(0, -1)).some((i: { underlying: string }) => /^ACKPROBE/.test(i.underlying))).toBe(false);
    expect(() => stream!.subscribe('ackprobe7')).toThrow(/probe/);
    expect(() => stream!.subscribe({ underlying: 'ACKPROBE7', instrument_type: 'perpetual_future', settlement_asset: 'USDC', funding_interval_s: 3600 })).toThrow(/probe/);
  });

  it('a wait longer than a timer can hold is cut to the longest one, never fired at once', async () => {
    stream = new VariationalPriceStream({ url: fake.url, minReconnectDelayMs: 3e9, silenceMs: 3e9, connectTimeoutMs: 3e9 });
    const seen = watch(stream);
    stream.subscribe('BTC-PERP');
    await until(() => fake.subscribed('P-BTC-USDC-3600'));
    fake.dropAll();
    await until(() => seen.states.some(([s]) => s === 'reconnecting'));
    expect(seen.states.find(([s]) => s === 'reconnecting')![1].delayMs).toBe(2 ** 31 - 1);
    await sleep(200);
    expect(fake.sockets).toHaveLength(1);
    expect(seen.errors).toEqual([]);
  });

  it('refuses an address ws would not take, and tells error monitors too', async () => {
    for (const url of ['wss://host.invalid/prices#x', 'ws://[::1', 'http://host.invalid/prices']) expect(() => new VariationalPriceStream({ url }), url).toThrow(/ws:\/\//);
    stream = new VariationalPriceStream({ url: 'ws://127.0.0.1:1/prices', reconnect: false });
    const monitored: string[] = [];
    (stream as EventEmitter).on(EventEmitterMonitor, (e: Error) => void monitored.push(e.message));
    stream.subscribe('BTC-PERP');
    await until(() => stream!.state === 'closed');
    expect(monitored.some((m) => m.startsWith('[variational] price socket: connect'))).toBe(true);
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

  it('connect() made while a connection closes rejects when the stream does not reconnect', async () => {
    const s = new VariationalPriceStream({ url: fake.url });
    const internals = s as unknown as { ws?: { readyState: number }; conn: { opened: boolean }; ended(code: number, reason: string): void };
    internals.ws = { readyState: 2 }; // CLOSING: the close frame is in, the close event not yet
    internals.conn.opened = true;
    const waiting = s.connect();
    internals.ended(1000, '');
    await expect(waiting).rejects.toThrow(/connection ended/);
    expect(s.state).toBe('idle');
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

  it('fails at once when the socket cannot be reached', async () => {
    const stream = new VariationalPriceStream({ url: 'ws://127.0.0.1:1/prices' });
    const started = Date.now();
    const err = await streamPrices(stream, ['BTC-PERP'], { count: 1 }, () => undefined).catch((e) => e);
    expect(err).toBeInstanceOf(ActionableError);
    expect((err as Error).message).toMatch(/^cannot reach the price socket: no connection/);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(stream.state).toBe('closed');
  });

  it('stops after --duration', async () => {
    const stream = new VariationalPriceStream({ url: fake.url });
    const started = Date.now();
    await streamPrices(stream, ['BTC-PERP'], { duration: 1 }, () => undefined);
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(stream.state).toBe('closed');
  });

  it('refuses a symbol that cannot be one, --env testnet and a --duration no timer can wait, before any connection', async () => {
    const run = async (...args: string[]) => {
      const program = new Command('2oolkit').exitOverride().configureOutput({ writeErr: (s) => void errs.push(s), writeOut: () => undefined });
      registerVariationalCommands(program.command('variational'));
      await program.parseAsync(['node', '2oolkit', 'variational', ...args]).catch((e: Error) => void errs.push(e.message));
    };
    await run('stream', 'prices', 'BTC/USD');
    expect(errs.join('\n')).toMatch(/looks like BTC-PERP/);
    expect(process.exitCode).toBe(1);
    errs.length = 0;
    await run('--env', 'testnet', 'stream', 'prices', 'BTC-PERP');
    expect(errs.join('\n')).toMatch(/mainnet prices only/);
    errs.length = 0;
    await run('stream', 'prices', 'BTC-PERP', '--duration', '2147484');
    expect(errs.join('\n')).toMatch(/duration must be from 1 to 2147483/);
    const stream = new VariationalPriceStream({ url: fake.url });
    await expect(streamPrices(stream, ['BTC-PERP'], { duration: 2147484 }, () => undefined)).rejects.toThrow(/--duration must be/);
    await expect(streamPrices(stream, ['BTC-PERP'], { count: 0 }, () => undefined)).rejects.toThrow(/--count must be/);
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
