import { describe, expect, it } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { VariationalClient } from '../client';
import { findListing, fundingRow } from '../stats';

/**
 * Live checks against public endpoints only (LIVE=1). No credentials are loaded and nothing is signed:
 * the Omni API probe is deliberately unauthenticated and must be refused with `missing_credentials`.
 */
describe.skipIf(!process.env.LIVE)('variational live (public)', () => {
  const client = new VariationalClient();

  it('GET /metadata/v2/stats returns platform metrics and suffixed listings', async () => {
    const stats = await client.getStats();
    expect(Number(stats.total_volume_24h)).toBeGreaterThan(0);
    expect(stats.num_markets).toBeGreaterThan(0);
    expect(stats.listings.length).toBeGreaterThan(0);
    const btc = findListing(stats, 'BTC-PERP');
    expect(btc?.contract_type).toBe('perpetual');
    expect(Number(btc?.mark_price)).toBeGreaterThan(0);
    expect(fundingRow(btc!).interval_rate).toMatch(/^-?\d+(\.\d+)?$/);
    expect(stats.listings.some((l) => l.contract_type === 'swap')).toBe(true);
  });

  it('GET /metadata/stats (legacy v1) keeps unsuffixed tickers', async () => {
    const stats = await client.getStatsV1();
    expect(stats.listings.some((l) => l.ticker === 'BTC')).toBe(true);
    expect(stats.listings[0]).toHaveProperty('funding_interval_s');
  });

  it('testnet Omni API answers an unsigned request with the documented error envelope', async () => {
    const testnet = new VariationalClient({}, { env: 'testnet' });
    const err = await testnet.request('GET', '/v1/status', { signed: false }).catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect((err as ExchangeError).code).toBe('missing_credentials');
    expect((err as ExchangeError).status).toBe(401);
    expect((err as ExchangeError).data).toMatchObject({ error_code: 'missing_credentials', error_message: expect.any(String) });
    // On 2026-12-05 this refusal also carried a request_id and X-RateLimit-* headers; on 2026-12-12 it carried neither
    // (the spec makes both optional). A refusal without them leaves `rateLimit` as it was.
    expect(testnet.rateLimit.limit === undefined || testnet.rateLimit.limit > 0).toBe(true);
  });

  // Routing happens before authentication: an unknown route is `404 not_found`, a deployed one `401 missing_credentials`.
  // Unsigned GETs only (no key, nothing signed); POST/DELETE /v1/orders and DELETE /v1/orders/batch were probed by hand.
  it('every documented GET route is deployed on testnet (and an unknown route is not)', { timeout: 60_000 }, async () => {
    const testnet = new VariationalClient({}, { env: 'testnet' });
    const code = async (path: string) => {
      await new Promise((r) => setTimeout(r, 400));
      return ((await testnet.request('GET', path, { signed: false }).catch((e) => e)) as ExchangeError).code;
    };
    const routes = [
      '/v1/openapi.json',
      '/v1/status',
      '/v1/instruments',
      '/v1/instruments/BTC-PERP',
      '/v1/tickers',
      '/v1/tickers/BTC-PERP',
      '/v1/account',
      '/v1/positions',
      '/v1/positions/BTC-PERP',
      '/v1/orders',
      '/v1/orders/history',
      '/v1/orders/0b5c6a7e-1111-4222-8333-944445555666',
      '/v1/fills',
    ];
    const got: Record<string, unknown> = {};
    for (const r of routes) got[r] = await code(r);
    expect(got).toEqual(Object.fromEntries(routes.map((r) => [r, 'missing_credentials'])));
    expect(await code('/v1/doesnotexist')).toBe('not_found');
  });
});
