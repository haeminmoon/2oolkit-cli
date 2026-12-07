import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { BotConflictError, BotInputError, describeBots, removeBotFromPage, saveBotFromPage, sortSettingNames } from '../bot/forms';
import { renderBotPage } from '../bot/page';
import { isValidBotName } from '../bot/paths';
import type { ExchangeModule } from '../core/types';
import { SetupInputError, applySave, checkProfile, describeExchanges, findModule, profileStatus, removeProfile, storeInfo } from './forms';
import { pagePolicy, renderPage } from './page';
import { peerIsThisUser, type PeerCheck } from './peer';

/**
 * One key registration session: a short-lived HTTP server on 127.0.0.1 that serves the registration page and stores
 * what the user types into the secret store of this machine. It can write and delete credentials; it never returns one.
 *
 * What keeps other parties out:
 * - bound to 127.0.0.1 on a random port, so nothing off this machine can connect;
 * - every `/api/` call needs the session token (256 random bits) in an Authorization header. The token reaches the
 *   page in the URL fragment, which browsers never send over the network, and a cross-site page cannot set that header
 *   without a CORS preflight, which this server does not answer;
 * - the Host header must be this server's own address (a DNS-rebinding page uses another host name), and a request
 *   that states an Origin or Sec-Fetch-Site must be same-origin;
 * - on Linux the connection must come from a process of this user (`peer.ts`): there the address reaches the browser
 *   as a command-line argument, which other users of the machine can read;
 * - the page runs under a Content-Security-Policy that allows only its own script and no outside connection;
 * - the session ends when the user presses Done, after `idleMs` without a request, or `maxMs` after it started —
 *   never later than `DEFAULT_MAX_MS`, and by the clock, not only by a timer (a timer does not run while a computer
 *   sleeps).
 */
export interface SetupSessionOptions {
  modules: ExchangeModule[];
  version: string;
  /**
   * Which page this session serves: the key registration page (default), or the bot settings page. A session serves
   * one of them and answers only that page's requests — a bot page cannot store a key, a key page cannot change a bot.
   */
  kind?: 'keys' | 'bots';
  /** Exchange and account to show first. Both are validated; neither is trusted to exist. */
  exchange?: string;
  profile?: string;
  /** Bot page: the bot to open, or the strategy a new bot starts from. Shown when valid, ignored otherwise. */
  bot?: string;
  strategy?: string;
  /** Time without any request after which the session ends. */
  idleMs?: number;
  /** Longest a session may last, whatever the activity. */
  maxMs?: number;
  /** Fixed port (for an SSH tunnel); default: a free port chosen by the system. */
  port?: number;
  now?: () => number;
  /** Whether a connection belongs to this user (default: the kernel's connection table, on Linux). */
  peerCheck?: PeerCheck;
}

export interface ProfileChange {
  exchange: string;
  profile: string;
  saved: string[];
  cleared: string[];
  removed: boolean;
}

export interface BotChange {
  name: string;
  what: 'created' | 'changed' | 'removed';
}

export interface SetupSummary {
  reason: 'finished' | 'expired' | 'closed';
  /** Names of what changed (never a value). */
  changes: ProfileChange[];
  /** Bot page: the bots that were created, changed or removed. */
  bots?: BotChange[];
}

export interface SetupSession {
  /** Address to open in a browser on this machine. It carries the session token: do not log it or hand it to a model. */
  url: string;
  port: number;
  expiresAt(): number;
  /** Resolves when the page has made its first authorised request, i.e. it really loaded in a browser. Never rejects. */
  loaded: Promise<void>;
  /** Settles when the session has ended, for whatever reason. */
  done: Promise<SetupSummary>;
  close(): void;
}

export const DEFAULT_IDLE_MS = 10 * 60_000;
export const DEFAULT_MAX_MS = 30 * 60_000;
const MAX_BODY_BYTES = 256 * 1024;

const digest = (s: string) => createHash('sha256').update(s).digest();

class HttpProblem extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return reject(new HttpProblem(415, 'expected application/json'));
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpProblem(413, 'request too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new HttpProblem(400, 'invalid JSON'));
      }
    });
  });
}

export async function startSetupSession(opts: SetupSessionOptions): Promise<SetupSession> {
  const now = opts.now ?? Date.now;
  // No caller can make a session outlast the longest one this product promises.
  const maxMs = Math.min(opts.maxMs ?? DEFAULT_MAX_MS, DEFAULT_MAX_MS);
  const idleMs = Math.min(opts.idleMs ?? DEFAULT_IDLE_MS, maxMs);
  const peerCheck = opts.peerCheck ?? peerIsThisUser;
  const token = randomBytes(32).toString('base64url');
  const tokenDigest = digest(token);
  const startedAt = now();
  let expiresAt = Math.min(startedAt + idleMs, startedAt + maxMs);
  let timer: NodeJS.Timeout | undefined;
  let ended = false;
  let origin = '';
  let host = '';
  let port = 0;

  // Shown first when valid; anything else falls back to the first exchange / the default account.
  const preselect = {
    exchange: opts.modules.some((m) => m.id === opts.exchange) ? opts.exchange : undefined,
    profile: (() => {
      try {
        return opts.profile === undefined ? undefined : checkProfile(opts.profile);
      } catch {
        return undefined;
      }
    })(),
  };

  const kind = opts.kind ?? 'keys';
  const botPreselect = {
    bot: typeof opts.bot === 'string' && isValidBotName(opts.bot) ? opts.bot : undefined,
    // a strategy name and nothing else: what a caller passes here is shown in a field of a page the person trusts
    strategy: typeof opts.strategy === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(opts.strategy.trim()) ? opts.strategy.trim().toUpperCase().replace(/-/g, '_') : undefined,
  };
  const botChanges = new Map<string, BotChange>();
  const changes = new Map<string, ProfileChange>();
  const changeOf = (exchange: string, profile: string): ProfileChange => {
    const id = `${exchange}:${profile}`;
    let c = changes.get(id);
    if (!c) changes.set(id, (c = { exchange, profile, saved: [], cleared: [], removed: false }));
    return c;
  };
  const addUnique = (list: string[], keys: string[]) => {
    for (const k of keys) if (!list.includes(k)) list.push(k);
  };

  let settle!: (summary: SetupSummary) => void;
  const done = new Promise<SetupSummary>((resolve) => (settle = resolve));
  let markLoaded!: () => void;
  const loaded = new Promise<void>((resolve) => (markLoaded = resolve));

  const end = (reason: SetupSummary['reason']) => {
    if (ended) return;
    ended = true;
    if (timer) clearTimeout(timer);
    server.close();
    server.closeAllConnections();
    settle({ reason, changes: [...changes.values()], ...(kind === 'bots' ? { bots: [...botChanges.values()] } : {}) });
  };
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => end('expired'), Math.max(0, expiresAt - now()));
  };
  const touch = () => {
    expiresAt = Math.min(now() + idleMs, startedAt + maxMs);
    arm();
  };

  const send = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Resource-Policy': 'same-origin',
      ...headers,
    });
    res.end(text);
  };

  const authorised = (req: http.IncomingMessage): boolean => {
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) return false;
    return timingSafeEqual(digest(header.slice(7)), tokenDigest);
  };

  async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const stated = req.headers.origin;
    if (stated !== undefined && stated !== origin) throw new HttpProblem(403, 'cross-origin request refused');
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') throw new HttpProblem(403, 'cross-site request refused');
    if (!authorised(req)) throw new HttpProblem(401, 'this page has expired');
    touch();
    markLoaded();
    const route = `${req.method} ${url.pathname}`;

    if (route === 'POST /api/finish') {
      await readJson(req);
      res.once('finish', () => end('finished'));
      return send(res, 200, { finished: true });
    }
    if (kind === 'bots') {
      if (route === 'GET /api/state') return send(res, 200, { version: opts.version, preselect: botPreselect, ...describeBots(opts.modules), expiresAt });
      // The names of a pasted setting file, sorted into settings and what is left out. Names only: the page keeps the values.
      if (route === 'POST /api/bots/names') return send(res, 200, { ...sortSettingNames((await readJson(req)).names, opts.modules), expiresAt });
      if (route === 'POST /api/bots/save') {
        const result = saveBotFromPage(opts.modules, await readJson(req));
        const before = botChanges.get(result.bot.name)?.what;
        botChanges.set(result.bot.name, { name: result.bot.name, what: result.created || before === 'created' ? 'created' : 'changed' });
        return send(res, 200, { ...result, expiresAt });
      }
      if (route === 'POST /api/bots/remove') {
        const name = (await readJson(req)).name;
        removeBotFromPage(name);
        botChanges.set(String(name), { name: String(name), what: 'removed' });
        return send(res, 200, { removed: true, expiresAt });
      }
      throw new HttpProblem(404, 'not found');
    }

    if (route === 'GET /api/state') {
      return send(res, 200, { version: opts.version, store: storeInfo(), preselect, exchanges: describeExchanges(opts.modules), expiresAt });
    }
    if (route === 'GET /api/profile') {
      const ex = findModule(opts.modules, url.searchParams.get('exchange'));
      return send(res, 200, { status: profileStatus(ex, checkProfile(url.searchParams.get('profile'))), expiresAt });
    }
    if (route === 'POST /api/save') {
      const body = await readJson(req);
      const ex = findModule(opts.modules, body.exchange);
      const profile = checkProfile(body.profile);
      const result = applySave(ex, profile, body.values, body.clear);
      if (result.saved.length || result.cleared.length) {
        const change = changeOf(ex.id, profile);
        addUnique(change.saved, result.saved);
        addUnique(change.cleared, result.cleared);
      }
      return send(res, 200, { ...result, expiresAt });
    }
    if (route === 'POST /api/remove') {
      const body = await readJson(req);
      const ex = findModule(opts.modules, body.exchange);
      const profile = checkProfile(body.profile);
      const status = removeProfile(ex, profile);
      changeOf(ex.id, profile).removed = true;
      return send(res, 200, { status, expiresAt });
    }
    throw new HttpProblem(404, 'not found');
  }

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        // The clock decides, not only the timer: after a sleep the timer is late, the deadline is not.
        if (now() >= expiresAt) {
          res.once('close', () => end('expired'));
          throw new HttpProblem(401, 'this page has expired');
        }
        if (!peerCheck(req.socket.remotePort ?? 0, port)) throw new HttpProblem(403, 'this page answers only to the user who started it');
        // A page reaching this port through a DNS name it controls (rebinding) states that name here.
        if (req.headers.host !== host) throw new HttpProblem(403, 'unexpected Host header');
        const url = new URL(req.url ?? '/', origin);
        if (url.pathname.startsWith('/api/')) return await api(req, res, url);
        if (req.method !== 'GET') throw new HttpProblem(405, 'method not allowed');
        if (url.pathname === '/') {
          const nonce = randomBytes(16).toString('base64');
          return send(res, 200, kind === 'bots' ? renderBotPage(nonce) : renderPage(nonce), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': pagePolicy(nonce) });
        }
        if (url.pathname === '/favicon.ico') return send(res, 204, '');
        throw new HttpProblem(404, 'not found');
      } catch (err) {
        if (res.headersSent) return void res.end();
        if (err instanceof HttpProblem) return send(res, err.status, { error: true, message: err.message });
        if (err instanceof BotConflictError) return send(res, 409, { error: true, message: err.message });
        if (err instanceof SetupInputError || err instanceof BotInputError) return send(res, 400, { error: true, message: err.message });
        // Storage problems (unreadable config, locked keychain) carry a message meant for the user; none holds a value.
        return send(res, 500, { error: true, message: err instanceof Error ? err.message : String(err) });
      }
    })();
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;
  host = `127.0.0.1:${port}`;
  origin = `http://${host}`;
  arm();

  return { url: `${origin}/#${token}`, port, expiresAt: () => expiresAt, loaded, done, close: () => end('closed') };
}
