import { type Command, InvalidArgumentError } from 'commander';
import { parseInteger, parseTime } from '../../../core/cli';
import { parseSwitch, resolveCredentials } from '../../../core/config';
import { ArcusClient, type ArcusCredentials } from '../client';
import { ARCUS_CREDENTIALS } from '../credentials';
import type { ArcusEnv } from '../constants';

export const ID = 'arcus';

/** Effective settings (env → config → default). Never throws. */
export function settings(): Record<string, string | undefined> {
  return resolveCredentials(ID, ARCUS_CREDENTIALS);
}

/** `testnet` is a yes/no switch; a value that is neither is an error rather than "mainnet". */
export function envFromSettings(s = settings()): ArcusEnv {
  return parseSwitch(s.testnet, 'arcus testnet') ? 'testnet' : 'mainnet';
}

export interface ClientFlags {
  accountIndex?: number;
}

/**
 * Client built from config + a per-command subaccount override. Missing keys only fail when an operation
 * needs them (the client raises an ActionableError naming the setting). Reads for another address pass it
 * per call (`readSel`), so they never touch the configured identity.
 */
export function makeClient(flags: ClientFlags = {}): ArcusClient {
  const s = settings();
  const creds: ArcusCredentials = {
    apiKey: s.apiKey,
    secretKey: s.secretKey,
    walletPrivateKey: s.walletPrivateKey,
    address: s.address,
    keyLabel: s.keyLabel,
    accountIndex: flags.accountIndex ?? parseAccountIndex(s.accountIndex ?? '0'),
  };
  return new ArcusClient(creds, { env: envFromSettings(s) });
}

/** Public market data needs no credentials. */
export function publicClient(): ArcusClient {
  return new ArcusClient({}, { env: envFromSettings() });
}

export function parseAccountIndex(value: string): number {
  const n = parseInteger(value, 'account-index');
  if (n < 0 || n > 9) throw new InvalidArgumentError('account-index must be 0-9');
  return n;
}

export function parseKeyScope(value: string): number {
  const n = parseInteger(value, 'account-index');
  if (!((n >= 0 && n <= 9) || n === 255)) throw new InvalidArgumentError('account-index must be 0-9 or 255 (all subaccounts)');
  return n;
}

export function parseAddress(value: string): string {
  if (!/^(0x)?[0-9a-fA-F]{40}$/.test(value.trim())) throw new InvalidArgumentError(`address must be a 40-hex Ethereum address, got "${value}"`);
  return value.trim();
}

/** `--address` + `--account-index` for account-scoped reads (any address — reads are public). */
export function withReadAccount(cmd: Command): Command {
  return cmd
    .option('--address <0x…>', 'account address (default: configured / derived from the wallet key)', parseAddress)
    .option('--account-index <n>', 'subaccount 0-9 (default: configured accountIndex)', parseAccountIndex);
}

/** `--account-index` for writes. */
export function withWriteAccount(cmd: Command): Command {
  return cmd.option('--account-index <n>', 'subaccount 0-9 (default: configured accountIndex)', parseAccountIndex);
}

/** `--start/--end` (parseTime) and `--limit`. */
export function withWindow(cmd: Command, max = 1000): Command {
  return cmd
    .option('--start <time>', 'window start (epoch ms/s or date)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'window end (epoch ms/s or date)', (v) => parseTime(v, 'end'))
    .option('--limit <n>', `max rows (≤ ${max})`, (v) => parseInteger(v, 'limit'));
}

/** Epoch ms → epoch µs (the unit of every Arcus list window except apiKeys / affiliate). */
export function toUs(ms: number | undefined): number | undefined {
  return ms === undefined ? undefined : ms * 1000;
}

/** Selector passed to account reads. */
export function readSel(opts: { address?: string; accountIndex?: number }) {
  return { address: opts.address, accountIndex: opts.accountIndex };
}
