/**
 * Trading-key resolution for library users (no env/console access).
 *
 * The usual setup keeps one secret — the wallet key — and derives the Ed25519 trading key from it
 * (deriveApiKeyPair). On boot, check that the key is registered, ACTIVE, covers every subaccount the program
 * trades and is not about to expire; if it is a derived key and not registered yet, optionally provision it
 * for all subaccounts (255) with validUntil computed from the *server* clock.
 *
 * Notes (production observation and design choices):
 *  - A key that does not cover the traded index passes every read and fails only on order writes (HTTP 403),
 *    so it is treated as a boot failure, not a warning.
 *  - validUntil uses server time minus one day of headroom (179 days): a local clock that runs ahead would
 *    otherwise be rejected with "must be at most 180 days from now".
 *  - createApiKey is asynchronous (202): poll until ACTIVE before trading.
 */
import { ALL_SUBACCOUNTS, DEFAULT_API_WALLET_NAME, DEFAULT_KEY_VALID_DAYS } from './constants';
import type { ArcusClient } from './client';
import type { ApiKeyEntry } from './types';

export interface TradingKeyResolution {
  ok: boolean;
  apiKey?: string;
  derived?: boolean;
  /** The registry entry when found. */
  entry?: ApiKeyEntry | null;
  /** True when this call registered the key. */
  provisioned?: boolean;
  /** Non-fatal notice (e.g. expiring soon). */
  warning?: string;
  /** Why the key cannot be used for trading. */
  error?: string;
}

function covers(entry: ApiKeyEntry, index: number): boolean {
  return entry.allSubaccounts === true || entry.accountIndex === index;
}

export async function resolveTradingKey(
  client: ArcusClient,
  opts: { indexes?: number[]; provision?: boolean; apiWalletName?: string; validDays?: number; expiryWarnDays?: number; timeoutMs?: number } = {},
): Promise<TradingKeyResolution> {
  const indexes = opts.indexes ?? [client.getAccountIndex()];
  let apiKey: string;
  try {
    apiKey = client.getApiKey();
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const derived = client.isDerivedKey();
  let entry: ApiKeyEntry | undefined;
  try {
    entry = (await client.getApiKeys()).apiKeys?.find((k) => k.apiKey?.toLowerCase() === apiKey);
  } catch (e) {
    return { ok: false, apiKey, derived, error: `could not list API keys: ${(e as Error).message}` };
  }

  if (entry && entry.status === 'ACTIVE') {
    const missing = indexes.filter((i) => !covers(entry!, i));
    if (missing.length) {
      return { ok: false, apiKey, derived, entry, error: `key cannot place orders on index ${missing.join(', ')} (orders would get HTTP 403 while reads work)` };
    }
    const daysLeft = entry.validUntil ? (Number(entry.validUntil) - Date.now()) / 86_400_000 : Infinity;
    const warnDays = opts.expiryWarnDays ?? 7;
    return { ok: true, apiKey, derived, entry, warning: daysLeft <= warnDays ? `API key expires in ${Math.max(0, Math.floor(daysLeft))} day(s)` : undefined };
  }

  if (!derived || !opts.provision) {
    return { ok: false, apiKey, derived, entry: entry ?? null, error: `key is not registered${entry ? ` (status ${entry.status})` : ''}` };
  }

  const validUntilMs = (await client.serverNowMs()) + (opts.validDays ?? DEFAULT_KEY_VALID_DAYS) * 86_400_000;
  try {
    await client.createApiKey({ publicKey: apiKey, apiWalletName: opts.apiWalletName ?? DEFAULT_API_WALLET_NAME, accountIndex: ALL_SUBACCOUNTS, validUntilMs });
  } catch (e) {
    return { ok: false, apiKey, derived, error: `createApiKey failed: ${(e as Error).message}` };
  }
  const active = await client.waitForApiKeyActive(apiKey, { timeoutMs: opts.timeoutMs });
  if (!active) return { ok: false, apiKey, derived, provisioned: true, error: 'key did not become ACTIVE in time (it may still be ingesting)' };
  return { ok: true, apiKey, derived, entry: active, provisioned: true };
}
