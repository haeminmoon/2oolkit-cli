import { readFileSync } from 'fs';
import { InvalidArgumentError, type Command } from 'commander';
import { action, confirmWrite, parseInteger, readCommand, writeCommand } from '../../../core/cli';
import { buildBuilderReportQuery, buildBuilderWalletKeyBody, buildBuilderWalletMessageQuery } from '../client';
import { ID, parseIso, parseUuid, privateClient, publicClient, rows } from './shared';

/** `--message` text, or `@path` to read it from a file (the SIWE message spans several lines). */
export function readMessageArg(value: string): string {
  if (!value.startsWith('@')) return value;
  try {
    return readFileSync(value.slice(1), 'utf8').replace(/\r?\n$/, '');
  } catch (err) {
    throw new InvalidArgumentError(`cannot read message file ${value.slice(1)}: ${(err as Error).message}`);
  }
}

const limit = (v: string) => {
  const n = parseInteger(v, 'limit');
  if (n < 1 || n > 500) throw new InvalidArgumentError('limit must be an integer 1-500');
  return n;
};

/** Builder program: attributed fills/volume and wallet-signed trading keys for your users. */
export function registerBuilderCommands(cmd: Command): void {
  const builder = cmd.command('builder').description('Builder program: attributed fills/volume, wallet-signed user keys (see also `account builder-code`)');

  const report = (name: string, description: string, fetch: 'fills' | 'volume') =>
    readCommand(builder, name, description)
      .requiredOption('--start <time>', 'window start (inclusive; within the last 35 days)', (v) => parseIso(v, 'start'))
      .requiredOption('--end <time>', 'window end (exclusive; window ≤ 31 days)', (v) => parseIso(v, 'end'))
      .option('--user <uuid>', 'one QFEX user', parseUuid)
      .option('--limit <n>', '1-500 (default 100)', limit)
      .option('--cursor <cursor>', 'next_cursor of the previous page (409 = expired, restart)')
      .action(
        action(async (opts) => {
          const q = { start: opts.start, end: opts.end, userId: opts.user, limit: opts.limit, cursor: opts.cursor };
          buildBuilderReportQuery(q);
          const c = privateClient();
          return rows(fetch === 'fills' ? await c.getBuilderFills(q) : await c.getBuilderUserVolume(q), opts);
        }),
      );

  report('fills', 'Fill sides attributed to your builder code(s), by execution time (primary-account key, view_balance)', 'fills');
  report('user-volume', 'Attributed USD notional and fill count per QFEX user', 'volume');

  readCommand(builder, 'wallet-message', 'SIWE message a wallet signs to authorize a builder-issued trading key (public; valid 10 min)')
    .requiredOption('--address <address>', 'user wallet address (0x…)')
    .requiredOption('--builder-code <uuid>', 'your builder code', parseUuid)
    .option('--domain <host>', 'website hostname in the message (default www.qfex.com)')
    .action(
      action(async (opts) => {
        const params = { address: opts.address, builderCode: opts.builderCode, domain: opts.domain };
        buildBuilderWalletMessageQuery(params);
        return publicClient().getBuilderWalletMessage(params);
      }),
    );

  writeCommand(builder, 'wallet-key-create', "Create (or replace) a wallet user's main-account trading key from their signed message (builder key needs register_user)")
    .requiredOption('--message <text|@file>', 'the wallet message exactly as returned by `builder wallet-message` (@path reads a file)', readMessageArg)
    .requiredOption('--signature <hex>', '0x-prefixed 65-byte personal_sign signature of the message')
    .action(
      action(async (opts) => {
        const body = buildBuilderWalletKeyBody({ message: opts.message, signature: opts.signature });
        const note = "replaces the user's previous builder-<username> key; the response holds the user's secret key (shown once)";
        if (!confirmWrite(opts, { exchange: ID, action: 'builder.wallet-key-create', request: { method: 'POST', path: '/builder/web3/api-key', body }, note })) return;
        return privateClient().createBuilderWalletApiKey(body);
      }),
    );
}
