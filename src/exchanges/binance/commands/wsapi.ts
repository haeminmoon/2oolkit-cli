import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseJson, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { BinanceCoinmClient } from '../coinm';
import { BinanceFuturesClient } from '../futures';
import { BinanceSpotClient } from '../spot';
import { createWsApi, WS_API_METHODS, wsApiUrl, type WsApiProduct } from '../wsapi';
import { clientOptions, ID, loadCredentials, loadSettings } from './shared';

const PRODUCTS = ['spot', 'futures', 'coinm'] as const;
const product = oneOf(PRODUCTS, 'product');

/** Rows for `wsapi methods` (pure; exported for tests). */
export function wsApiMethodRows(only?: WsApiProduct): Array<{ product: WsApiProduct; method: string; security: string; write: boolean }> {
  return (only ? [only] : PRODUCTS).flatMap((p) => Object.entries(WS_API_METHODS[p]).map(([method, m]) => ({ product: p, method, security: m.security, write: !!m.write })));
}

/**
 * `2oolkit binance wsapi …` — the WebSocket APIs (spot ws-api/v3, USDⓈ-M ws-fapi/v1, COIN-M ws-dapi/v1).
 * One request per invocation (connect → request → close). State-changing methods are dry runs unless --yes.
 */
export function registerWsApiCommands(root: Command): void {
  const g = root.command('wsapi').description('WebSocket API: call any spot / USDⓈ-M / COIN-M method (one request per call)');

  readCommand(g, 'methods [product]', 'List WebSocket API methods with their security type (offline)').action(
    action(async (p: string | undefined) => wsApiMethodRows(p === undefined ? undefined : product(p))),
  );

  writeCommand(g, 'call <product> <method>', 'Call a WebSocket API method, e.g. `call spot depth --params {"symbol":"BTCUSDT","limit":5}`; read methods run without --yes')
    .option('--params <json>', 'method params as a JSON object (apiKey/timestamp/signature are added for signed methods)')
    .action(
      action(async (prod: string, method: string, opts: Record<string, unknown>) => {
        const p = product(prod);
        const spec = WS_API_METHODS[p][method];
        if (!spec) throw new ActionableError(`unknown ${p} WebSocket API method "${method}"`, `2oolkit binance wsapi methods ${p}`);
        const params = opts.params === undefined ? {} : parseJson(String(opts.params), '--params');
        if (!params || typeof params !== 'object' || Array.isArray(params)) throw new ActionableError('--params must be a JSON object');
        const settings = loadSettings();
        if (spec.write && !confirmWrite(opts, { exchange: ID, action: `wsapi.${p}.${method}`, request: { url: wsApiUrl(p, settings.env), method, security: spec.security, params } })) return;
        const level = spec.security === 'SIGNED' ? 'signed' : spec.security === 'KEY' ? 'key' : 'none';
        const creds = loadCredentials(level, p === 'spot' ? 'spot' : 'futures');
        let timeOffsetMs = 0;
        if (settings.autoSyncTime && spec.security === 'SIGNED') {
          const o = clientOptions(settings);
          const rest = p === 'spot' ? new BinanceSpotClient({}, o) : p === 'futures' ? new BinanceFuturesClient({}, o) : new BinanceCoinmClient({}, o);
          timeOffsetMs = await rest.syncTime();
        }
        const api = createWsApi(p, creds, { env: settings.env, recvWindow: settings.recvWindow, timeOffsetMs });
        try {
          return await api.call(method, params as Record<string, unknown>);
        } finally {
          api.close();
        }
      }),
    );
}
