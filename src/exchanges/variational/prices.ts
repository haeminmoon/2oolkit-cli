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
 *   prices.last('BTC-PERP', 5_000); // the latest price, if it arrived in the last 5 s
 *
 * The socket:
 *   → {"action":"subscribe"|"unsubscribe","instruments":[instrument, …]}        at most 500 instruments a message
 *   ← {"channel":"instrument_price:<key>","pricing":{"price","underlying_price","timestamp",…}}  about once a second each
 *   ← {"type":"heartbeat","timestamp"}                                            about every 5 seconds
 *   ← plain text. "unsupported instrument: <key>" refuses that instrument only. "invalid instrument in request",
 *     "unexpected request format" and "too many instruments, max 500 per request" refuse the whole request, before
 *     anything in it is answered, and close the connection with every subscription on it. A connection left with no
 *     subscription is closed as well (with "no subscriptions open, closing connection" when no other message is
 *     waiting). The socket reads messages in order and nothing after the one that ended the connection.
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
 *
 * Every subscribe message ends with an instrument no listing is (`ACKPROBE<n>`): the socket answers it "unsupported
 * instrument" at once, as it answers any shape it does not serve, which tells that the message was read. So when the
 * socket refuses a request as a whole, the refused message is the first one without that answer, not a guess: a symbol
 * alone in it is dropped with a `rejected` event; several are sent again one per message on the next connection, which
 * tells which one it was. Should the socket ever refuse a message of shapes that streamed before, the probe or one
 * of them is at fault: the next connection sends the probe alone first. Refused, the stream goes on without probes
 * and drops nothing (it then picks a refused message as best it can); answered, those symbols go one per message. A
 * refused request ends the connection. The stream does not offer a dropped symbol again.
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
/** A symbol's base: capitals, digits and `_` (`1INCH`, `RE_ETH`); the socket is case-sensitive. */
const SYMBOL = /^[A-Z0-9_]{1,32}-(PERP|SWAP)$/;
const PERP_UNDERLYING = /^[A-Z0-9_]{1,32}$/;
/** A swap's product code: its base and `S` or `P` (`XAUS`, `USOILP`), as all 19 swaps had it on 2026-12-12. */
const SWAP_UNDERLYING = /^[A-Z0-9_]{1,32}[SP]$/;

/** One instrument as the price socket names it. */
export type VariationalPriceInstrument =
  | { underlying: string; instrument_type: 'perpetual_future'; settlement_asset: 'USDC'; funding_interval_s: 3600 }
  | { underlying: string; instrument_type: 'perpetual_rwa_future'; settlement_asset: 'USDC'; kind: VariationalAssetClass }
  | { underlying: string; instrument_type: 'swap'; settlement_asset: 'USDC'; kind: VariationalAssetClass; funding_interval_s: 0 };

// Frozen: the stream hands its instruments out (subscriptions()) and must not see them changed.
const perp = (underlying: string): VariationalPriceInstrument =>
  Object.freeze({ underlying, instrument_type: 'perpetual_future', settlement_asset: 'USDC', funding_interval_s: 3600 } as const);
const rwa = (underlying: string, kind: VariationalAssetClass): VariationalPriceInstrument =>
  Object.freeze({ underlying, instrument_type: 'perpetual_rwa_future', settlement_asset: 'USDC', kind } as const);
const swap = (underlying: string, kind: VariationalAssetClass): VariationalPriceInstrument =>
  Object.freeze({ underlying, instrument_type: 'swap', settlement_asset: 'USDC', kind, funding_interval_s: 0 } as const);

/** The underlying of the probe that ends every subscribe message (see VariationalPriceStream). */
const PROBE = /^ACKPROBE\d+$/;

/** `btc` → `BTC-PERP`, `xau-swap` → `XAU-SWAP`. Throws for anything that cannot be an Omni symbol. */
export function normalizePriceSymbol(symbol: string): string {
  const s = String(symbol).trim().toUpperCase();
  const full = /-(PERP|SWAP)$/.test(s) ? s : `${s}-PERP`;
  if (!SYMBOL.test(full)) throw new Error(`a Variational symbol looks like BTC-PERP, NVDA-PERP or XAU-SWAP, got "${symbol}"`);
  if (PROBE.test(full.slice(0, full.lastIndexOf('-')))) throw new Error(`${full} is the name of the stream's own probe, not a listing`);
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
  m = /^C-([A-Z]+)-([A-Z0-9_]{1,32}[SP])-USDC-0$/.exec(k);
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
  if (typeof underlying !== 'string') throw new Error('instrument underlying must be a string');
  if (i.settlement_asset !== 'USDC') throw new Error('instrument settlement_asset must be "USDC"');
  const kind = i.kind as VariationalAssetClass;
  const classOk = (VARIATIONAL_ASSET_CLASSES as readonly unknown[]).includes(kind);
  switch (i.instrument_type) {
    case 'perpetual_future':
    case 'perpetual_rwa_future':
      if (!PERP_UNDERLYING.test(underlying)) throw new Error(`instrument underlying must be 1-32 capitals, digits or "_", got ${JSON.stringify(underlying)}`);
      if (PROBE.test(underlying)) throw new Error(`${underlying} is the name of the stream's own probe, not a listing`);
      if (i.instrument_type === 'perpetual_rwa_future') {
        if (!classOk) throw new Error(`instrument kind must be one of ${VARIATIONAL_ASSET_CLASSES.join(', ')}`);
        return rwa(underlying, kind);
      }
      if (i.funding_interval_s !== VARIATIONAL_PRICE_PERP_INTERVAL) throw new Error(`a perpetual_future is subscribed with funding_interval_s 3600 (any other value closes the connection)`);
      return perp(underlying);
    case 'swap':
      if (!SWAP_UNDERLYING.test(underlying)) throw new Error(`a swap's underlying is its product code, the base and S or P (e.g. XAUS), got ${JSON.stringify(underlying)}`);
      if (!classOk) throw new Error(`instrument kind must be one of ${VARIATIONAL_ASSET_CLASSES.join(', ')}`);
      if (i.funding_interval_s !== 0) throw new Error('a swap is subscribed with funding_interval_s 0');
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
   * `pricing.timestamp` (ISO 8601, microseconds): when the server priced it. A closed market keeps being sent every
   * second with its last price and that price's time. Comparing it with `Date.now()` needs a clock in sync.
   */
  timestamp?: string;
  /** `timestamp` in epoch milliseconds. */
  timestampMs?: number;
  /** Epoch milliseconds (this computer's clock) when this frame arrived. */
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
  /** reconnecting: the number of this retry, 1 for the first (back to 1 once a connection delivered a price). */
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
   * Default 10 000 ms, as the web app does; 0 turns it off; at least 100.
   */
  silenceMs?: number;
  /** Give up an opening handshake after this long. Default 10 000 ms; at least 100. */
  connectTimeoutMs?: number;
  /** The first retry waits this long, each next one twice as long up to `maxReconnectDelayMs`. Default 1 000 ms; at least 100. */
  minReconnectDelayMs?: number;
  /** Default 30 000 ms; at least `minReconnectDelayMs`. */
  maxReconnectDelayMs?: number;
  /** Reconnect and subscribe again when the connection ends. Default true. */
  reconnect?: boolean;
}

/** The longest wait a Node.js timer takes; a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** A number of milliseconds from an option: the default when it is not a finite number, from `floor` to MAX_TIMER_MS. */
function millis(value: number | undefined, fallback: number, floor: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(MAX_TIMER_MS, Math.max(floor, value)) : fallback;
}

/** Texts with which the socket refuses a whole request and closes the connection (2026-12-12). */
const REQUEST_REFUSALS = ['invalid instrument in request', 'unexpected request format'];
const TOO_MANY = /^too many instruments, max (\d+) per request/;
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

/** One subscribe message on a connection, until it is answered. */
interface Sent {
  /** The symbols whose shapes it carried. */
  symbols: string[];
  /** The keys it carried, its probe's included. */
  keys: string[];
  /** Its probe's key: then only the probe's answer counts (a frame may belong to an earlier subscribe of the same shape). */
  probe?: string;
  /** It carried only shapes that streamed before. */
  known: boolean;
  /** It carried the probe alone, to learn whether the socket still answers it. */
  check?: boolean;
  /** A symbol sent alone right after the socket answered the probe alone: a refusal of it is the symbol's. */
  trusted?: boolean;
}

/** What one connection did. */
interface Connection {
  opened: boolean;
  delivered: boolean;
  /** Subscribe messages not answered yet, in the order sent, and which one carried each key. */
  sent: Set<Sent>;
  byKey: Map<string, Sent>;
  /** Symbols that had a frame on this connection, and those whose shapes were sent on it. */
  confirmed: Set<string>;
  offered: Set<string>;
  endReason?: string;
  /** The last error the socket reported (why a connection could not be made). */
  lastError?: string;
}

const newConnection = (): Connection => ({ opened: false, delivered: false, sent: new Set(), byKey: new Map(), confirmed: new Set(), offered: new Set() });

/**
 * The instrument that ends every subscribe message: shaped like a crypto perpetual, named as no listing is, so the
 * socket answers it as it answers any shape it does not serve (live probe 2026-12-12).
 */
const probeInstrument = (n: number): VariationalPriceInstrument =>
  ({ underlying: `ACKPROBE${n}`, instrument_type: 'perpetual_future', settlement_asset: 'USDC', funding_interval_s: 3600 }) as const;

type StreamEvent = 'price' | 'state' | 'rejected' | 'heartbeat';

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
 * `heartbeat` (server time), `error` (only while someone listens: a process without an error listener keeps running).
 * Every listener is called, in order, even when one before it throws (that is reported as an `error`); an event that a
 * listener causes is delivered after the one it is handling.
 *
 * `subscribe` connects when needed; every subscription is sent again after a reconnect, before `open` is told. The
 * connection is renewed when nothing arrived for `silenceMs`. With nothing subscribed the stream lets its connection go
 * (`idle`) until the next subscribe. `close()` ends it; `connect()` or `subscribe()` open it again with the same
 * subscriptions. The latest price of every symbol is kept across reconnects and after `close()`: `last(symbol, maxAgeMs)`.
 */
export class VariationalPriceStream extends EventEmitter {
  readonly url: string;
  /** Epoch milliseconds of the last frame of any kind. */
  lastMessageAt?: number;

  private readonly origin?: string;
  private readonly silenceMs: number;
  private readonly connectTimeoutMs: number;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly reconnect: boolean;
  /** Lowered when the socket says it takes fewer instruments a message. */
  private maxPerMessage = VARIATIONAL_PRICE_MAX_PER_MESSAGE;
  private probeSeq = 0;
  /** Whether subscribe messages end with a probe; off for good once the socket refused the probe alone. */
  private probing = true;
  /** Symbols of a refused message of shapes that streamed before: the next connection asks the probe alone first. */
  private probeCheck?: string[];
  /** The probe was just answered alone: the symbols sent alone next are trusted with it (their refusal is theirs). */
  private trustSolos = false;
  /** Symbols sent one per message: they were in a refused request with others, and which one it was is not known yet. */
  private readonly solo = new Set<string>();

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
  private readonly events: Array<[StreamEvent, unknown[]]> = [];
  private delivering = false;

  constructor(opts: VariationalPriceStreamOptions = {}) {
    super();
    this.url = opts.url ?? VARIATIONAL_PRICES_URL;
    let address: URL | undefined;
    try {
      address = new URL(this.url);
    } catch {
      address = undefined;
    }
    if (!address || (address.protocol !== 'ws:' && address.protocol !== 'wss:') || address.hash) {
      throw new Error(`the price socket address must be a ws:// or wss:// URL without a fragment, got ${JSON.stringify(this.url)}`);
    }
    this.origin = opts.origin;
    this.silenceMs = opts.silenceMs === 0 ? 0 : millis(opts.silenceMs, 10_000, 100);
    this.connectTimeoutMs = millis(opts.connectTimeoutMs, 10_000, 100);
    this.minDelayMs = millis(opts.minReconnectDelayMs, 1_000, 100);
    this.maxDelayMs = Math.max(this.minDelayMs, millis(opts.maxReconnectDelayMs, 30_000, 100));
    this.reconnect = opts.reconnect !== false;
  }

  get state(): VariationalPriceStreamState {
    return this.current;
  }

  /**
   * Stream these symbols (or instruments). Returns their symbols. A symbol already subscribed is left as it is, in
   * whatever shape it was given. Every target is checked before anything changes: one that cannot be a symbol or a
   * valid instrument throws. On a stream that is closed it opens a connection again.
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
    if (this.ws?.readyState === WebSocket.OPEN) {
      if (added.length) this.sendSubscribe(added);
    } else if (this.entries.size > 0) {
      this.start(); // connecting, waiting to retry, or closed: what is subscribed goes out once a connection is open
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

  /**
   * Resolves once a connection is open. Rejects when the attempt it waits for fails, and when the stream stops or
   * closes before one is open; the stream itself keeps trying while it has subscriptions.
   */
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

  /**
   * The latest price of a symbol, or undefined before its first one. It is kept across a reconnect and after close():
   * with `maxAgeMs`, only a price that arrived at most that long ago is returned.
   */
  last(symbol: string, maxAgeMs?: number): VariationalPrice | undefined {
    const p = this.latest.get(normalizePriceSymbol(symbol));
    return p && fresh(p, maxAgeMs) ? p : undefined;
  }

  /** The latest price of every symbol that has one (with `maxAgeMs`, of those that arrived at most that long ago). */
  prices(maxAgeMs?: number): VariationalPrice[] {
    return [...this.latest.values()].filter((p) => fresh(p, maxAgeMs));
  }

  /** Subscribed symbols; `key` and `instrument` once the socket has streamed the symbol (before that, `pending`). */
  subscriptions(): Array<{ symbol: string; pending: boolean; key?: string; instrument?: VariationalPriceInstrument }> {
    return [...this.entries.values()].map((e) => ({ symbol: e.symbol, pending: !e.resolved, key: e.resolved?.key, instrument: e.resolved?.instrument }));
  }

  // ─── Connection ─────────────────────────────────────────────────────

  private start(): void {
    this.closedByUser = false;
    if (this.ws || this.reconnectTimer) return; // connecting, open or closing, or waiting to retry
    this.open();
  }

  private open(): void {
    const ws = new WebSocket(this.url, { handshakeTimeout: this.connectTimeoutMs, headers: this.origin ? { Origin: this.origin } : {} });
    this.ws = ws;
    this.conn = newConnection();
    // Every socket callback is guarded: what goes wrong in one is reported, never thrown out of it.
    const report = this.reportError;
    ws.on('open', guarded(() => {
      if (this.ws !== ws) return;
      this.conn.opened = true;
      this.lastMessageAt = Date.now();
      this.armSilence(ws);
      // Subscriptions go out before anyone hears of the connection: what a listener sends comes after them.
      if (this.probeCheck && this.probing) this.sendProbeCheck();
      else this.sendSubscribe([...this.entries.values()]);
      const waiters = this.waiters;
      this.waiters = [];
      for (const w of waiters) w.resolve();
      this.setState('open', {});
    }, report));
    ws.on('message', guarded((data: WebSocket.RawData) => {
      if (this.ws === ws) this.handle(data.toString());
    }, report));
    ws.on('error', guarded((err: Error) => {
      if (this.ws !== ws) return;
      this.conn.lastError = err.message;
      this.report(new Error(`[variational] price socket: ${err.message}`));
    }, report));
    ws.on('close', guarded((code: number, reason: Buffer) => {
      if (this.ws === ws) this.ended(code, reason.toString());
    }, report));
    this.setState('connecting', {});
  }

  /** The connection ended without close(). Everything is settled before the new state is told. */
  private ended(code: number, reason: string): void {
    const conn = this.conn;
    this.ws = undefined;
    this.clearSilence();
    if (this.closedByUser) return;
    const info: VariationalPriceStateInfo = { code, reason: conn.endReason ?? (reason || conn.lastError || undefined) };
    let next: VariationalPriceStreamState;
    if (this.entries.size === 0) next = 'idle';
    else if (!this.reconnect) next = 'closed';
    else {
      next = 'reconnecting';
      const delayMs = Math.min(this.maxDelayMs, this.minDelayMs * 2 ** Math.min(this.attempt, 20));
      this.attempt++;
      info.attempt = this.attempt;
      info.delayMs = delayMs;
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      // Not unref'd: a program that only streams prices must not end while it waits to reconnect.
      this.reconnectTimer = setTimeout(
        guarded(() => {
          this.reconnectTimer = undefined;
          if (!this.closedByUser && !this.ws) this.open();
        }, this.reportError),
        delayMs,
      );
    }
    // A wait for this connection to open is over if it never opened; one made while it closed waits for the next.
    if (!conn.opened || next !== 'reconnecting') {
      this.failWaiters(new Error(`[variational] price socket: ${conn.opened ? 'connection ended' : 'no connection'}${info.reason ? ` (${info.reason})` : ''}`));
    }
    this.setState(next, info);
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
    const ms = this.silenceMs;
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
    const unsupported = UNSUPPORTED.exec(text);
    if (unsupported) {
      this.refused(unsupported[1]);
      return;
    }
    if (text === NO_SUBSCRIPTIONS) {
      this.conn.endReason = 'no subscriptions open';
      return; // the server closes the connection next
    }
    this.report(new Error(`[variational] price socket: ${text.slice(0, 200)}`));
    const tooMany = TOO_MANY.exec(text);
    if (tooMany && Number(tooMany[1]) >= 1 && Number(tooMany[1]) < this.maxPerMessage) {
      // The socket takes fewer instruments a message than we sent: the next connection sends smaller messages.
      this.maxPerMessage = Number(tooMany[1]);
      this.conn.endReason = text;
      return;
    }
    if (tooMany || REQUEST_REFUSALS.some((r) => text.startsWith(r))) this.requestRefused(text);
  }

  /**
   * The socket refused a whole request and closes the connection. It reads messages in order, answers a probe at once
   * and nothing of a request it refuses, and its answers arrive in order: so with probes the refused message is the
   * first one that has no answer yet. A symbol alone in it is dropped, so that a reconnect does not send it again;
   * several are sent one per message on the next connection. Messages after it were not read: they go out again.
   * Without probes the refused message is a guess: the first unanswered one that offered new symbols, else the first.
   */
  private requestRefused(text: string): void {
    this.conn.endReason = text;
    const unanswered = [...this.conn.sent];
    const culprit = unanswered[0]?.probe ? unanswered[0] : (unanswered.find((m) => !m.known) ?? unanswered[0]);
    if (culprit) this.blame(culprit, text);
    // The socket ends the connection after a refusal; ending it here too makes the next step the same if it ever does not.
    const ws = this.ws;
    if (ws?.readyState === WebSocket.OPEN) ws.close();
  }

  private blame(culprit: Sent, text: string): void {
    this.conn.sent.delete(culprit);
    if (culprit.check) {
      // The socket refused the probe alone: it was the probe. Go on without probes; nothing is dropped.
      this.probing = false;
      this.probeCheck = undefined;
      return;
    }
    const suspects = culprit.symbols.filter((s) => this.entries.has(s) && !this.conn.confirmed.has(s));
    if (culprit.probe && culprit.known && suspects.length && !culprit.trusted) {
      // Shapes that streamed before, refused with the probe: either may be at fault. Ask the probe alone first.
      this.probeCheck = suspects;
      return;
    }
    if (suspects.length > 1) {
      for (const s of suspects) this.solo.add(s);
      return;
    }
    for (const symbol of suspects) this.reject(this.entries.get(symbol)!, text);
  }

  /** An answer for one of a message's keys: the socket read that message. With a probe, only the probe's answer counts. */
  private answered(key: string): void {
    const m = this.conn.byKey.get(key);
    if (!m || (m.probe && key !== m.probe)) return;
    this.conn.sent.delete(m);
    for (const k of m.keys) if (this.conn.byKey.get(k) === m) this.conn.byKey.delete(k);
    if (m.check && this.probeCheck) {
      // The socket still answers the probe: one of those shapes was refused. Each goes alone on the next connection,
      // which tells which one. This one is done (the socket ends a connection with nothing subscribed anyway).
      for (const s of this.probeCheck) if (this.entries.has(s)) this.solo.add(s);
      this.probeCheck = undefined;
      this.trustSolos = true;
      const ws = this.ws;
      if (ws?.readyState === WebSocket.OPEN) ws.close();
    }
  }

  /** The probe alone, as the first message of a connection: does the socket still answer it? */
  private sendProbeCheck(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const instrument = probeInstrument(++this.probeSeq);
    const key = priceKey(instrument);
    const sent: Sent = { symbols: [], keys: [key], probe: key, known: false, check: true };
    this.conn.byKey.set(key, sent);
    this.conn.sent.add(sent);
    ws.send(JSON.stringify({ action: 'subscribe', instruments: [instrument] }));
  }

  /** "unsupported instrument: <key>": that shape is not served. */
  private refused(key: string): void {
    this.answered(key);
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
    this.answered(key);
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
      const others = [...e.candidates].filter(([k]) => k !== key);
      e.resolved = { key, instrument };
      e.candidates = new Map([[key, instrument]]);
      for (const [k] of others) this.owners.delete(k);
      // Shapes not refused yet (their refusals usually come first): should one stream too, it stops.
      this.send('unsubscribe', others.map(([, i]) => i));
    } else if (e.resolved.key !== key) return;
    this.conn.confirmed.add(e.symbol);
    this.solo.delete(e.symbol);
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
   * Shapes that streamed before go first: the socket closes a connection that has no subscription after a message,
   * and a message made only of shapes it refuses would otherwise end the connection before the next one is read. Then
   * the offers of new symbols, then each symbol that has to go alone.
   */
  private sendSubscribe(entries: Entry[]): void {
    const shapes = (e: Entry): [string, VariationalPriceInstrument[]] => [e.symbol, e.resolved ? [e.resolved.instrument] : [...e.candidates.values()]];
    const together = entries.filter((e) => !this.solo.has(e.symbol));
    this.sendOffers(together.filter((e) => e.resolved).map(shapes), true);
    this.sendOffers(together.filter((e) => !e.resolved).map(shapes), false);
    let alone = false;
    for (const e of entries) if (this.solo.has(e.symbol)) alone = this.sendOffers([shapes(e)], !!e.resolved, this.trustSolos) || alone;
    if (alone) this.trustSolos = false;
  }

  /** Subscribe messages for these symbols, each ending with a probe; false when nothing could be sent. */
  private sendOffers(items: Array<[string, VariationalPriceInstrument[]]>, known: boolean, trusted = false): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || items.length === 0) return false;
    const probing = this.probing && this.maxPerMessage >= 2;
    const room = probing ? this.maxPerMessage - 1 : this.maxPerMessage;
    let batch: VariationalPriceInstrument[] = [];
    let sent: Sent = { symbols: [], keys: [], known, trusted };
    const carry = (instrument: VariationalPriceInstrument): string => {
      batch.push(instrument);
      const key = priceKey(instrument);
      sent.keys.push(key);
      this.conn.byKey.set(key, sent);
      return key;
    };
    const flush = () => {
      if (!batch.length) return;
      if (probing) sent.probe = carry(probeInstrument(++this.probeSeq));
      ws.send(JSON.stringify({ action: 'subscribe', instruments: batch }));
      this.conn.sent.add(sent);
      batch = [];
      sent = { symbols: [], keys: [], known, trusted };
    };
    for (const [symbol, instruments] of items) {
      this.conn.offered.add(symbol);
      for (const instrument of instruments) {
        if (batch.length >= room) flush();
        carry(instrument);
        if (sent.symbols[sent.symbols.length - 1] !== symbol) sent.symbols.push(symbol);
      }
    }
    flush();
    return true;
  }

  private send(action: 'subscribe' | 'unsubscribe', instruments: VariationalPriceInstrument[]): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || instruments.length === 0) return;
    for (let i = 0; i < instruments.length; i += this.maxPerMessage) {
      ws.send(JSON.stringify({ action, instruments: instruments.slice(i, i + this.maxPerMessage) }));
    }
  }

  private forget(e: Entry): void {
    this.entries.delete(e.symbol);
    this.solo.delete(e.symbol);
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
   * Every listener gets the event, in order, even when one before it throws (reported as an `error`). An event caused
   * by a listener (a subscribe, a close) is delivered once the one being delivered is done, so every listener sees the
   * events in the order they happened.
   */
  private notify(event: StreamEvent, ...args: unknown[]): void {
    this.events.push([event, args]);
    if (this.delivering) return;
    this.delivering = true;
    try {
      for (let next = this.events.shift(); next; next = this.events.shift()) {
        for (const listener of this.rawListeners(next[0])) {
          try {
            (listener as (...a: unknown[]) => unknown).apply(this, next[1]);
          } catch (err) {
            this.report(err instanceof Error ? err : new Error(String(err)));
          }
        }
      }
    } finally {
      this.delivering = false;
    }
  }

  /** `error` goes to its listeners, if there are any; one that throws is ignored. */
  private report(err: Error): void {
    try {
      this.emit(EventEmitter.errorMonitor, err); // what emit('error') would tell first
    } catch {
      // a monitor that throws must not end the process
    }
    for (const listener of this.rawListeners('error')) {
      try {
        (listener as (e: Error) => unknown).call(this, err);
      } catch {
        // an error listener that throws must not end the process either
      }
    }
  }

  private readonly reportError = (err: Error): void => this.report(err);
}

function fresh(p: VariationalPrice, maxAgeMs: number | undefined): boolean {
  return maxAgeMs === undefined || Date.now() - p.receivedAt <= maxAgeMs;
}

function targetOf(t: VariationalPriceTarget): { symbol: string; candidates: VariationalPriceInstrument[] } {
  if (typeof t === 'string') {
    const symbol = normalizePriceSymbol(t);
    return { symbol, candidates: priceCandidates(symbol) };
  }
  const instrument = checkPriceInstrument(t);
  return { symbol: priceSymbolOf(instrument), candidates: [instrument] };
}
