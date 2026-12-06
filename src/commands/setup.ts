import * as readline from 'readline';
import { Command } from 'commander';
import { secretStoreName } from '../core/secrets';
import { action, parseInteger, type MissingKeysHandler } from '../core/cli';
import { DEFAULT_PROFILE, validateProfileName } from '../core/config';
import { ActionableError } from '../core/errors';
import { EXCHANGES, findExchange } from '../exchanges/registry';
import { openInBrowser, type BrowserOpener } from '../setup/browser';
import { storeInfo } from '../setup/forms';
import { describeChanges } from '../setup/launcher';
import { DEFAULT_IDLE_MS, startSetupSession } from '../setup/session';

/**
 * Whether a person is at this terminal. A question is never put to a script, a pipe, an AI tool's child process
 * (`TOOLKIT_NO_FILE_INPUT`), a CI job or a test.
 */
export function atTerminal(env: NodeJS.ProcessEnv = process.env, stdin: { isTTY?: boolean } = process.stdin, stderr: { isTTY?: boolean } = process.stderr): boolean {
  return !!stdin.isTTY && !!stderr.isTTY && !env.CI && !env.VITEST && env.TOOLKIT_NO_BROWSER !== '1' && !env.TOOLKIT_NO_FILE_INPUT;
}

function askAtTerminal(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) =>
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    }),
  );
}

export interface KeySetupOfferDeps {
  interactive?: () => boolean;
  ask?: (question: string) => Promise<string>;
  openBrowser?: BrowserOpener;
  start?: typeof startSetupSession;
  say?: (line: string) => void;
}

/**
 * When a command stops because keys are missing and a person is at the terminal: ask, show the key registration page
 * with that exchange and account selected, and wait until they are done — the command they typed then goes on.
 */
export function keySetupOffer(version: string, deps: KeySetupOfferDeps = {}): MissingKeysHandler {
  return async (missing) => {
    if (!(deps.interactive ?? atTerminal)()) return false;
    const say = deps.say ?? ((line: string) => console.error(line));
    const who = missing.profile === DEFAULT_PROFILE ? missing.exchange : `${missing.exchange} (account ${missing.profile})`;
    const answer = (await (deps.ask ?? askAtTerminal)(`No keys are registered for ${who} yet. Open the key registration page in your browser now? (키 등록 페이지를 열까요?) [Y/n] `)).trim().toLowerCase();
    if (answer !== '' && answer !== 'y' && answer !== 'yes') return false;
    const session = await (deps.start ?? startSetupSession)({ modules: EXCHANGES, version, exchange: missing.exchange, profile: missing.profile, idleMs: DEFAULT_IDLE_MS });
    try {
      await (deps.openBrowser ?? openInBrowser)(session.url);
    } catch (err) {
      session.close();
      say(`Could not open a browser (${err instanceof Error ? err.message : String(err)}).`);
      return false;
    }
    say('The key registration page is open in your browser: it shows how to get the key. Press Done there when the keys are in — this command then goes on.');
    const onSignal = () => session.close();
    process.once('SIGINT', onSignal);
    try {
      await session.done;
    } finally {
      process.off('SIGINT', onSignal);
    }
    return true;
  };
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
        const manual = () => console.error(`Open this address in a browser on this machine (it stops working when the page closes):\n  ${session.url}`);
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
        const ending = summary.reason === 'expired' ? `The page closed after ${opts.timeout} minutes without activity. ` : '';
        return lines.length ? `${ending}Changes (secret store: ${where}):\n${lines.map((l) => `  ${l}`).join('\n')}` : `${ending}Nothing was changed.`;
      }),
    );
}
