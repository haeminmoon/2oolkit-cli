import * as readline from 'readline';
import { Command } from 'commander';
import { secretStoreName } from '../core/secrets';
import { action, parseInteger, type MissingKeysHandler } from '../core/cli';
import { DEFAULT_PROFILE, validateProfileName } from '../core/config';
import { ActionableError } from '../core/errors';
import { EXCHANGES, findExchange } from '../exchanges/registry';
import * as os from 'os';
import { openInBrowser, tunnelCommand, type BrowserOpener } from '../setup/browser';
import { storeInfo } from '../setup/forms';
import { describeChanges } from '../setup/launcher';
import { DEFAULT_IDLE_MS, startSetupSession } from '../setup/session';

/**
 * Whether a person is at this terminal. A question is never put to a script, a pipe, an AI tool's child process
 * (`TOOLKIT_NO_FILE_INPUT`), a CI job, a test, or where opening a browser is turned off (`TOOLKIT_NO_BROWSER`, any
 * value — the same reading as `openInBrowser`).
 */
export function atTerminal(env: NodeJS.ProcessEnv = process.env, stdin: { isTTY?: boolean } = process.stdin, stderr: { isTTY?: boolean } = process.stderr): boolean {
  return !!stdin.isTTY && !!stderr.isTTY && !env.CI && !env.VITEST && !env.TOOLKIT_NO_BROWSER && !env.TOOLKIT_NO_FILE_INPUT;
}

/** How long a question waits: what only looks like a terminal (a session nobody watches) must not hold a command forever. */
export const ASK_TIMEOUT_MS = 120_000;

/**
 * One line typed at the terminal; `undefined` when none came — the input ended (Ctrl-D) or nobody answered in time.
 * No answer is never taken for a yes.
 *
 * Plain line input (`terminal: false`): readline's cursor control would go through the terminal guard, which shows
 * control sequences as text, and Ctrl-C stays the terminal's own interrupt — the program ends as it does anywhere
 * else, not silently with exit code 0.
 */
export function askLine(question: string, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stderr, timeoutMs: number = ASK_TIMEOUT_MS): Promise<string | undefined> {
  const rl = readline.createInterface({ input, output, terminal: false });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (answer: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (answer === undefined) output.write('\n'); // the question's line was never ended by an Enter
      rl.close();
      resolve(answer);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    rl.once('close', () => finish(undefined));
    rl.question(question, (answer) => finish(answer));
  });
}

export interface KeySetupOfferDeps {
  interactive?: () => boolean;
  ask?: (question: string) => Promise<string | undefined>;
  openBrowser?: BrowserOpener;
  start?: typeof startSetupSession;
  say?: (line: string) => void;
}

/**
 * When a command stops because keys are missing and a person is at the terminal: ask, show the key registration page
 * with that exchange and account selected, and wait for Done there. Only Done counts as "the keys are in": a page that
 * was cancelled here (Ctrl-C) or left alone until it closed must not let the command go on.
 */
export function keySetupOffer(version: string, deps: KeySetupOfferDeps = {}): MissingKeysHandler {
  return async (missing, context) => {
    if (!(deps.interactive ?? atTerminal)()) return 'declined';
    const say = deps.say ?? ((line: string) => console.error(line));
    const profile = missing.profile ?? DEFAULT_PROFILE;
    const who = profile === DEFAULT_PROFILE ? missing.exchange : `${missing.exchange} (account ${profile})`;
    const answer = await (deps.ask ?? askLine)(`${who} needs keys that are not registered yet (${missing.missing.join(', ')}). Open the key registration page in your browser now? (키 등록 페이지를 열까요?) [Y/n] `);
    const said = answer?.trim().toLowerCase();
    if (said !== '' && said !== 'y' && said !== 'yes') return 'declined';
    const session = await (deps.start ?? startSetupSession)({ modules: EXCHANGES, version, exchange: missing.exchange, profile, idleMs: DEFAULT_IDLE_MS });
    try {
      await (deps.openBrowser ?? openInBrowser)(session.url);
    } catch (err) {
      session.close();
      say(
        `Could not open a browser (${err instanceof Error ? err.message : String(err)}). On a machine without a screen, type the key in the terminal instead (2oolkit config set ${missing.exchange} <key>, typed hidden), or reach the page through an SSH tunnel (2oolkit setup ${missing.exchange} --no-open --port <n>).`,
      );
      return 'declined';
    }
    say(
      context.continues
        ? 'The key registration page is open in your browser: it shows how to get the key. Press Done there when the keys are in — this command then goes on (Ctrl-C here cancels).'
        : 'The key registration page is open in your browser: it shows how to get the key. Press Done there when the keys are in, then run this command again — a request that changes something is not sent on its own (Ctrl-C here cancels).',
    );
    const onSignal = () => {
      say(''); // the terminal has just echoed ^C on this line
      session.close();
    };
    process.once('SIGINT', onSignal);
    let reason: string;
    try {
      reason = (await session.done).reason;
    } finally {
      process.off('SIGINT', onSignal);
    }
    if (reason === 'finished') return 'registered';
    say(
      reason === 'expired'
        ? 'The key registration page closed after a while without activity. The command was not run: run it again when the keys are in.'
        : 'The key registration page was closed before Done. The command was not run.',
    );
    return 'stopped';
  };
}

/**
 * What is said when the page has to be opened by hand: its address, and — for a machine without a screen — the
 * command that brings the page to the browser of one's own computer.
 */
export function manualLines(url: string, port: number, env: NodeJS.ProcessEnv = process.env): string {
  let user = '';
  try {
    user = os.userInfo().username;
  } catch {
    // no name: the line says <user>
  }
  return [
    'Open this address in a browser on this machine (it stops working when the page closes):',
    `  ${url}`,
    'No browser on this machine (a server)? Run this on your own computer, then open the same address there:',
    `  ${tunnelCommand(port, user, env)}`,
  ].join('\n');
}

interface SetupOptions {
  profile?: string;
  open: boolean;
  port?: number;
  timeout: number;
}

/**
 * `2oolkit setup`: register keys on a page in the browser instead of the terminal. The page is served by this process
 * on 127.0.0.1 only and closes when the user presses Done, on Ctrl-C, or after the idle time.
 */
export function registerSetupCommand(program: Command, version: string, openBrowser: BrowserOpener = openInBrowser): void {
  program
    .command('setup [exchange]')
    .description('Register API keys on a page in your browser. The page is served from this machine only; keys go straight to the secret store and are never printed')
    .option('-P, --profile <name>', 'account (profile) to show first')
    .option('--no-open', 'do not open a browser; print the address instead (it answers only on this machine — reach it from elsewhere through an SSH tunnel)')
    .option('--port <n>', 'port to serve on (default: a free one)', (v: string) => parseInteger(v, 'port'))
    .option('--timeout <minutes>', 'close after this many minutes without activity', (v: string) => parseInteger(v, 'timeout'), 10)
    .action(
      action(async (exchange: string | undefined, opts: SetupOptions) => {
        if (exchange !== undefined && !findExchange(exchange)) throw new ActionableError(`unknown exchange "${exchange}"`, '2oolkit exchanges');
        if (opts.profile !== undefined) validateProfileName(opts.profile);
        if (opts.timeout < 1 || opts.timeout > 30) throw new ActionableError('--timeout must be between 1 and 30 minutes', 'a page stays open for 30 minutes at most; run the command again for more time');
        if (opts.port !== undefined && (opts.port < 1 || opts.port > 65535)) throw new ActionableError('--port must be between 1 and 65535');

        const idleMs = opts.timeout * 60_000;
        const session = await startSetupSession({ modules: EXCHANGES, version, exchange, profile: opts.profile, port: opts.port, idleMs });
        const onSignal = () => session.close();
        process.once('SIGINT', onSignal);
        process.once('SIGTERM', onSignal);

        // Progress goes to stderr; the address appears only when the user has to open it by hand.
        const manual = () => console.error(manualLines(session.url, session.port));
        if (opts.open) {
          try {
            await openBrowser(session.url);
            console.error('The key registration page is open in your browser. Press Done there when you are finished (Ctrl-C here cancels).');
          } catch (err) {
            console.error(`Could not open a browser (${err instanceof Error ? err.message : String(err)}).`);
            manual();
          }
        } else manual();

        const summary = await session.done;
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);

        const store = storeInfo();
        const where = store.backend === 'file' ? store.path : secretStoreName(store.backend);
        const lines = describeChanges(summary);
        const ending = summary.reason === 'expired' ? `The page closed after ${opts.timeout} min without activity. ` : '';
        return lines.length ? `${ending}Changes (secret store: ${where}):\n${lines.map((l) => `  ${l}`).join('\n')}` : `${ending}Nothing was changed.`;
      }),
    );
}
