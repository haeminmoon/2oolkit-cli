import type { ExchangeModule } from '../core/types';
import type { BrowserOpener } from './browser';
import { startSetupSession, type SetupSession, type SetupSessionOptions, type SetupSummary } from './session';

/** Names of what a session changed, one line per account — never a value. */
export function describeChanges(summary: SetupSummary): string[] {
  const keys = summary.changes.map((c) => {
    const parts = [
      c.removed ? 'all stored keys deleted' : '',
      c.saved.length ? `saved ${c.saved.join(', ')}` : '',
      c.cleared.length ? `cleared ${c.cleared.join(', ')}` : '',
    ].filter(Boolean);
    return `${c.exchange}:${c.profile} — ${parts.join('; ')}`;
  });
  return [...keys, ...(summary.bots ?? []).map((b) => `bot ${b.name} — ${b.what.join(', ')}`)];
}

export interface KeySetupResult {
  expiresInMinutes: number;
  /** The page made its first request within a few seconds: a browser really showed it. */
  pageLoaded: boolean;
}

/** What a page shows first: an exchange and account (key page), or a bot or a strategy (bot page). */
export interface SetupTarget {
  exchange?: string;
  profile?: string;
  bot?: string;
  strategy?: string;
}

export interface KeySetup {
  /** Start a session and show its page in the browser of this machine. Resolves once the browser was asked to open it. */
  open(target: SetupTarget): Promise<KeySetupResult>;
  /** End the session that is still open, if any. */
  close(): void;
}

export interface KeySetupOptions {
  modules: ExchangeModule[];
  version: string;
  /** Which page this launcher shows (default: the key registration page). */
  kind?: 'keys' | 'bots';
  openBrowser: BrowserOpener;
  /** Receives one line when a session ends (what changed, by name). */
  log?: (line: string) => void;
  start?: (opts: SetupSessionOptions) => Promise<SetupSession>;
  /** How long to wait for the page's first request before reporting that it has not loaded (yet). */
  loadWaitMs?: number;
  /** Bot page: see `SetupSessionOptions.allowControl`. Asked when each page opens (whether the AI tool can show a dialog is known only then). */
  allowControl?: boolean | (() => boolean);
  /** Bot page: see `SetupSessionOptions.approve`. */
  approve?: SetupSessionOptions['approve'];
  /** Bot page: see `SetupSessionOptions.controlOff`. Asked when each page opens. */
  controlOff?: () => SetupSessionOptions['controlOff'];
  /** Bot page: see `SetupSessionOptions.openKeys`. */
  openKeys?: SetupSessionOptions['openKeys'];
  /** Bot page: see `SetupSessionOptions.onControl`. */
  onControl?: SetupSessionOptions['onControl'];
}

/**
 * Key registration for a long-running host (the MCP server): at most one page at a time. Asking again closes the
 * earlier session, so an address left in an old tab stops working. The session address — it carries the token — goes
 * to the browser only; callers get no part of it.
 */
export function createKeySetup(opts: KeySetupOptions): KeySetup {
  const start = opts.start ?? startSetupSession;
  let current: SetupSession | undefined;
  /** Requests are served one after another: two that overlap would otherwise each start a page, and one of them would be lost track of. */
  let queue: Promise<unknown> = Promise.resolve();
  const what = opts.kind === 'bots' ? 'bot settings' : 'key registration';
  const openOne = async (target: SetupTarget): Promise<KeySetupResult> => {
    current?.close();
    const control = typeof opts.allowControl === 'function' ? opts.allowControl() : opts.allowControl === true;
    const off = control ? undefined : opts.controlOff?.();
    const session = await start({
      modules: opts.modules,
      version: opts.version,
      ...(opts.kind ? { kind: opts.kind } : {}),
      ...(control ? { allowControl: true } : {}),
      ...(control && opts.approve ? { approve: opts.approve } : {}),
      ...(off ? { controlOff: off } : {}),
      ...(opts.onControl ? { onControl: opts.onControl } : {}),
      ...(opts.openKeys ? { openKeys: opts.openKeys } : {}),
      ...target,
    });
    current = session;
    void session.done.then((summary) => {
      if (current === session) current = undefined;
      const lines = describeChanges(summary);
      opts.log?.(`${what} page closed (${summary.reason}): ${lines.length ? lines.join(' | ') : 'nothing changed'}`);
    });
    try {
      await opts.openBrowser(session.url);
    } catch (err) {
      session.close();
      throw err;
    }
    let timer: NodeJS.Timeout | undefined;
    const pageLoaded = await Promise.race([
      session.loaded.then(() => true),
      new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), opts.loadWaitMs ?? 4_000))),
    ]);
    if (timer) clearTimeout(timer);
    return { expiresInMinutes: Math.round((session.expiresAt() - Date.now()) / 60_000), pageLoaded };
  };
  return {
    open(target) {
      const mine = queue.then(() => openOne(target));
      queue = mine.catch(() => undefined);
      return mine;
    },
    close() {
      current?.close();
    },
  };
}
