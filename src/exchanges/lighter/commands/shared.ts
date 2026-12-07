import { InvalidArgumentError, type Command } from 'commander';
import { confirmWrite, parseInteger, parseTime } from '../../../core/cli';
import { missingCredentials, requireCredentials, resolveCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { LighterClient, type LighterClientOptions } from '../client';
import { LIGHTER_CREDENTIALS } from '../credentials';
import { LIGHTER_ENVS, type LighterEnv, type LighterTxOptions } from '../types';

export const ID = 'lighter';

function settings() {
  return resolveCredentials(ID, LIGHTER_CREDENTIALS);
}

function options(s: Record<string, string | undefined>): LighterClientOptions {
  const env = (s.env ?? 'mainnet') as LighterEnv;
  if (!LIGHTER_ENVS.includes(env)) {
    throw new ActionableError(`lighter env must be one of ${LIGHTER_ENVS.join(', ')}`, `2oolkit config set lighter env mainnet`);
  }
  const integrator = s.integratorAccountIndex
    ? {
        accountIndex: s.integratorAccountIndex,
        takerFee: s.integratorTakerFee ? Number(s.integratorTakerFee) : undefined,
        makerFee: s.integratorMakerFee ? Number(s.integratorMakerFee) : undefined,
      }
    : undefined;
  return { env, integrator };
}

/** No secrets: market data, explorer, public account reads (uses the configured account index as default). */
export function publicClient(): LighterClient {
  const s = settings();
  return new LighterClient(
    { accountIndex: s.accountIndex || undefined, apiKeyIndex: s.apiKeyIndex ? parseInteger(s.apiKeyIndex, 'apiKeyIndex') : undefined },
    options(s),
  );
}

/** Private reads: account index + (read-only token or API key). */
export function readClient(): LighterClient {
  const s = settings();
  if (!s.accountIndex) {
    throw missingCredentials(ID, ['accountIndex'], 'lighter: missing accountIndex (env LIGHTER_ACCOUNT_INDEX)', '2oolkit config set lighter accountIndex <index>');
  }
  if (!s.authToken && !(s.apiPrivateKey && s.apiKeyIndex)) {
    throw missingCredentials(
      ID,
      ['apiPrivateKey'],
      'lighter: private reads need an auth token: a read-only token or the API key',
      '2oolkit config set lighter authToken  /  2oolkit config set lighter apiPrivateKey',
    );
  }
  return new LighterClient(
    {
      accountIndex: s.accountIndex,
      authToken: s.authToken,
      apiPrivateKey: s.apiPrivateKey,
      apiKeyIndex: s.apiKeyIndex ? parseInteger(s.apiKeyIndex, 'apiKeyIndex') : undefined,
      ethPrivateKey: s.ethPrivateKey,
    },
    options(s),
  );
}

/** Signing client: API private key + account index + API key index (L1 wallet key optional). */
export function signerClient(): LighterClient {
  const c = requireCredentials(ID, LIGHTER_CREDENTIALS);
  return new LighterClient(
    {
      apiPrivateKey: c.apiPrivateKey,
      accountIndex: c.accountIndex,
      apiKeyIndex: parseInteger(c.apiKeyIndex, 'apiKeyIndex'),
      ethPrivateKey: c.ethPrivateKey,
      authToken: c.authToken,
    },
    options(c),
  );
}

/** Account index + L1 wallet only (API-key registration, where no API key exists yet). */
export function walletClient(): LighterClient {
  const s = settings();
  if (!s.ethPrivateKey) {
    throw missingCredentials(ID, ['ethPrivateKey'], 'lighter: this action needs the L1 wallet key (env LIGHTER_ETH_PRIVATE_KEY)', '2oolkit config set lighter ethPrivateKey');
  }
  return new LighterClient(
    {
      accountIndex: s.accountIndex || undefined,
      ethPrivateKey: s.ethPrivateKey,
      apiPrivateKey: s.apiPrivateKey,
      apiKeyIndex: s.apiKeyIndex ? parseInteger(s.apiKeyIndex, 'apiKeyIndex') : undefined,
    },
    options(s),
  );
}

// ─── parsers ─────────────────────────────────────────────────────────

/** "30s" "5m" "2h" "7d" or plain seconds → milliseconds */
export function parseDuration(value: string, name = 'duration'): number {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)?$/.exec(value.trim());
  if (!m) throw new InvalidArgumentError(`${name} must look like 90s, 15m, 2h or 7d, got "${value}"`);
  const n = Number(m[1]);
  const unit = m[2] ?? 's';
  const mult = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit] as number;
  return Math.round(n * mult);
}

export function parseIndex(value: string, name = 'index'): string {
  if (!/^\d+$/.test(value.trim())) throw new InvalidArgumentError(`${name} must be a non-negative integer, got "${value}"`);
  return value.trim();
}

export function parseIntList(value: string, name = 'list'): number[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => parseInteger(s, name));
}

/** Expiry from --expiry <time> or --expire-in <duration>. */
export function expiryFrom(opts: { expiry?: number; expireIn?: number }, now = Date.now()): number | undefined {
  if (opts.expiry !== undefined && opts.expireIn !== undefined) throw new ActionableError('pass --expiry or --expire-in, not both');
  if (opts.expiry !== undefined) return opts.expiry;
  if (opts.expireIn !== undefined) return now + opts.expireIn;
  return undefined;
}

export const timeOpt = (v: string) => parseTime(v);

// ─── tx options ──────────────────────────────────────────────────────

/** Adds --nonce and --skip-nonce to a write command that signs a transaction. */
export function withTxOptions(cmd: Command): Command {
  return cmd
    .option('--nonce <n>', 'explicit nonce for the API key (default: managed via nextNonce)', (v) => parseIndex(v, 'nonce'))
    .option('--skip-nonce', 'set the SkipNonce attribute (any nonce above the previous one is accepted)')
    .option('--wait [sec]', 'after acceptance, poll the tx until it executes (default 15 s) and report app errors', (v) => parseInteger(v, 'wait'));
}

/**
 * Sign + send with the signing client; with --wait, poll GET /api/v1/tx until the tx executes
 * (code 200 only means accepted — the sequencer can still reject it as a no-op).
 */
export async function sendAndWait<T>(opts: { wait?: number | boolean }, fn: (c: LighterClient) => Promise<T>): Promise<unknown> {
  const c = signerClient();
  const res = await fn(c);
  if (!opts.wait) return res;
  const timeoutMs = (typeof opts.wait === 'number' ? opts.wait : 15) * 1000;
  const hashes = (res as { tx_hash?: unknown }).tx_hash;
  const list = Array.isArray(hashes) ? (hashes as string[]) : typeof hashes === 'string' ? [hashes] : [];
  const execution = [];
  for (const h of list) {
    const r = await c.waitTx(h, timeoutMs, 1000);
    execution.push(clean({ tx_hash: h, executed: r.executed, failed: r.failed, app_error: r.appError || undefined, status: r.tx?.status }));
  }
  return { ...(res as object), execution: Array.isArray(hashes) ? execution : execution[0] };
}

export function txOptions(opts: { nonce?: string; skipNonce?: boolean }): LighterTxOptions {
  return { nonce: opts.nonce, skipNonce: opts.skipNonce || undefined };
}

/** Self-trade prevention + integrator flags for order-like commands. */
export function withOrderAttributes(cmd: Command): Command {
  return cmd
    .option('--stp <mode>', 'self-trade behaviour: expire-maker | expire-taker | expire-both | reduce')
    .option('--stp-scope <scope>', 'self-trade equality: account | master')
    .option('--integrator <account>', 'partner (integrator) account index for attribution', (v) => parseIndex(v, 'integrator'))
    .option('--integrator-taker-fee <ticks>', 'partner taker fee (1e6 = 100%)', (v) => parseInteger(v, 'integrator-taker-fee'))
    .option('--integrator-maker-fee <ticks>', 'partner maker fee (1e6 = 100%)', (v) => parseInteger(v, 'integrator-maker-fee'));
}

const STP: Record<string, number> = { 'expire-maker': 0, 'expire-taker': 1, 'expire-both': 2, reduce: 3 };
const STP_SCOPE: Record<string, number> = { account: 0, master: 1 };

export function orderAttributes(opts: {
  stp?: string;
  stpScope?: string;
  integrator?: string;
  integratorTakerFee?: number;
  integratorMakerFee?: number;
}): LighterTxOptions {
  if (opts.stp !== undefined && STP[opts.stp] === undefined) throw new ActionableError('--stp must be expire-maker, expire-taker, expire-both or reduce');
  if (opts.stpScope !== undefined && STP_SCOPE[opts.stpScope] === undefined) throw new ActionableError('--stp-scope must be account or master');
  return {
    selfTradeBehaviorMode: opts.stp === undefined ? undefined : STP[opts.stp],
    selfTradeEqualityMode: opts.stpScope === undefined ? undefined : STP_SCOPE[opts.stpScope],
    integratorAccountIndex: opts.integrator,
    integratorTakerFee: opts.integratorTakerFee,
    integratorMakerFee: opts.integratorMakerFee,
  };
}

/** Strip undefined so previews stay readable. */
export function clean<T extends object>(o: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out as Partial<T>;
}

/** confirmWrite wrapper with the exchange id filled in. */
export function confirm(opts: { yes?: boolean; json?: boolean; output?: string }, action: string, request: unknown, note?: string): boolean {
  return confirmWrite(opts, { exchange: ID, action, request, note });
}

export const ROUTES = ['perps', 'spot'] as const;
export const routeCode = (r: 'perps' | 'spot' | undefined) => (r === 'spot' ? 1 : 0);
