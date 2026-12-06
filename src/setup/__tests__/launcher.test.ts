import { describe, expect, it } from 'vitest';
import { EXCHANGES } from '../../exchanges/registry';
import { openInBrowser } from '../browser';
import { createKeySetup, describeChanges } from '../launcher';
import type { SetupSession, SetupSessionOptions, SetupSummary } from '../session';

/** Sessions that never listen: enough to check which one is open and what callers get to see. */
function fakeSessions() {
  const started: Array<{ opts: SetupSessionOptions; session: SetupSession; closed: boolean; finish: (s: SetupSummary) => void }> = [];
  const start = async (opts: SetupSessionOptions): Promise<SetupSession> => {
    let finish!: (s: SetupSummary) => void;
    const done = new Promise<SetupSummary>((resolve) => (finish = resolve));
    const entry = {
      opts,
      closed: false,
      finish,
      session: {
        url: `http://127.0.0.1:5${started.length}000/#token-${started.length}`,
        port: 50_000,
        expiresAt: () => Date.now() + 10 * 60_000,
        loaded: started.length === 1 ? new Promise<void>(() => undefined) : Promise.resolve(), // the second page never loads
        done,
        close: () => {
          if (entry.closed) return;
          entry.closed = true;
          finish({ reason: 'closed', changes: [] });
        },
      } satisfies SetupSession,
    };
    started.push(entry);
    return entry.session;
  };
  return { started, start };
}

describe('key setup for a long-running host', () => {
  it('opens one page at a time and hands the address to the browser only', async () => {
    const { started, start } = fakeSessions();
    const opened: string[] = [];
    const log: string[] = [];
    const setup = createKeySetup({ modules: EXCHANGES, version: '1.2.3', openBrowser: async (url) => void opened.push(url), log: (l) => log.push(l), start, loadWaitMs: 30 });

    const first = await setup.open({ exchange: 'okx', profile: 'corp' });
    expect(first).toEqual({ expiresInMinutes: 10, pageLoaded: true });
    expect(JSON.stringify(first)).not.toContain('token');
    expect(started[0].opts).toMatchObject({ version: '1.2.3', exchange: 'okx', profile: 'corp' });
    expect(opened).toEqual(['http://127.0.0.1:50000/#token-0']);

    // Asking again ends the earlier session before the new page opens.
    expect(await setup.open({})).toEqual({ expiresInMinutes: 10, pageLoaded: false });
    expect(started.map((s) => s.closed)).toEqual([true, false]);
    expect(opened).toHaveLength(2);

    started[1].finish({ reason: 'finished', changes: [{ exchange: 'okx', profile: 'default', saved: ['apiKey', 'secretKey'], cleared: [], removed: false }] });
    await started[1].session.done;
    await Promise.resolve();
    expect(log).toEqual(['key registration page closed (closed): nothing changed', 'key registration page closed (finished): okx:default — saved apiKey, secretKey']);
    expect(log.join()).not.toContain('token');

    setup.close(); // nothing open any more: no effect
    await setup.open({});
    setup.close();
    expect(started[2].closed).toBe(true);
  });

  it('requests that overlap are served one after another: no page is left open that nothing keeps track of', async () => {
    const { started, start } = fakeSessions();
    const slowStart = async (opts: SetupSessionOptions) => {
      await new Promise((resolve) => setTimeout(resolve, 20)); // long enough for the other requests to arrive meanwhile
      return start(opts);
    };
    const setup = createKeySetup({ modules: EXCHANGES, version: '1.2.3', openBrowser: async () => undefined, start: slowStart, loadWaitMs: 10 });
    await Promise.all([setup.open({ exchange: 'okx' }), setup.open({ exchange: 'bybit' }), setup.open({ exchange: 'upbit' })]);
    expect(started.map((s) => s.opts.exchange)).toEqual(['okx', 'bybit', 'upbit']);
    expect(started.map((s) => s.closed)).toEqual([true, true, false]); // only the last one is still open
    setup.close();
    expect(started.map((s) => s.closed)).toEqual([true, true, true]);
    // a request that fails does not block the ones after it
    let opens = 0;
    const flaky = createKeySetup({
      modules: EXCHANGES,
      version: '1.2.3',
      openBrowser: async () => {
        if (++opens === 1) throw new Error('no browser');
      },
      start,
      loadWaitMs: 10,
    });
    const [a, b] = await Promise.allSettled([flaky.open({}), flaky.open({})]);
    expect([a.status, b.status]).toEqual(['rejected', 'fulfilled']);
  });

  it('closes the session when no browser could be opened', async () => {
    const { started, start } = fakeSessions();
    const setup = createKeySetup({
      modules: EXCHANGES,
      version: '1.2.3',
      start,
      openBrowser: async () => {
        throw new Error('no display');
      },
    });
    await expect(setup.open({})).rejects.toThrow('no display');
    expect(started[0].closed).toBe(true);
  });

  it('describes changes by name', () => {
    expect(
      describeChanges({
        reason: 'finished',
        changes: [
          { exchange: 'okx', profile: 'default', saved: ['apiKey'], cleared: ['baseUrl'], removed: false },
          { exchange: 'upbit', profile: 'old', saved: [], cleared: [], removed: true },
        ],
      }),
    ).toEqual(['okx:default — saved apiKey; cleared baseUrl', 'upbit:old — all stored keys deleted']);
  });
});

describe('opening the browser', () => {
  it('never happens in tests, and only for a local setup address', async () => {
    await expect(openInBrowser('http://127.0.0.1:50000/#abc_DEF-123')).rejects.toThrow(/turned off/);
    for (const url of ['https://example.com/', 'http://127.0.0.1:50000/#a"; do shell script "x', 'http://127.0.0.1:50000/path', 'http://localhost:50000/', "http://127.0.0.1:50000/#a'b", 'file:///etc/passwd']) {
      await expect(openInBrowser(url)).rejects.toThrow(/not a local setup page/);
    }
  });
});
