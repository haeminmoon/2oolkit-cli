import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { BotControlError, cliBotControl, type BotControl } from '../bot/control';
import { BotConflictError, BotInputError, assertUnchanged, describeBots, monitorBot, removeBotFromPage, saveBotFromPage, sortSettingNames, type MaskCache } from '../bot/forms';
import { ensureDescribed } from '../bot/describe';
import { renderBotPage } from '../bot/page';
import { currentRuntime } from '../bot/runtime';
import { botStatus } from '../bot/launch';
import { isValidBotName } from '../bot/paths';
import { findBot } from '../bot/store';
import { forgetCachedSecrets } from '../core/secrets';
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
  /**
   * Bot page: whether its Start and Stop buttons work. Off unless the one who opens the page may start a bot anyway:
   * a person at a terminal (`bot setup`), or an AI tool's server that was allowed to place orders (`--allow-write`) —
   * a read-only server opens a page that shows bots and changes settings, but starts and stops nothing.
   */
  allowControl?: boolean;
  /**
   * Bot page opened by the MCP server: a start, a stop and a change to a running bot are done only after the person
   * approved them in the AI tool's own dialog, which the model cannot answer — a model that drives a browser could
   * press the page's buttons, both the button and the page's question. Resolves to whether they approved.
   */
  approve?: (question: string, detail: Record<string, unknown>) => Promise<boolean>;
  /** Bot page: why Start and Stop are off, for the page to say — a read-only server, or an AI tool without that dialog. */
  controlOff?: 'read-only' | 'no-dialog';
  /**
   * Bot page: open the key registration page for an exchange, in a session of its own — a strategy needs an account
   * that is not registered yet, and the terminal that opened this page is busy with it. Not set where no browser can
   * be opened (`--no-open`): the page then says which command registers the keys.
   */
  openKeys?: (exchange: string) => Promise<void>;
  /** Bot page: how a bot is started and stopped (default: this program's own `bot start` / `bot stop`). */
  botControl?: BotControl;
  /**
   * Bot page: told of every start and stop before it is done (`execute`) and after (`result`). The MCP server writes
   * them to its audit log, as it does for `run_bot`; if that cannot be written, nothing is done.
   */
  onControl?: (event: { step: 'execute' | 'result'; action: 'start' | 'stop' | 'change'; bot: string; ok?: boolean }) => void;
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

export type BotAction = 'created' | 'changed' | 'removed' | 'started' | 'stopped' | 'cancelled';

export interface BotChange {
  name: string;
  /** What was done to it on the page, in order. */
  what: BotAction[];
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
/**
 * What a start was asked about, as the start command answered without `--yes`: whether it is ready, the bot (its
 * accounts with their key ids, its strategy and settings), what it needs, what is not set, and the version a newer
 * bot program would be. Notes and wording are left out — a failed release lookup words itself differently each time.
 */
function questionOf(preview: Record<string, unknown>): string {
  const update = preview.runtimeUpdate as { to?: unknown } | undefined;
  // what else runs on the accounts belongs to the question too; a release lookup that failed does not
  const warnings = Array.isArray(preview.warnings) ? preview.warnings.filter((w) => typeof w === 'string' && !/could not look for a newer bot version/.test(w)) : [];
  const picked = { ready: preview.ready === true, dryRun: preview.dryRun === true, bot: preview.bot ?? null, needs: preview.needs ?? null, notSet: preview.notSet ?? null, update: update?.to ?? null, warnings };
  return createHash('sha256').update(JSON.stringify(picked)).digest('hex');
}
/** The newer bot program a start would fetch first, as the question showed it. */
const updateOf = (preview: Record<string, unknown>): string | undefined => {
  const to = (preview.runtimeUpdate as { to?: unknown } | undefined)?.to;
  return typeof to === 'string' && /^\d+\.\d+\.\d+$/.test(to) ? to : undefined;
};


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
  // What the page pictures of a stored key is read now, not remembered from earlier in a long-lived process (the MCP
  // server): a key replaced in a terminal meanwhile must not show the ends of the old one.
  forgetCachedSecrets();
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
  const did = (name: string, action: BotAction) => {
    const entry = botChanges.get(name) ?? { name, what: [] };
    if (entry.what[entry.what.length - 1] !== action) entry.what.push(action);
    botChanges.set(name, entry);
  };
  const control = opts.botControl ?? cliBotControl();
  const allowControl = kind === 'bots' && opts.allowControl === true;
  const masks: MaskCache = new Map();
  // What a start was asked about, per bot: the person's yes is to that, and a start is made only while it still holds.
  const asked = new Map<string, { digest: string; update?: string; at: number }>();
  /** Asked in the AI tool's dialog where the MCP server opened the page; a yes everywhere else (the person pressed the button). */
  const approved = async (question: string, detail: Record<string, unknown>): Promise<void> => {
    if (opts.approve && !(await opts.approve(question, detail))) throw new HttpProblem(403, 'not done: it was not approved in the AI tool’s dialog');
  };
  const QUESTION_MS = 5 * 60_000;
  // Starts and stops under way: the session's end waits for them, so that what they did is in its summary.
  let inFlight = 0;
  let endWhenIdle: SetupSummary['reason'] | undefined;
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
    // a start or a stop that is under way finishes and is answered; the session ends with it, and says what it did
    if (inFlight > 0) {
      endWhenIdle = reason;
      return;
    }
    server.closeAllConnections();
    settle({ reason, changes: [...changes.values()], ...(kind === 'bots' ? { bots: [...botChanges.values()] } : {}) });
  };
  const settleAfterAction = () => {
    if (inFlight > 0 || endWhenIdle === undefined) return;
    server.closeAllConnections();
    settle({ reason: endWhenIdle, changes: [...changes.values()], bots: [...botChanges.values()] });
  };
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => end('expired'), Math.max(0, expiresAt - now()));
  };
  const touch = () => {
    if (ended) return;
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
    const route = `${req.method} ${url.pathname}`;
    // A page that watches a bot asks by itself every few seconds. That is not a person using it: such a request keeps
    // the session alive only when the page says the person did something in it since the last one.
    const watching = kind === 'bots' && route === 'GET /api/bots/monitor' && url.searchParams.get('here') !== '1';
    if (!watching) touch();
    markLoaded();

    if (route === 'POST /api/finish') {
      await readJson(req);
      res.once('finish', () => end('finished'));
      return send(res, 200, { finished: true });
    }
    if (kind === 'bots') {
      if (route === 'GET /api/state') {
        const runtime = currentRuntime();
        if (runtime) await ensureDescribed(runtime); // the first time for that program only
        return send(res, 200, { version: opts.version, preselect: botPreselect, control: allowControl, ...(allowControl && opts.approve ? { approval: 'dialog' } : {}), ...(!allowControl && opts.controlOff ? { controlOff: opts.controlOff } : {}), ...(opts.openKeys ? { keys: true } : {}), ...describeBots(opts.modules), expiresAt });
      }
      // The key registration page for one exchange, opened beside this one. It takes no key and returns none: it is
      // the page a person would open with `2oolkit setup <exchange>`.
      if (opts.openKeys && route === 'POST /api/keys/open') {
        const exchange = (await readJson(req)).exchange;
        const ex = typeof exchange === 'string' ? opts.modules.find((m) => m.id === exchange) : undefined;
        if (!ex) throw new HttpProblem(400, `unknown exchange ${JSON.stringify(exchange)}`);
        await opts.openKeys(ex.id);
        return send(res, 200, { opened: true, expiresAt });
      }
      // The names of a pasted setting file, sorted into settings and what is left out. Names only: the page keeps the values.
      if (route === 'POST /api/bots/names') return send(res, 200, { ...sortSettingNames((await readJson(req)).names, opts.modules), expiresAt });
      if (route === 'POST /api/bots/save') {
        const body = await readJson(req);
        // A change to a running bot changes what it trades at its next checkpoint: where the MCP server opened the
        // page, the person approves it in the AI tool's dialog first, and it is in the audit log like a start.
        const running = allowControl && opts.approve !== undefined && typeof body.name === 'string' && isValidBotName(body.name) && findBot(body.name) !== undefined && botStatus(body.name).state === 'running';
        if (running) {
          inFlight += 1;
          try {
            await approved(`change the settings of running bot ${String(body.name)}?`, { bot: body.name, accounts: body.accounts, settings: body.settings, note: 'the bot reads changed settings at its next checkpoint; other accounts take effect after a restart' });
            opts.onControl?.({ step: 'execute', action: 'change', bot: String(body.name) });
          } finally {
            inFlight -= 1;
          }
        }
        // where the dialog is the condition, a bot that was not running when that was looked at is not changed
        // while it runs (it may have been started in between): only a change that was asked about reaches a running bot
        let result: ReturnType<typeof saveBotFromPage>;
        try {
          result = saveBotFromPage(opts.modules, body, { changeRunning: allowControl && (opts.approve === undefined || running) });
        } catch (err) {
          if (running) opts.onControl?.({ step: 'result', action: 'change', bot: String(body.name), ok: false });
          throw err;
        }
        if (running) opts.onControl?.({ step: 'result', action: 'change', bot: result.bot.name, ok: true });
        did(result.bot.name, result.created ? 'created' : 'changed');
        return send(res, 200, { ...result, expiresAt });
      }
      if (route === 'GET /api/bots/monitor') return send(res, 200, { ...monitorBot(opts.modules, url.searchParams.get('name'), 120, masks), expiresAt });
      // Start and stop are the person's own press of a button on the page, and what happens is `2oolkit bot start` /
      // `bot stop` itself. A start is asked about first: what the start command says it would do (the accounts by
      // their key ids, the settings, what is not set, a newer bot program). The yes is to that: at the start the
      // question is asked once more, and the bot starts only when the answer is the same — not when the bot, its
      // account's keys or the release changed meanwhile — and with a newer bot program only when one was shown.
      if (allowControl && route === 'POST /api/bots/preview') {
        const body = await readJson(req);
        const def = assertUnchanged(body.name, body.updatedAt);
        const preview = await control.preview(def.name);
        asked.set(def.name, { digest: questionOf(preview), update: updateOf(preview), at: now() });
        return send(res, 200, { preview, updatedAt: def.updatedAt, expiresAt });
      }
      if (allowControl && (route === 'POST /api/bots/start' || route === 'POST /api/bots/stop')) {
        const body = await readJson(req);
        const starts = route.endsWith('/start');
        inFlight += 1;
        try {
          let name: string;
          let how: { update?: string; updatedAt?: string } = {};
          if (starts) {
            const def = assertUnchanged(body.name, body.updatedAt);
            name = def.name;
            const question = asked.get(name);
            asked.delete(name); // one yes, one start
            if (!question || now() - question.at > QUESTION_MS) throw new BotConflictError(`the question for bot ${name} is no longer open: press Start again`);
            const again = await control.preview(name);
            if (questionOf(again) !== question.digest) throw new BotConflictError(`what a start of bot ${name} would do has changed since the question (its accounts, its settings or the bot program): look at it again`);
            await approved(`start bot ${name}?`, again);
            // the bot as it was asked about, and no other newer bot program than the one shown: checked by the start itself
            how = { ...(question.update ? { update: question.update } : {}), updatedAt: def.updatedAt };
          } else {
            name = monitorBot(opts.modules, body.name, 0).name;
            await approved(`stop bot ${name}?`, { bot: name, note: 'open orders and positions stay as they are; a start that waits for a newer bot program is cancelled' });
          }
          opts.onControl?.({ step: 'execute', action: starts ? 'start' : 'stop', bot: name });
          const result = await (starts ? control.start(name, how) : control.stop(name));
          opts.onControl?.({ step: 'result', action: starts ? 'start' : 'stop', bot: name, ok: result.started === true || result.updating === true || result.stopped === true || result.cancelled === true });
          if (result.started === true || result.updating === true) did(name, 'started');
          if (result.stopped === true) did(name, 'stopped');
          if (result.cancelled === true) did(name, 'cancelled');
          touch(); // a start waits for the bot's first seconds: the page was in use all that time
          return send(res, 200, { result, bot: monitorBot(opts.modules, name, 0), expiresAt });
        } finally {
          inFlight -= 1;
          // once its answer (or the error that follows this) has gone out — not before
          if (res.closed) settleAfterAction();
          else res.once('close', settleAfterAction);
        }
      }
      if (route === 'POST /api/bots/remove') {
        const name = (await readJson(req)).name;
        removeBotFromPage(name);
        did(String(name), 'removed');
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
      const result = applySave(ex, profile, body.values, body.clear, { create: body.create === true });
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
        // A session that has ended answers nothing more — also on a connection that was open before it ended.
        if (ended) throw new HttpProblem(401, 'this page has expired');
        // The clock decides, not only the timer: after a sleep the timer is late, the deadline is not.
        if (now() >= expiresAt) {
          res.once('close', () => end('expired'));
          throw new HttpProblem(401, 'this page has expired');
        }
        // The page listens on 127.0.0.1; a connection from another loopback address (127.0.0.2, …) is another
        // program's way around the table lookup below, never a browser's.
        const from = req.socket.remoteAddress;
        if (from !== '127.0.0.1' && from !== '::ffff:127.0.0.1') throw new HttpProblem(403, 'this page answers only to the user who started it');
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
        if (err instanceof BotControlError) return send(res, 400, { error: true, message: err.message });
        if (err instanceof BotInputError) return send(res, 400, { error: true, message: err.message, ...(err.fields.length ? { fields: err.fields } : {}) });
        if (err instanceof SetupInputError) return send(res, 400, { error: true, message: err.message });
        // Storage problems (unreadable config, locked keychain) carry a message meant for the user; none holds a value.
        return send(res, 500, { error: true, message: err instanceof Error ? err.message : String(err) });
      }
    })();
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000; // (how long a request may take to arrive — not how long its answer may take)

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
