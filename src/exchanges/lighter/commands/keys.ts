import type { Command } from 'commander';
import { action, oneOf, parseInteger, parseJson, parseList, readCommand, secretOption, writeCommand } from '../../../core/cli';
import { resolveCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { LIGHTER_CREDENTIALS } from '../credentials';
import { generateLighterApiKey, lighterApiKeySlotEmpty, lighterKeyTypeOf, lighterPublicKeyFromPrivateKey } from '../signing';
import { confirm, ID, parseDuration, parseIndex, parseIntList, publicClient, readClient, signerClient, timeOpt, walletClient } from './shared';

/** Public key of the key at `index` on the configured account (local when it is the configured key). */
async function currentPublicKey(c: ReturnType<typeof walletClient>, index: number): Promise<string | undefined> {
  const s = resolveCredentials(ID, LIGHTER_CREDENTIALS);
  if (s.apiPrivateKey && s.apiKeyIndex && Number(s.apiKeyIndex) === index) return lighterPublicKeyFromPrivateKey(s.apiPrivateKey);
  const keys = (await c.getApiKeys({ apiKeyIndex: index, auth: false })).api_keys ?? [];
  const listed = keys.find((k) => k.api_key_index === index)?.public_key;
  return listed && !lighterApiKeySlotEmpty(listed) ? listed : undefined;
}

/** Lighter on Robinhood Chain (`rh`, `rh-testnet`) supports Schnorr keys only (docs: ecdsa-api-keys, "Lighter Core only"). */
const ecdsaRefused = (env: string): boolean => env === 'rh' || env === 'rh-testnet';

/**
 * The environment of the account in use, for a default that depends on it. `generate` reads no other setting, so an
 * account that does not exist yet is not an error here: it is a new key for Lighter Core (mainnet).
 */
function configuredEnv(): string {
  try {
    return String(resolveCredentials(ID, LIGHTER_CREDENTIALS).env ?? 'mainnet');
  } catch {
    return 'mainnet';
  }
}

export function registerApiKey(cmd: Command): void {
  const apikey = cmd.command('apikey').description('API keys: list, generate, register (L1 signature), restrictions, maker-only, auth and read-only tokens');

  readCommand(apikey, 'list', 'API keys of an account (restrictions included when authenticated)')
    .option('--index <n>', 'one API key index (default: all = 255)', (v) => parseInteger(v, 'index'))
    .option('--account <index>', 'account index (default: configured)', (v) => parseIndex(v, 'account'))
    .action(action(async (opts) => (await publicClient().getApiKeys({ accountIndex: opts.account, apiKeyIndex: opts.index })).api_keys));

  readCommand(apikey, 'next-nonce', 'Next nonce of an API key')
    .option('--index <n>', 'API key index (default: configured)', (v) => parseInteger(v, 'index'))
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(action(async (opts) => ({ nonce: await publicClient().getNextNonce({ accountIndex: opts.account, apiKeyIndex: opts.index }) })));

  readCommand(apikey, 'generate', 'Generate a new API key pair locally (nothing is sent; store the private key safely)')
    .option(
      '--type <type>',
      'ecdsa (secp256k1, what the Lighter apps make; default) | schnorr (40-byte key, to be retired on Lighter Core; the only type on Robinhood Chain, default there)',
      oneOf(['schnorr', 'ecdsa'] as const, 'type'),
    )
    .action(action(async (opts) => generateLighterApiKey(opts.type ?? (ecdsaRefused(configuredEnv()) ? 'schnorr' : 'ecdsa'))));

  readCommand(apikey, 'verify', 'Check that the configured private key matches the key registered at the configured index').action(
    action(async () => {
      const c = signerClient();
      const key = await c.verifyApiKey();
      return { ok: true, account_index: key.account_index, api_key_index: key.api_key_index, key_type: key.key_type, public_key: key.public_key, nonce: key.nonce };
    }),
  );

  writeCommand(apikey, 'register', 'Register (replace) an API key: ChangePubKey (Schnorr) / ChangeECDSAPubKey (ECDSA), signed by the new key and the L1 wallet')
    .requiredOption('--index <n>', 'API key index 4-254 (replaces the key there)', (v) => parseInteger(v, 'index'))
    .option('--private-key <hex>', 'API private key to register (default: the configured apiPrivateKey); pass - to read it from standard input instead of the command line')
    .option('--account <index>', 'account (master or sub-account) index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) => {
        if (opts.index < 4 || opts.index > 254) throw new ActionableError('--index must be 4-254 (0-3 belong to the Lighter apps)');
        const c = walletClient();
        const s = resolveCredentials(ID, LIGHTER_CREDENTIALS);
        const privateKey: string | undefined = secretOption(opts.privateKey, '--private-key') ?? s.apiPrivateKey;
        if (!privateKey) throw new ActionableError('pass --private-key (generate one with `lighter apikey generate`)');
        const publicKey = lighterPublicKeyFromPrivateKey(privateKey);
        const keyType = lighterKeyTypeOf(privateKey);
        if (keyType === 'ecdsa' && ecdsaRefused(c.env)) {
          throw new ActionableError(
            'Lighter on Robinhood Chain takes Schnorr API keys only (it rejects ChangeECDSAPubKey)',
            'make one with `2oolkit lighter apikey generate --type schnorr` and register that',
          );
        }
        const req = {
          account_index: opts.account ?? String(c.requireAccountIndex()),
          api_key_index: opts.index,
          key_type: keyType,
          tx: keyType === 'ecdsa' ? 'ChangeECDSAPubKey (54)' : 'ChangePubKey (8)',
          public_key: publicKey,
          l1_address: c.l1Address,
        };
        const note = 'replaces any key at this index; the L1 wallet signs "Register Lighter Account"';
        if (!confirm(opts, 'apikey.register', req, note)) return;
        return c.registerApiKey({ privateKey, apiKeyIndex: opts.index, accountIndex: opts.account });
      }),
    );

  writeCommand(apikey, 'restrict', 'Set (replace) API key restrictions: market whitelist, IP whitelist, expiry — signed by the L1 wallet')
    .requiredOption('--index <n>', 'API key index', (v) => parseInteger(v, 'index'))
    .option('--markets <symbols>', 'market symbols or ids, comma separated (≤ 16)')
    .option('--series <json>', 'JSON array of {creator_account_index, tag} (≤ 16)', (v) => parseJson(v, 'series'))
    .option('--ips <ips>', 'IPv4/IPv6 addresses, comma separated (≤ 16)', parseList)
    .option('--valid-until <time>', 'expiry (≤ 180 days ahead)', timeOpt)
    .option('--valid-for <dur>', 'expiry relative to now, e.g. 30d', (v) => parseDuration(v, 'valid-for'))
    .option('--public-key <hex>', 'the key\'s current public key (default: read from apikeys)')
    .option('--clear', 'remove every restriction')
    .action(
      action(async (opts) => {
        const c = walletClient();
        const marketIds = opts.clear || !opts.markets ? [] : await Promise.all(parseList(opts.markets).map(async (s) => (await c.resolveMarket(s)).marketId));
        if (opts.series !== undefined && !Array.isArray(opts.series)) throw new ActionableError('--series must be a JSON array');
        // The key's current public key: --public-key, else derived from the configured API key when it is the
        // same index (no network), else the PUBLIC apikeys read (no auth token needed for public_key).
        const publicKey: string | undefined = opts.publicKey ?? (await currentPublicKey(c, opts.index));
        if (!publicKey) throw new ActionableError(`no key registered at index ${opts.index}`, 'pass --public-key <hex>');
        const validUntilMs: number | undefined = opts.validUntil ?? (opts.validFor !== undefined ? Date.now() + opts.validFor : undefined);
        const built = c.buildApiKeyRestrictions({
          apiKeyIndex: opts.index,
          publicKey,
          marketIds,
          series: opts.clear ? [] : opts.series,
          allowedIps: opts.clear ? [] : opts.ips,
          validUntil: opts.clear || validUntilMs === undefined ? 0 : Math.floor(validUntilMs / 1000),
        });
        if (!confirm(opts, 'apikey.restrict', { ...built.form, signs: built.message })) return;
        return c.setApiKeyRestrictions({
          apiKeyIndex: opts.index,
          publicKey,
          marketIds,
          series: opts.clear ? [] : opts.series,
          allowedIps: opts.clear ? [] : opts.ips,
          validUntil: Number(built.form.valid_until),
          timestamp: Number(built.form.timestamp),
        });
      }),
    );

  readCommand(apikey, 'maker-only', 'Maker-only API key indexes (auth)').action(action(async () => readClient().getMakerOnlyApiKeys()));

  writeCommand(apikey, 'set-maker-only <indexes>', 'Replace the maker-only key list (comma separated; "none" clears; Premium/Advanced)').action(
    action(async (indexes: string, opts) => {
      const list = indexes === 'none' ? [] : parseIntList(indexes, 'indexes');
      if (list.some((i) => i < 4 || i > 254)) throw new ActionableError('maker-only keys must be 4-254');
      if (!confirm(opts, 'apikey.set-maker-only', { api_key_indexes: JSON.stringify(list) }, 'one-hour cooldown between changes')) return;
      return signerClient().setMakerOnlyApiKeys(list);
    }),
  );

  readCommand(apikey, 'auth-token', 'Create an auth token signed by the API key (REST Authorization / WS auth; ≤ 8 h)')
    .option('--ttl <dur>', 'lifetime, e.g. 1h (max 8h)', (v) => parseDuration(v, 'ttl'), 3_600_000)
    .action(
      action(async (opts) => {
        const c = signerClient();
        const ttlSec = Math.floor(opts.ttl / 1000);
        return { auth_token: c.createAuthToken(ttlSec), expires_at: new Date(Date.now() + ttlSec * 1000).toISOString() };
      }),
    );

  readCommand(apikey, 'tokens', 'Read-only tokens of the account (auth)').action(action(async () => readClient().getTokens()));

  writeCommand(apikey, 'token-create', 'Create a read-only token (ro:…) for dashboards / agents (weight 10,000 — create once)')
    .requiredOption('--name <name>', 'label')
    .option('--expiry <time>', 'expiry (5 min … 10 years)', timeOpt)
    .option('--expire-in <dur>', 'expiry relative to now (default 365d)', (v) => parseDuration(v, 'expire-in'))
    .option('--sub-accounts', 'cover the master account and its sub-accounts (all) instead of one (single)')
    .action(
      action(async (opts) => {
        const expiryMs = opts.expiry ?? Date.now() + (opts.expireIn ?? 365 * 86_400_000);
        const req = { name: opts.name, expiry: Math.floor(expiryMs / 1000), sub_account_access: !!opts.subAccounts, scopes: 'read.*' };
        if (!confirm(opts, 'apikey.token-create', req)) return;
        return signerClient().createToken({ name: req.name, expiry: req.expiry, subAccountAccess: req.sub_account_access, scopes: req.scopes });
      }),
    );

  writeCommand(apikey, 'token-revoke <tokenId>', 'Revoke a read-only token').action(
    action(async (tokenId: string, opts) => {
      if (!confirm(opts, 'apikey.token-revoke', { token_id: parseIndex(tokenId, 'tokenId') })) return;
      return signerClient().revokeToken(tokenId);
    }),
  );
}
