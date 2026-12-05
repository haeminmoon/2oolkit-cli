import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BinanceApiError } from '../base';
import { BinanceClient } from '../client';
import { BinanceCoinmClient } from '../coinm';
import { BinanceFuturesClient } from '../futures';
import { BinanceSigner, encodeParams } from '../signing';
import { BinanceSpotClient } from '../spot';
import { BinanceSubAccountClient, movePositionParams } from '../subaccount';
import { marketStreamTargets } from '../stream';
import { BinanceWalletClient } from '../wallet';

const SECRET = 'NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j';
const API_KEY = 'test-api-key';
const NOW = 1700000000000;

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

let calls: Call[] = [];
let next: { status?: number; body?: unknown; headers?: Record<string, string> } = {};

beforeEach(() => {
  calls = [];
  next = {};
  vi.stubGlobal('fetch', async (url: string, init: { method: string; headers: Record<string, string>; body?: unknown }) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    const status = next.status ?? 200;
    return new Response(JSON.stringify(next.body ?? {}), { status, headers: { 'content-type': 'application/json', ...(next.headers ?? {}) } });
  });
});

afterEach(() => vi.unstubAllGlobals());

const creds = { apiKey: API_KEY, secretKey: SECRET };
const opts = { now: () => NOW };
const last = () => calls[calls.length - 1];
const query = (c: Call) => c.url.slice(c.url.indexOf('?') + 1);
const sig = (payload: string) => new BinanceSigner({ secretKey: SECRET }).sign(payload);

describe('binance transport', () => {
  it('public GET has no auth headers and encodes params in order', async () => {
    await new BinanceSpotClient().depth({ symbol: 'BTCUSDT', limit: 5 });
    expect(last().url).toBe('https://api.binance.com/api/v3/depth?symbol=BTCUSDT&limit=5');
    expect(last().method).toBe('GET');
    expect(last().headers['X-MBX-APIKEY']).toBeUndefined();
  });

  it('signed request: params + timestamp in the query, signature last, API key header, no body', async () => {
    const c = new BinanceSpotClient(creds, opts);
    await c.newOrder({ symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', timeInForce: 'GTC', quantity: '0.01', price: '50000' });
    const call = last();
    expect(call.method).toBe('POST');
    expect(call.url.startsWith('https://api.binance.com/api/v3/order?')).toBe(true);
    const payload = `symbol=BTCUSDT&side=BUY&type=LIMIT&timeInForce=GTC&quantity=0.01&price=50000&timestamp=${NOW}`;
    expect(query(call)).toBe(`${payload}&signature=${sig(payload)}`);
    expect(call.headers['X-MBX-APIKEY']).toBe(API_KEY);
    expect(call.body).toBeUndefined();
  });

  it('adds the configured recvWindow unless the call passes one', async () => {
    const c = new BinanceFuturesClient(creds, { ...opts, recvWindow: 3000 });
    await c.balance();
    expect(query(last())).toMatch(new RegExp(`^recvWindow=3000&timestamp=${NOW}&signature=`));
    await c.balance({ recvWindow: 7000 });
    expect(query(last())).toMatch(new RegExp(`^recvWindow=7000&timestamp=${NOW}&signature=`));
  });

  it('USER_STREAM endpoints send only the API key header', async () => {
    await new BinanceFuturesClient(creds, opts).createListenKey();
    expect(last().url).toBe('https://fapi.binance.com/fapi/v1/listenKey');
    expect(last().method).toBe('POST');
    expect(last().headers['X-MBX-APIKEY']).toBe(API_KEY);
    await new BinanceCoinmClient(creds, opts).keepaliveListenKey();
    expect(last().url).toBe('https://dapi.binance.com/dapi/v1/listenKey');
    expect(last().method).toBe('PUT');
  });

  it('MARKET_DATA endpoints require the API key header (no signature)', async () => {
    await expect(new BinanceFuturesClient({}, opts).historicalTrades({ symbol: 'BTCUSDT' })).rejects.toThrow(/apiKey/);
    await new BinanceFuturesClient({ apiKey: API_KEY }, opts).historicalTrades({ symbol: 'BTCUSDT' });
    expect(last().headers['X-MBX-APIKEY']).toBe(API_KEY);
    expect(last().url).toBe('https://fapi.binance.com/fapi/v1/historicalTrades?symbol=BTCUSDT');
  });

  it('maps {code,msg} error bodies to BinanceApiError with HTTP status', async () => {
    next = { status: 400, body: { code: -1121, msg: 'Invalid symbol.' } };
    const err = (await new BinanceSpotClient().depth({ symbol: 'NOPE' }).catch((e: unknown) => e)) as BinanceApiError;
    expect(err).toBeInstanceOf(BinanceApiError);
    expect(err.code).toBe(-1121);
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/Invalid symbol/);
  });

  it('treats a 2xx {code<0,msg} as an error but {code:200,msg:"success"} as success', async () => {
    next = { body: { code: -2015, msg: 'Invalid API-key' } };
    await expect(new BinanceFuturesClient(creds, opts).setMarginType({ symbol: 'BTCUSDT', marginType: 'ISOLATED' })).rejects.toThrow(/Invalid API-key/);
    next = { body: { code: 200, msg: 'success' } };
    await expect(new BinanceFuturesClient(creds, opts).setMarginType({ symbol: 'BTCUSDT', marginType: 'ISOLATED' })).resolves.toEqual({ code: 200, msg: 'success' });
  });

  it('captures rate-limit headers', async () => {
    next = { headers: { 'x-mbx-used-weight-1m': '12', 'x-mbx-order-count-10s': '1', 'x-other': 'no' } };
    const c = new BinanceFuturesClient(creds, opts);
    await c.newOrder({ symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '0.01' });
    expect(c.lastRateLimit).toEqual({ 'x-mbx-used-weight-1m': '12', 'x-mbx-order-count-10s': '1' });
  });

  it('syncTime offsets timestamps by server time', async () => {
    next = { body: { serverTime: NOW + 1500 } };
    const c = new BinanceCoinmClient(creds, { now: () => NOW, autoSyncTime: true });
    next = { body: { serverTime: NOW + 1500 } };
    await c.account();
    expect(calls[0].url).toBe('https://dapi.binance.com/dapi/v1/time');
    expect(query(last())).toMatch(new RegExp(`timestamp=${NOW + 1500}&signature=`));
  });

  it('refuses signed calls without keys', async () => {
    await expect(new BinanceSpotClient().account()).rejects.toThrow(/apiKey/);
    await expect(new BinanceSpotClient({ apiKey: API_KEY }).account()).rejects.toThrow(/secretKey/);
  });

  it('env selects hosts; /sapi is refused outside prod', async () => {
    await new BinanceSpotClient({}, { env: 'testnet' }).ping();
    expect(last().url).toBe('https://testnet.binance.vision/api/v3/ping');
    await new BinanceSpotClient({}, { env: 'demo' }).ping();
    expect(last().url).toBe('https://demo-api.binance.com/api/v3/ping');
    await new BinanceFuturesClient({}, { env: 'testnet' }).ping();
    expect(last().url).toBe('https://demo-fapi.binance.com/fapi/v1/ping');
    await new BinanceCoinmClient({}, { env: 'testnet' }).ping();
    expect(last().url).toBe('https://demo-dapi.binance.com/dapi/v1/ping');
    const n = calls.length;
    await expect(new BinanceWalletClient(creds, { env: 'testnet' }).withdrawQuota()).rejects.toThrow(/not available on env "testnet"/);
    expect(calls.length).toBe(n);
  });
});

describe('binance endpoint mapping', () => {
  it('spot: order lists, SOR, cancel-replace, amend, my trades, prevented matches', async () => {
    const c = new BinanceSpotClient(creds, opts);
    const working = { workingType: 'LIMIT' as const, workingSide: 'BUY' as const, workingPrice: '50000', workingQuantity: '1', workingTimeInForce: 'GTC' as const };
    const cases: Array<[() => Promise<unknown>, string, string]> = [
      [() => c.orderListOco({ symbol: 'BTCUSDT', side: 'SELL', quantity: '1', aboveType: 'LIMIT_MAKER', abovePrice: '70000', belowType: 'STOP_LOSS', belowStopPrice: '60000' }), 'POST', '/api/v3/orderList/oco'],
      [() => c.orderListOto({ symbol: 'BTCUSDT', ...working, pendingType: 'STOP_LOSS', pendingSide: 'SELL', pendingQuantity: '1', pendingStopPrice: '45000' }), 'POST', '/api/v3/orderList/oto'],
      [() => c.orderListOtoco({ symbol: 'BTCUSDT', ...working, pendingSide: 'SELL', pendingQuantity: '1', pendingAboveType: 'LIMIT_MAKER', pendingAbovePrice: '55000' }), 'POST', '/api/v3/orderList/otoco'],
      [() => c.orderListOpo({ symbol: 'BTCUSDT', ...working, pendingType: 'LIMIT_MAKER', pendingSide: 'SELL', pendingPrice: '55000' }), 'POST', '/api/v3/orderList/opo'],
      [() => c.orderListOpoco({ symbol: 'BTCUSDT', ...working, pendingSide: 'SELL', pendingAboveType: 'LIMIT_MAKER', pendingAbovePrice: '55000' }), 'POST', '/api/v3/orderList/opoco'],
      [() => c.cancelOrderList({ symbol: 'BTCUSDT', orderListId: 1 }), 'DELETE', '/api/v3/orderList'],
      [() => c.newSorOrder({ symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '1' }), 'POST', '/api/v3/sor/order'],
      [() => c.testNewSorOrder({ symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '1', computeCommissionRates: true }), 'POST', '/api/v3/sor/order/test'],
      [() => c.cancelReplace({ symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', cancelReplaceMode: 'STOP_ON_FAILURE', cancelOrderId: 1, timeInForce: 'GTC', quantity: '1', price: '1' }), 'POST', '/api/v3/order/cancelReplace'],
      [() => c.amendKeepPriority({ symbol: 'BTCUSDT', orderId: 1, newQty: '0.5' }), 'PUT', '/api/v3/order/amend/keepPriority'],
      [() => c.myTrades({ symbol: 'BTCUSDT' }), 'GET', '/api/v3/myTrades'],
      [() => c.myPreventedMatches({ symbol: 'BTCUSDT', orderId: 1 }), 'GET', '/api/v3/myPreventedMatches'],
      [() => c.rateLimitOrder(), 'GET', '/api/v3/rateLimit/order'],
      [() => c.commission({ symbol: 'BTCUSDT' }), 'GET', '/api/v3/account/commission'],
      [() => c.cancelAllOpenOrders({ symbol: 'BTCUSDT' }), 'DELETE', '/api/v3/openOrders'],
    ];
    for (const [fn, method, path] of cases) {
      await fn();
      expect([last().method, new URL(last().url).pathname]).toEqual([method, path]);
      expect(last().headers['X-MBX-APIKEY']).toBe(API_KEY);
    }
  });

  it('spot: symbols array is sent as JSON', async () => {
    await new BinanceSpotClient().tickerPrice({ symbols: ['BTCUSDT', 'ETHUSDT'] });
    expect(last().url).toBe('https://api.binance.com/api/v3/ticker/price?symbols=%5B%22BTCUSDT%22%2C%22ETHUSDT%22%5D');
  });

  it('futures: algo orders, batch, countdown, positions, income, multi-assets', async () => {
    const c = new BinanceFuturesClient(creds, opts);
    await c.newAlgoOrder({ algoType: 'CONDITIONAL', symbol: 'BTCUSDT', side: 'SELL', type: 'STOP_MARKET', triggerPrice: '60000', closePosition: 'true' });
    expect([last().method, new URL(last().url).pathname]).toEqual(['POST', '/fapi/v1/algoOrder']);
    expect(query(last())).toMatch(/^algoType=CONDITIONAL&symbol=BTCUSDT&side=SELL&type=STOP_MARKET&triggerPrice=60000&closePosition=true&timestamp=/);

    const orders = [{ symbol: 'BTCUSDT', side: 'BUY' as const, type: 'LIMIT' as const, quantity: '0.01', price: '50000', timeInForce: 'GTC' as const }];
    await c.batchOrders({ batchOrders: orders });
    expect(query(last()).startsWith(`batchOrders=${encodeURIComponent(JSON.stringify(orders))}&timestamp=`)).toBe(true);

    await c.cancelBatchOrders({ symbol: 'BTCUSDT', orderIdList: [1, 2] });
    expect(query(last())).toMatch(/^symbol=BTCUSDT&orderIdList=%5B1%2C2%5D&timestamp=/);

    const cases: Array<[() => Promise<unknown>, string, string]> = [
      [() => c.countdownCancelAll({ symbol: 'BTCUSDT', countdownTime: 120000 }), 'POST', '/fapi/v1/countdownCancelAll'],
      [() => c.modifyOrder({ symbol: 'BTCUSDT', side: 'BUY', orderId: 1, quantity: '1', price: '2' }), 'PUT', '/fapi/v1/order'],
      [() => c.positionRisk(), 'GET', '/fapi/v3/positionRisk'],
      [() => c.account(), 'GET', '/fapi/v3/account'],
      [() => c.income({ incomeType: 'FUNDING_FEE' }), 'GET', '/fapi/v1/income'],
      [() => c.setMultiAssetsMode({ multiAssetsMargin: 'true' }), 'POST', '/fapi/v1/multiAssetsMargin'],
      [() => c.setPositionMode({ dualSidePosition: 'false' }), 'POST', '/fapi/v1/positionSide/dual'],
      [() => c.modifyPositionMargin({ symbol: 'BTCUSDT', amount: '10', type: 1 }), 'POST', '/fapi/v1/positionMargin'],
      [() => c.adlQuantile(), 'GET', '/fapi/v1/adlQuantile'],
      [() => c.forceOrders(), 'GET', '/fapi/v1/forceOrders'],
      [() => c.commissionRate({ symbol: 'BTCUSDT' }), 'GET', '/fapi/v1/commissionRate'],
      [() => c.incomeDownloadLink({ downloadId: 'abc' }), 'GET', '/fapi/v1/income/asyn/id'],
      [() => c.cancelAllAlgoOpenOrders({ symbol: 'BTCUSDT' }), 'DELETE', '/fapi/v1/algoOpenOrders'],
    ];
    for (const [fn, method, path] of cases) {
      await fn();
      expect([last().method, new URL(last().url).pathname]).toEqual([method, path]);
    }
  });

  it('coinm: pair-based stats, algo orders, positionRisk', async () => {
    const pub = new BinanceCoinmClient();
    await pub.topLongShortAccountRatio({ pair: 'BTCUSD', period: '1h', contractType: 'PERPETUAL' });
    expect(last().url).toBe('https://dapi.binance.com/futures/data/topLongShortAccountRatio?pair=BTCUSD&period=1h&contractType=PERPETUAL');
    await pub.takerBuySellVolume({ pair: 'BTCUSD', contractType: 'ALL', period: '5m' });
    expect(new URL(last().url).pathname).toBe('/futures/data/takerBuySellVol');
    const c = new BinanceCoinmClient(creds, opts);
    await c.newAlgoOrder({ algoType: 'CONDITIONAL', symbol: 'BTCUSD_PERP', side: 'BUY', type: 'TAKE_PROFIT_MARKET', triggerPrice: '40000', quantity: '1' });
    expect([last().method, new URL(last().url).pathname]).toEqual(['POST', '/dapi/v1/algoOrder']);
    await c.positionRisk({ pair: 'BTCUSD' });
    expect(new URL(last().url).pathname).toBe('/dapi/v1/positionRisk');
    await c.leverageBracket();
    expect(new URL(last().url).pathname).toBe('/dapi/v2/leverageBracket');
  });

  it('wallet and sub-account paths', async () => {
    const w = new BinanceWalletClient(creds, opts);
    await w.withdraw({ coin: 'USDT', address: 'Txyz', amount: '10', network: 'TRX' });
    expect([last().method, new URL(last().url).pathname]).toEqual(['POST', '/sapi/v1/capital/withdraw/apply']);
    expect(query(last())).toMatch(/^coin=USDT&address=Txyz&amount=10&network=TRX&timestamp=/);
    await w.universalTransfer({ type: 'MAIN_UMFUTURE', asset: 'USDT', amount: '5' });
    expect(new URL(last().url).pathname).toBe('/sapi/v1/asset/transfer');
    await w.fundingWallet();
    expect([last().method, new URL(last().url).pathname]).toEqual(['POST', '/sapi/v1/asset/get-funding-asset']);
    await w.apiRestrictions();
    expect(new URL(last().url).pathname).toBe('/sapi/v1/account/apiRestrictions');
    await w.delistSchedule();
    expect(last().headers['X-MBX-APIKEY']).toBe(API_KEY);
    expect(query(last())).not.toMatch(/signature=/);

    const s = new BinanceSubAccountClient(creds, opts);
    await s.universalTransfer({ fromAccountType: 'SPOT', toAccountType: 'USDT_FUTURE', toEmail: 'a@b.c', asset: 'USDT', amount: '1' });
    expect([last().method, new URL(last().url).pathname]).toEqual(['POST', '/sapi/v1/sub-account/universalTransfer']);
    await s.enableFutures({ email: 'a@b.c' });
    expect(new URL(last().url).pathname).toBe('/sapi/v1/sub-account/futures/enable');
    await s.futuresAccount({ email: 'a@b.c', futuresType: 2 });
    expect(last().url).toMatch(/\/sapi\/v2\/sub-account\/futures\/account\?email=a%40b.c&futuresType=2&timestamp=/);
  });

  it('BinanceClient shares one signer across products', async () => {
    const bn = new BinanceClient(creds, opts);
    await bn.spot.account();
    const spotQuery = query(last());
    await bn.futures.account();
    const payload = `timestamp=${NOW}`;
    expect(spotQuery).toBe(`${payload}&signature=${sig(payload)}`);
    expect(query(last())).toBe(`${payload}&signature=${sig(payload)}`);
    expect(encodeParams({})).toBe('');
  });
});

describe('binance: endpoints added in the audit', () => {
  it('sub-account API key V2: publicKey in the form body, timestamp in the query, signature over query + body', async () => {
    const s = new BinanceSubAccountClient(creds, opts);
    const pem = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA\n-----END PUBLIC KEY-----';
    await s.createApiKeyV2({ email: 'a@b.c', apiName: 'bot', status: 1, canTrade: true, publicKey: pem });
    const call = last();
    expect([call.method, new URL(call.url).pathname]).toEqual(['POST', '/sapi/v2/sub-account/subAccountApi']);
    const q = query(call);
    expect(q).toBe(`email=a%40b.c&apiName=bot&status=1&canTrade=true&timestamp=${NOW}`);
    expect(call.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    const bodyPart = `publicKey=${encodeURIComponent(pem)}`;
    expect(call.body).toBe(`${bodyPart}&signature=${sig(q + bodyPart)}`);
    expect(q).not.toMatch(/publicKey/);
    // v1 keeps everything in the query
    await s.createApiKey({ email: 'a@b.c', apiName: 'bot', status: 1 });
    expect(query(last())).toMatch(/^email=a%40b.c&apiName=bot&status=1&timestamp=\d+&signature=/);
    expect(last().body).toBeUndefined();
  });

  it('move-position sends orderArgs as indexed fields (docs), not JSON', async () => {
    const args = { fromUserEmail: 'a@x.io', toUserEmail: 'b@x.io', productType: 'UM' as const, orderArgs: [{ symbol: 'BTCUSDT', quantity: '0.001', positionSide: 'BOTH' as const }, { symbol: 'ETHUSDT', quantity: '0.01', positionSide: 'LONG' as const }] };
    expect(movePositionParams(args)).toEqual({
      fromUserEmail: 'a@x.io', toUserEmail: 'b@x.io', productType: 'UM',
      'orderArgs[0].symbol': 'BTCUSDT', 'orderArgs[0].quantity': '0.001', 'orderArgs[0].positionSide': 'BOTH',
      'orderArgs[1].symbol': 'ETHUSDT', 'orderArgs[1].quantity': '0.01', 'orderArgs[1].positionSide': 'LONG',
    });
    await new BinanceSubAccountClient(creds, opts).movePosition(args);
    expect(query(last())).toMatch(/^fromUserEmail=a%40x.io&toUserEmail=b%40x.io&productType=UM&orderArgs%5B0%5D.symbol=BTCUSDT&orderArgs%5B0%5D.quantity=0.001&orderArgs%5B0%5D.positionSide=BOTH&orderArgs%5B1%5D.symbol=ETHUSDT/);
  });

  it('travel rule, managed sub-accounts, sub-account margin, pmAccountInfo', async () => {
    const w = new BinanceWalletClient(creds, opts);
    await w.travelRuleWithdraw({ coin: 'USDT', address: 'T1', amount: '5', network: 'TRX', questionnaire: '{"isAddressOwner":1}' });
    expect([last().method, new URL(last().url).pathname]).toEqual(['POST', '/sapi/v1/localentity/withdraw/apply']);
    expect(query(last())).toMatch(/^coin=USDT&address=T1&amount=5&network=TRX&questionnaire=%7B%22isAddressOwner%22%3A1%7D&timestamp=/);
    await w.travelRuleSubmitDepositQuestionnaireV2({ depositId: 9, questionnaire: '{}' });
    expect([last().method, new URL(last().url).pathname]).toEqual(['PUT', '/sapi/v2/localentity/deposit/provide-info']);
    const s = new BinanceSubAccountClient(creds, opts);
    await s.managedWithdraw({ fromEmail: 'm@x.io', asset: 'BTC', amount: '1', transferDate: 1800000000000 });
    expect(query(last())).toMatch(/^fromEmail=m%40x.io&asset=BTC&amount=1&transferDate=1800000000000&timestamp=/);
    await s.marginTransfer({ email: 's@x.io', asset: 'USDT', amount: '2', type: 1 });
    expect([last().method, new URL(last().url).pathname]).toEqual(['POST', '/sapi/v1/sub-account/margin/transfer']);
    await new BinanceFuturesClient(creds, opts).pmAccountInfo({ asset: 'USDT' });
    expect(last().url).toMatch(/^https:\/\/fapi.binance.com\/fapi\/v1\/pmAccountInfo\?asset=USDT&timestamp=/);
  });

  it('BinanceClient: futures key override applies to futures/coinm only', async () => {
    const bn = new BinanceClient({ ...creds, futures: { apiKey: 'fut', secretKey: 'futsecret' } }, opts);
    await bn.futures.balance();
    expect(last().headers['X-MBX-APIKEY']).toBe('fut');
    expect(query(last())).toBe(`timestamp=${NOW}&signature=${new BinanceSigner({ secretKey: 'futsecret' }).sign(`timestamp=${NOW}`)}`);
    await bn.coinm.balance();
    expect(last().headers['X-MBX-APIKEY']).toBe('fut');
    await bn.spot.account();
    expect(last().headers['X-MBX-APIKEY']).toBe(API_KEY);
    await bn.wallet.withdrawQuota();
    expect(last().headers['X-MBX-APIKEY']).toBe(API_KEY);
  });

  it('streams: spot timeUnit and > 1024 streams split across connections', () => {
    expect(marketStreamTargets('spot', ['btcusdt@trade'], 'prod', { timeUnit: 'MICROSECOND' })[0].url).toBe('wss://stream.binance.com:9443/stream?streams=btcusdt@trade&timeUnit=MICROSECOND');
    expect(marketStreamTargets('futures', ['btcusdt@trade'], 'prod', { timeUnit: 'MICROSECOND' })[0].url).not.toMatch(/timeUnit/);
    const many = Array.from({ length: 1030 }, (_, i) => `s${i}usdt@markPrice`);
    const t = marketStreamTargets('futures', many);
    expect(t.map((x) => x.streams.length)).toEqual([1024, 6]);
    expect(t.every((x) => x.url.startsWith('wss://fstream.binance.com/market/stream?streams='))).toBe(true);
  });
});
