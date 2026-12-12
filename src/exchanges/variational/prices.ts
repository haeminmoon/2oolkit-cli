import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { dropFurtherFrames, guarded, isObject } from '../../core/ws-guard';
import { VARIATIONAL_PRICES_URL } from './constants';

/**
 * Mark and index prices from the price socket of the Omni web app.
 *
 * This is not the Omni API. The Omni API has no WebSocket yet ("a websocket API will be released after early
 * access"), and its `GET /v1/tickers` is signed and spends weight from a budget of 60 a minute. The web app gets its
 * prices from this socket, which needs no key, login or cookie. Variational does not document it and may change or
 * close it at any time: move to the official stream once there is one. What is here was read in the web app
 * (omni-v3.22.2) and checked against the live socket on 2026-12-12 (COVERAGE.md, "Not in the official docs").
 *
 *   const prices = new VariationalPriceStream();
 *   prices.on('price', (p) => console.log(p.symbol, p.markPrice, p.indexPrice, p.timestamp));
 *   prices.on('rejected', (r) => console.error(r.symbol, r.reason));
 *   prices.subscribe(['BTC-PERP', 'NVDA-PERP', 'XAU-SWAP']);
 *   prices.last('BTC-PERP'); // the latest value and when it arrived
 *
 * The socket:
 *   → {"action":"subscribe"|"unsubscribe","instruments":[instrument, …]}        at most 500 instruments a message
 *   ← {"channel":"instrument_price:<key>","pricing":{"price","underlying_price","timestamp",…}}  about once a second each
 *   ← {"type":"heartbeat","timestamp"}                                            about every 5 seconds
 *   ← plain text. "unsupported instrument: <key>" refuses that instrument only. "invalid instrument in request",
 *     "unexpected request format" and "too many instruments, max 500 per request" refuse the whole request and close
 *     the connection with every subscription on it. "no subscriptions open, closing connection" follows the last
 *     unsubscribe or refusal.
 *
 * `pricing.price` is the mark price, `pricing.underlying_price` the index price. The channel has no bid or ask; the
 * legacy stats carry quoted spreads to estimate them from (`quoteSpread` in stats.ts).
 *
 * A symbol is given as the Omni API names it (`BTC-PERP`, `NVDA-PERP`, `XAU-SWAP`; `BTC` means `BTC-PERP`). The socket
 * names an instrument by its kind, which a symbol does not tell: a crypto perpetual, a perpetual on a stock, ETF,
 * commodity, index or currency (named with that asset class), or a swap (named by a product code such as `XAUS` or
 * `USOILP`). So the first subscribe of a symbol offers every shape it can have, in one request: the socket refuses
 * the shapes it does not serve, one by one, and streams the one it does. That shape is kept and is the only one
 * subscribed again after a reconnect. A symbol whose every shape was refused is dropped with a `rejected` event.
 */

export const VARIATIONAL_ASSET_CLASSES = ['equity', 'etf', 'commodity', 'index', 'fx'] as const;
export type VariationalAssetClass = (typeof VARIATIONAL_ASSET_CLASSES)[number];

/** The code a channel key carries for an asset class (web app: `P-RWA/EQY-NVDA-USDC`, `C-CMD-XAUS-USDC-0`). */
const CLASS_CODE: Record<VariationalAssetClass, string> = { equity: 'EQY', etf: 'ETF', commodity: 'CMD', index: 'IDX', fx: 'FX' };
const CLASS_OF_CODE = new Map(Object.entries(CLASS_CODE).map(([cls, code]) => [code, cls as VariationalAssetClass]));

/**
 * A crypto perpetual is subscribed with this funding interval, whatever interval its funding is paid at (the web app
 * sends 3600 for every one). Any other value makes the socket close the connection ("invalid instrument in request").
 */
export const VARIATIONAL_PRICE_PERP_INTERVAL = 3600;
/** Instruments per subscribe message; one more and the socket closes the connection ("too many instruments"). */
export const VARIATIONAL_PRICE_MAX_PER_MESSAGE = 500;

const CHANNEL_PREFIX = 'instrument_price:';
/** Underlyings seen on 2026-12-12: capitals, digits and `_` (`1INCH`, `RE_ETH`); the socket is case-sensitive. */
const UNDERLYING = /^[A-Z0-9_]{1,32}$/;
const SYMBOL = /^[A-Z0-9_]{1,31}-(PERP|SWAP)$/;

/** One instrument as the price socket names it. */
export type VariationalPriceInstrument =
  | { underlying: string; instrument_type: 'perpetual_future'; settlement_asset: 'USDC'; funding_interval_s: 3600 }
  | { underlying: string; instrument_type: 'perpetual_rwa_future'; settlement_asset: 'USDC'; kind: VariationalAssetClass }
  | { underlying: string; instrument_type: 'swap'; settlement_asset: 'USDC'; kind: VariationalAssetClass; funding_interval_s: 0 };

const perp = (underlying: string): VariationalPriceInstrument => ({ underlying, instrument_type: 'perpetual_future', settlement_asset: 'USDC', funding_interval_s: 3600 });
const rwa = (underlying: string, kind: VariationalAssetClass): VariationalPriceInstrument => ({ underlying, instrument_type: 'perpetual_rwa_future', settlement_asset: 'USDC', kind });
const swap = (underlying: string, kind: VariationalAssetClass): VariationalPriceInstrument => ({ underlying, instrument_type: 'swap', settlement_asset: 'USDC', kind, funding_interval_s: 0 });

/** `btc` → `BTC-PERP`, `xau-swap` → `XAU-SWAP`. Throws for anything that cannot be an Omni symbol. */
export function normalizePriceSymbol(symbol: string): string {
  const s = String(symbol).trim().toUpperCase();
  const full = /-(PERP|SWAP)$/.test(s) ? s : `${s}-PERP`;
  if (!SYMBOL.test(full)) throw new Error(`a Variational symbol looks like BTC-PERP, NVDA-PERP or XAU-SWAP, got "${symbol}"`);
  return full;
}

/**
 * Every shape a symbol can have on the socket, crypto first. A perpetual is a crypto perpetual or a perpetual on one
 * of the five asset classes; a swap's product code is its base with `S` or `P` (`XAUS`, `USOILP`), in one of the
 * classes. On 2026-12-12 the socket served exactly one shape of each of the 600 listings.
 */
export function priceCandidates(symbol: string): VariationalPriceInstrument[] {
  const s = normalizePriceSymbol(symbol);
  const base = s.slice(0, s.lastIndexOf('-'));
  if (s.endsWith('-PERP')) return [perp(base), ...VARIATIONAL_ASSET_CLASSES.map((kind) => rwa(base, kind))];
  return ['S', 'P'].flatMap((suffix) => VARIATIONAL_ASSET_CLASSES.map((kind) => swap(base + suffix, kind)));
}

/** The channel key of an instrument (the channel is `instrument_price:` + key), as the web app builds it. */
export function priceKey(i: VariationalPriceInstrument): string {
  switch (i.instrument_type) {
    case 'perpetual_future':
      return `P-${i.underlying}-USDC-${i.funding_interval_s}`;
    case 'perpetual_rwa_future':
      return `P-RWA/${CLASS_CODE[i.kind]}-${i.underlying}-USDC`;
    case 'swap':
      return `C-${CLASS_CODE[i.kind]}-${i.underlying}-USDC-${i.funding_interval_s}`;
  }
}

/** A channel key (with or without `instrument_price:`) back to its instrument; undefined for any other shape. */
export function priceInstrumentFromKey(key: string): VariationalPriceInstrument | undefined {
  const k = key.startsWith(CHANNEL_PREFIX) ? key.slice(CHANNEL_PREFIX.length) : key;
  let m = /^P-RWA\/([A-Z]+)-([A-Z0-9_]{1,32})-USDC$/.exec(k);
  if (m) return CLASS_OF_CODE.has(m[1]) ? rwa(m[2], CLASS_OF_CODE.get(m[1])!) : undefined;
  m = /^C-([A-Z]+)-([A-Z0-9_]{2,32})-USDC-0$/.exec(k);
  if (m) return CLASS_OF_CODE.has(m[1]) ? swap(m[2], CLASS_OF_CODE.get(m[1])!) : undefined;
  m = /^P-([A-Z0-9_]{1,32})-USDC-3600$/.exec(k);
  return m ? perp(m[1]) : undefined;
}

/** The Omni API symbol of an instrument: `BTC-PERP`, `NVDA-PERP`; a swap's product code without its last letter (`XAUS` → `XAU-SWAP`). */
export function priceSymbolOf(i: VariationalPriceInstrument): string {
  return i.instrument_type === 'swap' ? `${i.underlying.slice(0, -1)}-SWAP` : `${i.underlying}-PERP`;
}

/**
 * A copy of an instrument with only the fields the socket takes. Throws for what it would refuse, and above all for
 * what would make it close the connection (a crypto perpetual with another interval, an unknown asset class).
 */
export function checkPriceInstrument(input: VariationalPriceInstrument): VariationalPriceInstrument {
  if (!isObject(input)) throw new Error('a price instrument is an object');
  const i = input as Record<string, unknown>;
  const underlying = i.underlying;
  if (typeof underlying !== 'string' || !UNDERLYING.test(underlying)) throw new Error(`instrument underlying must be 1-32 capitals, digits or "_", got ${JSON.stringify(underlying)}`);
  if (i.settlement_asset !== 'USDC') throw new Error('instrument settlement_asset must be "USDC"');
  const kind = i.kind as VariationalAssetClass;
  const classOk = (VARIATIONAL_ASSET_CLASSES as readonly unknown[]).includes(kind);
  switch (i.instrument_type) {
    case 'perpetual_future':
      if (i.funding_interval_s !== VARIATIONAL_PRICE_PERP_INTERVAL) throw new Error(`a perpetual_future is subscribed with funding_interval_s 3600 (any other value closes the connection)`);
      return perp(underlying);
    case 'perpetual_rwa_future':
      if (!classOk) throw new Error(`instrument kind must be one of ${VARIATIONAL_ASSET_CLASSES.join(', ')}`);
      return rwa(underlying, kind);
    case 'swap':
      if (!classOk) throw new Error(`instrument kind must be one of ${VARIATIONAL_ASSET_CLASSES.join(', ')}`);
      if (i.funding_interval_s !== 0) throw new Error('a swap is subscribed with funding_interval_s 0');
      if (underlying.length < 2) throw new Error('a swap underlying is its product code, e.g. XAUS');
      return swap(underlying, kind);
    default:
      throw new Error('instrument_type must be perpetual_future, perpetual_rwa_future or swap');
  }
}

/** A symbol (`BTC-PERP`, `BTC`, `XAU-SWAP`) or an instrument named in full. */
export type VariationalPriceTarget = string | VariationalPriceInstrument;

export interface VariationalPrice {
  /** Omni API symbol: `BTC-PERP`, `XAU-SWAP`. */
  symbol: string;
  /** The underlying as the socket names it: `BTC`, `NVDA`, a swap's product code (`XAUS`). */
  underlying: string;
  /** Channel key without `instrument_price:`, e.g. `P-BTC-USDC-3600`. */
  key: string;
  /** `pricing.price`: the mark price. */
  markPrice: string;
  /** `pricing.underlying_price`: the index price. */
  indexPrice: string;
  /**
   * `pricing.timestamp` (ISO 8601, microseconds): when it was priced. A closed market keeps being sent every second
   * with its last price and that price's time, so this, not `receivedAt`, says how old a price is.
   */
  timestamp?: string;
  /** `timestamp` in epoch milliseconds. */
  timestampMs?: number;
  /** Epoch milliseconds when this frame arrived. */
  receivedAt: number;
  /** The whole `pricing` object as sent (also `native_price`, `delta`, `gamma`, `theta`, `vega`, `rho`, `iv`, `interest_rate`). */
  pricing: Readonly<Record<string, unknown>>;
}

/**
 * `idle`: no connection, nothing subscribed. `connecting`, `open`. `reconnecting`: the connection ended and another
 * is made after `delayMs`. `closed`: close() was called, or the connection ended with `reconnect: false`.
 */
export type VariationalPriceStreamState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface VariationalPriceStateInfo {
  /** reconnecting: the number of this retry, 1 for the first. */
  attempt?: number;
  /** reconnecting: milliseconds until it is made. */
  delayMs?: number;
  /** The close code of the connection that ended. */
  code?: number;
  /** Why it ended: the server's text, a timeout, nothing arriving. */
  reason?: string;
}

export interface VariationalPriceRejection {
  symbol: string;
  reason: string;
  /** The channel keys that were offered for the symbol. */
  keys: string[];
}

export interface VariationalPriceStreamOptions {
  /** Default `VARIATIONAL_PRICES_URL` (production; there is no test socket). */
  url?: string;
  /** An `Origin` header to send. The socket does not ask for one (2026-12-12); none by default. */
  origin?: string;
  /**
   * Renew the connection when nothing arrived for this long (a price or a heartbeat, which comes about every 5 s).
   * Default 10 000 ms, as the web app does; 0 turns it off.
   */
  silenceMs?: number;
  /** Give up an opening handshake after this long. Default 10 000 ms. */
  connectTimeoutMs?: number;
  /** The first retry waits this long, each next one twice as long up to `maxReconnectDelayMs`. Default 1 000 ms. */
  minReconnectDelayMs?: number;
  /** Default 30 000 ms. */
  maxReconnectDelayMs?: number;
  /** Reconnect and subscribe again when the connection ends. Default true. */
  reconnect?: boolean;
}

/** Texts with which the socket refuses a whole request and closes the connection (2026-12-12). */
const REQUEST_REFUSALS = ['invalid instrument in request', 'unexpected request format', 'too many instruments'];
const NO_SUBSCRIPTIONS = 'no subscriptions open, closing connection';
const UNSUPPORTED = /^unsupported instrument: (\S+)$/;

interface Entry {
  symbol: string;
  /** Shapes not refused yet, by key; the socket serves one of them. */
  candidates: Map<string, VariationalPriceInstrument>;
  /** Every key offered for the symbol. */
  offered: string[];
  /** The shape that streams, from its first frame on. */
  resolved?: { key: string; instrument: VariationalPriceInstrument };
}

/** What one connection did: symbols subscribed on it, those that had a frame on it, a request it refused, why it ended. */
interface Connection {
  opened: boolean;
  delivered: boolean;
  sent: Set<string>;
  confirmed: Set<string>;
  refusal?: string;
  endReason?: string;
}

const newConnection = (): Connection => ({ opened: false, delivered: false, sent: new Set(), confirmed: new Set() });

export interface VariationalPriceStream {
  on(event: 'price', listener: (price: VariationalPrice) => void): this;
  on(event: 'state', listener: (state: VariationalPriceStreamState, info: VariationalPriceStateInfo) => void): this;
  on(event: 'rejected', listener: (rejection: VariationalPriceRejection) => void): this;
  on(event: 'heartbeat', listener: (timestamp: string | undefined) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  once(event: 'price', listener: (price: VariationalPrice) => void): this;
  once(event: 'state', listener: (state: VariationalPriceStreamState, info: VariationalPriceStateInfo) => void): this;
  once(event: 'rejected', listener: (rejection: VariationalPriceRejection) => void): this;
  once(event: 'heartbeat', listener: (timestamp: string | undefined) => void): this;
  once(event: 'error', listener: (err: Error) => void): this;
}

/**
 * Events: `price` (VariationalPrice), `state` (state, info), `rejected` (a symbol the socket does not serve, dropped),
 * `heartbeat` (server time), `error` (emitted only while someone listens: a process without an error listener keeps
 * running). The latest price of every symbol is kept: `last(symbol)`, `prices()`.
 *
 * `subscribe` connects when needed; every subscription is sent again after a reconnect. The connection is renewed when
 * nothing arrived for `silenceMs`. With nothing subscribed the stream lets its connection go (`idle`) until the next
 * subscribe. `close()` ends it; `connect()` or `subscribe()` open it again with the same subscriptions.
 */
export class VariationalPriceStream extends EventEmitter {
  readonly url: string;
  /** Epoch milliseconds of the last frame of any kind. */
  lastMessageAt?: number;

  private readonly opts: VariationalPriceStreamOptions;
  private ws?: WebSocket;
  private current: VariationalPriceStreamState = 'idle';
  private readonly entries = new Map<string, Entry>();
  /** Channel key → symbol, for every shape still offered and every resolved one. */
  private readonly owners = new Map<string, string>();
  private readonly latest = new Map<string, VariationalPrice>();
  private conn: Connection = newConnection();
  private attempt = 0;
  private closedByUser = false;
  private reconnectTimer?: NodeJS.Timeout;
  private silenceTimer?: NodeJS.Timeout;
  private waiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];

  constructor(opts: VariationalPriceStreamOptions = {}) {
    super();
    this.opts = opts;
    this.url = opts.url ?? VARIATIONAL_PRICES_URL;
  }

  get state(): VariationalPriceStreamState {
    return this.current;
  }

  /**
   * Stream these symbols (or instruments). Returns their symbols. A symbol already subscribed is left as it is.
   * Every target is checked before anything changes: one that cannot be a symbol or a valid instrument throws.
   */
  subscribe(targets: VariationalPriceTarget | VariationalPriceTarget[]): string[] {
    const wanted = (Array.isArray(targets) ? targets : [targets]).map(targetOf);
    const added: Entry[] = [];
    for (const { symbol, candidates } of wanted) {
      if (this.entries.has(symbol)) continue;
      const entry: Entry = { symbol, candidates: new Map(candidates.map((c) => [priceKey(c), c])), offered: candidates.map(priceKey) };
      this.entries.set(symbol, entry);
      for (const key of entry.offered) this.owners.set(key, symbol);
      added.push(entry);
    }
    if (added.length) {
      if (this.ws?.readyState === WebSocket.OPEN) this.sendSubscribe(added);
      else this.start();
    }
    return wanted.map((w) => w.symbol);
  }

  /** Stop streaming these symbols and forget their last prices. The last one lets the connection go (`idle`). */
  unsubscribe(targets: VariationalPriceTarget | VariationalPriceTarget[]): void {
    const symbols = (Array.isArray(targets) ? targets : [targets]).map((t) => targetOf(t).symbol);
    const gone: VariationalPriceInstrument[] = [];
    for (const symbol of symbols) {
      const e = this.entries.get(symbol);
      if (!e) continue;
      gone.push(...(e.resolved ? [e.resolved.instrument] : e.candidates.values()));
      this.forget(e);
    }
    if (!gone.length) return;
    // With nothing left the socket closes the connection by itself; letting it go first keeps a subscribe that
    // follows at once off a connection that is about to end.
    if (this.entries.size === 0) this.stop('idle');
    else this.send('unsubscribe', gone);
  }

  /** Resolves once a connection is open; rejects when this attempt fails (the stream keeps trying while it has subscriptions). */
  connect(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve();
    const opened = new Promise<void>((resolve, reject) => this.waiters.push({ resolve, reject }));
    this.start();
    return opened;
  }

  /** End the connection; no reconnect. Subscriptions and last prices are kept. */
  close(): void {
    this.closedByUser = true;
    this.stop('closed');
  }

  /** The latest price of a symbol, or undefined before its first one. */
  last(symbol: string): VariationalPrice | undefined {
    return this.latest.get(normalizePriceSymbol(symbol));
  }

  /** The latest price of every symbol that has one. */
  prices(): VariationalPrice[] {
    return [...this.latest.values()];
  }

  /** Subscribed symbols; `key` and `instrument` once the socket has streamed the symbol (before that, `pending`). */
  subscriptions(): Array<{ symbol: string; pending: boolean; key?: string; instrument?: VariationalPriceInstrument }> {
    return [...this.entries.values()].map((e) => ({ symbol: e.symbol, pending: !e.resolved, key: e.resolved?.key, instrument: e.resolved?.instrument }));
  }

  // ─── Connection ─────────────────────────────────────────────────────

  private start(): void {
    this.closedByUser = false;
    if (this.ws || this.reconnectTimer) return; // connecting, open, or waiting to retry: subscriptions go out on open
    this.open();
  }

  private open(): void {
    const ws = new WebSocket(this.url, {
      handshakeTimeout: this.opts.connectTimeoutMs ?? 10_000,
      headers: this.opts.origin ? { Origin: this.opts.origin } : {},
    });
    this.ws = ws;
    this.conn = newConnection();
    this.setState('connecting', {});
    // Every socket callback is guarded: what goes wrong in one is reported, never thrown out of it.
    const report = this.reportError;
    ws.on('open', guarded(() => {
      if (this.ws !== ws) return;
      this.conn.opened = true;
      this.lastMessageAt = Date.now();
      this.armSilence(ws);
      this.setState('open', {});
      this.sendSubscribe([...this.entries.values()]);
      const waiters = this.waiters;
      this.waiters = [];
      for (const w of waiters) w.resolve();
    }, report));
    ws.on('message', guarded((data: WebSocket.RawData) => {
      if (this.ws === ws) this.handle(data.toString());
    }, report));
    ws.on('error', guarded((err: Error) => {
      if (this.ws === ws) this.report(new Error(`[variational] price socket: ${err.message}`));
    }, report));
    ws.on('close', guarded((code: number, reason: Buffer) => {
      if (this.ws === ws) this.ended(code, reason.toString());
    }, report));
  }

  private ended(code: number, reason: string): void {
    const conn = this.conn;
    this.ws = undefined;
    this.clearSilence();
    // A refused request closes the connection: what was subscribed on it and had no frame yet is what it refused.
    // Dropping those keeps a reconnect from sending the same request again and again.
    if (conn.refusal) {
      for (const symbol of conn.sent) {
        const e = this.entries.get(symbol);
        if (e && !conn.confirmed.has(symbol)) this.reject(e, conn.refusal);
      }
    }
    const why = conn.endReason ?? conn.refusal ?? (reason || undefined);
    if (!conn.opened) this.failWaiters(new Error(`[variational] price socket: no connection${why ? ` (${why})` : ''}`));
    if (this.closedByUser) return;
    if (this.entries.size === 0) {
      this.setState('idle', { code, reason: why });
      return;
    }
    if (this.opts.reconnect === false) {
      this.setState('closed', { code, reason: why });
      return;
    }
    const delayMs = Math.min(this.opts.maxReconnectDelayMs ?? 30_000, (this.opts.minReconnectDelayMs ?? 1_000) * 2 ** this.attempt);
    this.attempt++;
    this.setState('reconnecting', { attempt: this.attempt, delayMs, code, reason: why });
    // Not unref'd: a program that only streams prices must not end while it waits to reconnect.
    this.reconnectTimer = setTimeout(
      guarded(() => {
        this.reconnectTimer = undefined;
        if (!this.closedByUser && !this.ws) this.open();
      }, this.reportError),
      delayMs,
    );
  }

  /** End the connection without a retry. */
  private stop(state: 'idle' | 'closed'): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.clearSilence();
    const ws = this.ws;
    this.ws = undefined;
    dropFurtherFrames(ws); // frames already on their way are not handled
    if (ws) {
      // its listeners stay: an 'error' from aborting a handshake must have one, and they ignore a socket that is not this.ws
      if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
      else ws.close();
    }
    this.failWaiters(new Error('[variational] price socket closed'));
    this.setState(state, {});
  }

  private armSilence(ws: WebSocket): void {
    this.clearSilence();
    const ms = this.opts.silenceMs ?? 10_000;
    if (ms <= 0) return;
    const check = guarded(() => {
      if (this.ws !== ws) return;
      const quiet = Date.now() - (this.lastMessageAt ?? 0);
      if (quiet >= ms) {
        this.conn.endReason = `nothing arrived for ${ms} ms`;
        ws.terminate(); // 'close' follows, then a reconnect
        return;
      }
      this.silenceTimer = setTimeout(check, ms - quiet);
      this.silenceTimer.unref?.();
    }, this.reportError);
    this.silenceTimer = setTimeout(check, ms);
    this.silenceTimer.unref?.();
  }

  private clearSilence(): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = undefined;
  }

  // ─── Frames ─────────────────────────────────────────────────────────

  private handle(text: string): void {
    this.lastMessageAt = Date.now();
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      this.serverText(text.trim());
      return;
    }
    if (!isObject(msg)) return;
    if (msg.type === 'heartbeat') {
      this.notify('heartbeat', typeof msg.timestamp === 'string' ? msg.timestamp : undefined);
      return;
    }
    if (typeof msg.channel === 'string' && msg.channel.startsWith(CHANNEL_PREFIX)) this.price(msg.channel.slice(CHANNEL_PREFIX.length), msg.pricing);
  }

  private serverText(text: string): void {
    const m = UNSUPPORTED.exec(text);
    if (m) {
      this.refused(m[1]);
      return;
    }
    if (text === NO_SUBSCRIPTIONS) return; // the server closes the connection next
    if (REQUEST_REFUSALS.some((r) => text.startsWith(r))) this.conn.refusal = text;
    this.report(new Error(`[variational] price socket: ${text.slice(0, 200)}`));
  }

  /** "unsupported instrument: <key>": that shape is not served. */
  private refused(key: string): void {
    const symbol = this.owners.get(key);
    const e = symbol === undefined ? undefined : this.entries.get(symbol);
    if (!e) return; // a shape given up when the symbol resolved, or a symbol unsubscribed meanwhile
    if (e.resolved) {
      if (e.resolved.key === key) this.reject(e, `unsupported instrument: ${key}`);
      return;
    }
    e.candidates.delete(key);
    this.owners.delete(key);
    if (e.candidates.size === 0) this.reject(e, e.offered.length > 1 ? 'the price socket serves none of the shapes this symbol can have' : `unsupported instrument: ${key}`);
  }

  private price(key: string, pricing: unknown): void {
    const symbol = this.owners.get(key);
    const e = symbol === undefined ? undefined : this.entries.get(symbol);
    if (!e) return; // unsubscribed (frames still on their way), or never asked for
    if (!isObject(pricing) || typeof pricing.price !== 'string' || typeof pricing.underlying_price !== 'string') {
      this.report(new Error(`[variational] price frame for ${key} without price and underlying_price`));
      return;
    }
    if (!e.resolved) {
      const instrument = e.candidates.get(key);
      if (!instrument) return;
      e.resolved = { key, instrument };
      for (const k of e.candidates.keys()) if (k !== key) this.owners.delete(k);
      e.candidates = new Map([[key, instrument]]);
    } else if (e.resolved.key !== key) return;
    this.conn.confirmed.add(e.symbol);
    if (!this.conn.delivered) {
      this.conn.delivered = true;
      this.attempt = 0; // a connection that delivers prices resets the backoff
    }
    const timestamp = typeof pricing.timestamp === 'string' ? pricing.timestamp : undefined;
    const ms = timestamp === undefined ? NaN : Date.parse(timestamp);
    const p: VariationalPrice = Object.freeze({
      symbol: e.symbol,
      underlying: e.resolved.instrument.underlying,
      key,
      markPrice: pricing.price,
      indexPrice: pricing.underlying_price,
      timestamp,
      timestampMs: Number.isFinite(ms) ? ms : undefined,
      receivedAt: Date.now(),
      pricing: Object.freeze({ ...pricing }),
    });
    this.latest.set(e.symbol, p);
    this.notify('price', p);
  }

  // ─── Bookkeeping ────────────────────────────────────────────────────

  /**
   * Shapes known to stream go first: the socket closes a connection that has no subscription after a request, and a
   * message made only of shapes it refuses would otherwise end the connection before the next message is read.
   */
  private sendSubscribe(entries: Entry[]): void {
    const known = entries.filter((e) => e.resolved).map((e) => e.resolved!.instrument);
    const offered = entries.filter((e) => !e.resolved).flatMap((e) => [...e.candidates.values()]);
    if (this.send('subscribe', [...known, ...offered])) for (const e of entries) this.conn.sent.add(e.symbol);
  }

  private send(action: 'subscribe' | 'unsubscribe', instruments: VariationalPriceInstrument[]): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || instruments.length === 0) return false;
    for (let i = 0; i < instruments.length; i += VARIATIONAL_PRICE_MAX_PER_MESSAGE) {
      ws.send(JSON.stringify({ action, instruments: instruments.slice(i, i + VARIATIONAL_PRICE_MAX_PER_MESSAGE) }));
    }
    return true;
  }

  private forget(e: Entry): void {
    this.entries.delete(e.symbol);
    for (const key of e.offered) if (this.owners.get(key) === e.symbol) this.owners.delete(key);
    this.latest.delete(e.symbol);
  }

  private reject(e: Entry, reason: string): void {
    this.forget(e);
    this.notify('rejected', { symbol: e.symbol, reason, keys: [...e.offered] });
  }

  private failWaiters(err: Error): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w.reject(err);
  }

  private setState(state: VariationalPriceStreamState, info: VariationalPriceStateInfo): void {
    this.current = state;
    this.notify('state', state, info);
  }

  /**
   * Emit without letting a listener's exception through: it is reported instead. The stream's own work goes on after
   * every event (a throwing `state` listener must not keep a reconnect from being scheduled).
   */
  private notify(event: 'price' | 'state' | 'rejected' | 'heartbeat', ...args: unknown[]): void {
    try {
      this.emit(event, ...args);
    } catch (err) {
      this.report(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** `error` is emitted only while someone listens, and an error listener that throws is ignored. */
  private report(err: Error): void {
    if (this.listenerCount('error') === 0) return;
    try {
      this.emit('error', err);
    } catch {
      // an error listener that throws must not end the process either
    }
  }

  private readonly reportError = (err: Error): void => this.report(err);
}

function targetOf(t: VariationalPriceTarget): { symbol: string; candidates: VariationalPriceInstrument[] } {
  if (typeof t === 'string') {
    const symbol = normalizePriceSymbol(t);
    return { symbol, candidates: priceCandidates(symbol) };
  }
  const instrument = checkPriceInstrument(t);
  return { symbol: priceSymbolOf(instrument), candidates: [instrument] };
}
