import { Command } from 'commander';
import { secretStoreName } from '../core/secrets';
import { action, parseInteger } from '../core/cli';
import { validateProfileName } from '../core/config';
import { ActionableError } from '../core/errors';
import { EXCHANGES, findExchange } from '../exchanges/registry';
import { openInBrowser, type BrowserOpener } from '../setup/browser';
import { storeInfo } from '../setup/forms';
import { describeChanges } from '../setup/launcher';
import { startSetupSession } from '../setup/session';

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
