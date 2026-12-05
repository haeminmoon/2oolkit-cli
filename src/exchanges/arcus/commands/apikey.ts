import type { Command } from 'commander';
import { action, confirmWrite, parseInteger, parseTime, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { maskSecret } from '../../../core/config';
import { ALL_SUBACCOUNTS, DEFAULT_API_WALLET_NAME, DEFAULT_KEY_LABEL, DEFAULT_KEY_VALID_DAYS } from '../constants';
import { deriveApiKeyPair, generateApiKeyPair, normalizeApiKey, walletAddress } from '../signing';
import type { ApiKeyEntry } from '../types';
import { ID, makeClient, parseAccountIndex, parseAddress, parseKeyScope, settings } from './shared';

function scopeLabel(e: ApiKeyEntry): string {
  return e.allSubaccounts ? 'all subaccounts' : `index ${e.accountIndex} only`;
}

/** Registration health of the key in use (like resolveTradingKey, but read-only — never auto-provisions). */
export function describeKey(entry: ApiKeyEntry | undefined, accountIndex: number, nowMs = Date.now()) {
  if (!entry) return { registered: false, problem: 'not registered — run `2oolkit arcus apikey create`' };
  const daysLeft = entry.validUntil ? Math.floor((Number(entry.validUntil) - nowMs) / 86_400_000) : undefined;
  const covers = entry.allSubaccounts === true || entry.accountIndex === accountIndex;
  return {
    registered: entry.status === 'ACTIVE',
    status: entry.status,
    scope: scopeLabel(entry),
    name: entry.apiWalletName,
    permissions: entry.permissions,
    validUntil: entry.validUntil ? new Date(Number(entry.validUntil)).toISOString() : 'no expiry',
    daysLeft,
    problem:
      entry.status !== 'ACTIVE'
        ? `status ${entry.status}`
        : !covers
          ? `cannot trade index ${accountIndex}: orders would get HTTP 403 while reads keep working`
          : daysLeft !== undefined && daysLeft <= 7
            ? `expires in ${daysLeft} day(s)`
            : undefined,
  };
}

export function registerApiKeyCommands(cmd: Command): void {
  const apikey = cmd.command('apikey').description('Ed25519 API keys: status, list, local generate/derive, wallet-signed create/revoke');

  readCommand(apikey, 'status', 'Resolved identity (address, API key, source) and its registration / scope / expiry').action(
    action(async () => {
      const s = settings();
      const client = makeClient();
      const accountIndex = client.getAccountIndex();
      const out: Record<string, unknown> = { env: client.env, accountIndex };
      out.address = client.hasAddress() ? client.getAddress() : '(not set)';
      if (!client.canSign() && !s.apiKey) {
        out.apiKey = '(not set)';
        out.hint = 'set secretKey, or walletPrivateKey to derive a key (2oolkit arcus apikey derive)';
        return out;
      }
      out.apiKey = client.getApiKey();
      out.source = s.secretKey ? 'secretKey' : s.walletPrivateKey ? `derived from walletPrivateKey (label "${s.keyLabel ?? DEFAULT_KEY_LABEL}")` : 'apiKey only (read-only)';
      if (!client.hasAddress()) return out;
      const res = await client.getApiKeys();
      const entry = res.apiKeys?.find((k) => k.apiKey?.toLowerCase() === String(out.apiKey).toLowerCase());
      return { ...out, ...describeKey(entry, accountIndex) };
    }),
  );

  readCommand(apikey, 'list', 'API keys registered to an address (public)')
    .option('--address <0x…>', 'address (default: configured)', parseAddress)
    .option('--account-index <n>', 'only keys of this subaccount partition', parseAccountIndex)
    .option('--start <time>', 'createdAt from (epoch ms/s or date)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'createdAt to', (v) => parseTime(v, 'end'))
    .option('--limit <n>', 'max keys (≤ 1000)', (v) => parseInteger(v, 'limit'))
    .action(
      action(async (opts) =>
        makeClient().getApiKeys({ address: opts.address, accountIndex: opts.accountIndex, limit: opts.limit, from: opts.start, to: opts.end }),
      ),
    );

  readCommand(apikey, 'generate', 'Generate a random Ed25519 key pair locally (nothing is sent; store the secret yourself)').action(
    action(async () => ({ ...generateApiKeyPair(), note: 'register publicKey with `apikey create --public-key …`; the secret is shown only now' })),
  );

  readCommand(apikey, 'derive', 'Derive the deterministic trading key from walletPrivateKey + label (local, nothing is sent)')
    .option('--label <label>', 'derivation label (default: configured keyLabel)')
    .option('--show-secret', 'also print the derived secret key')
    .action(
      action(async (opts) => {
        const s = settings();
        if (!s.walletPrivateKey) throw new ActionableError('walletPrivateKey is not set', '2oolkit config set arcus walletPrivateKey');
        const label = opts.label ?? s.keyLabel ?? DEFAULT_KEY_LABEL;
        const pair = deriveApiKeyPair(s.walletPrivateKey, label);
        return { address: walletAddress(s.walletPrivateKey), label, publicKey: pair.publicKey, secretKey: opts.showSecret ? pair.secretKey : maskSecret(pair.secretKey) };
      }),
    );

  writeCommand(apikey, 'create', 'Register an Ed25519 public key for the wallet (EIP-712, wallet-signed)')
    .option('--public-key <hex>', 'key to register (default: the configured / derived trading key)')
    .option('--name <name>', 'API wallet name (needed again to revoke)', DEFAULT_API_WALLET_NAME)
    .option('--account-index <n>', 'scope: 0-9 one subaccount, 255 all subaccounts', parseKeyScope, ALL_SUBACCOUNTS)
    .option('--valid-days <n>', 'lifetime in days, 1-180 from server time', (v) => parseInteger(v, 'valid-days'), DEFAULT_KEY_VALID_DAYS)
    .option('--no-nonce', 'sign the legacy nonce-less type (default: replay-protected type with a ns nonce)')
    .option('--wait', 'poll until the key is ACTIVE (up to 60 s)')
    .action(
      action(async (opts) => {
        if (opts.validDays < 1 || opts.validDays > 180) throw new ActionableError('--valid-days must be 1-180');
        const client = makeClient();
        const publicKey = normalizeApiKey(opts.publicKey ?? client.getApiKey());
        const s = settings();
        const preview = {
          address: s.walletPrivateKey ? walletAddress(s.walletPrivateKey) : '(walletPrivateKey not set)',
          publicKey,
          apiWalletName: opts.name,
          accountIndex: opts.accountIndex,
          validUntil: `server time + ${opts.validDays} days`,
          nonce: opts.nonce !== false,
        };
        if (!confirmWrite(opts, { exchange: ID, action: 'apikey.create', request: preview })) return;
        const validUntilMs = (await client.serverNowMs()) + opts.validDays * 86_400_000;
        const res = await client.createApiKey({ publicKey, apiWalletName: opts.name, accountIndex: opts.accountIndex, validUntilMs, nonce: opts.nonce === false ? false : undefined });
        if (!opts.wait) return res;
        const active = await client.waitForApiKeyActive(publicKey);
        return { created: res, active: active ?? 'not ACTIVE within 60 s — it may still be ingesting' };
      }),
    );

  writeCommand(apikey, 'revoke', 'Revoke an API key (EIP-712, wallet-signed; works for lost keys)')
    .option('--public-key <hex>', 'key to revoke (default: the configured / derived trading key)')
    .option('--name <name>', 'API wallet name used at creation (default: read from the key listing)')
    .option('--account-index <n>', 'scope used at creation (default: read from the key listing)', parseKeyScope)
    .option('--no-nonce', 'sign the legacy nonce-less type')
    .action(
      action(async (opts) => {
        const client = makeClient();
        const publicKey = normalizeApiKey(opts.publicKey ?? client.getApiKey());
        let name: string | undefined = opts.name;
        let accountIndex: number | undefined = opts.accountIndex;
        if (name === undefined || accountIndex === undefined) {
          const entry = (await client.getApiKeys()).apiKeys?.find((k) => k.apiKey?.toLowerCase() === publicKey);
          if (!entry) throw new ActionableError(`key ${publicKey.slice(0, 12)}… is not registered to this address`, 'pass --name and --account-index explicitly');
          name ??= entry.apiWalletName ?? DEFAULT_API_WALLET_NAME;
          accountIndex ??= entry.allSubaccounts ? ALL_SUBACCOUNTS : (entry.accountIndex ?? 0);
        }
        const params = { publicKey, apiWalletName: name, accountIndex, nonce: opts.nonce === false ? (false as const) : undefined };
        if (!confirmWrite(opts, { exchange: ID, action: 'apikey.revoke', request: { ...params, nonce: opts.nonce !== false } })) return;
        return client.revokeApiKey(params);
      }),
    );
}
