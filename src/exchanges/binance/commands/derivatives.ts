import type { Command } from 'commander';
import { ActionableError } from '../../../core/errors';
import { BinanceCoinmClient } from '../coinm';
import {
  ALGO_ORDER_TYPES, AUTO_CLOSE_TYPES, BASIS_CONTRACT_TYPES, CM_CONTRACT_TYPES, CM_INCOME_TYPES, CM_TAKER_CONTRACT_TYPES, CM_TIF,
  FUTURES_DATA_PERIODS, FUTURES_KLINE_INTERVALS, FUTURES_ORDER_TYPES, FUTURES_RESP_TYPES, FUTURES_STP_MODES, MARGIN_TYPES,
  POSITION_SIDES, PRICE_MATCH, SIDES, UM_CONTINUOUS_KLINE_INTERVALS, UM_CONTRACT_TYPES, UM_INCOME_TYPES, UM_PLAIN_ORDER_TYPES, UM_TIF,
  WORKING_TYPES,
} from '../constants';
import { BinanceFuturesClient } from '../futures';
import { clientOptions, loadCredentials, need, needOne, O, range, read, write, type AuthLevel, type P, type Params } from './shared';

export type DerivKind = 'futures' | 'coinm';

type AnyClient = Record<string, (p?: unknown) => Promise<unknown>>;

const BATCH_MAX = 5;

/** Parses and checks a `--orders` JSON array for batch endpoints (max 5). Exported for tests. */
export function checkBatch(p: Params): void {
  const list = p.batchOrders;
  if (!Array.isArray(list) || list.length === 0) throw new ActionableError('--orders must be a non-empty JSON array of order objects');
  if (list.length > BATCH_MAX) throw new ActionableError(`at most ${BATCH_MAX} orders per batch (got ${list.length})`);
  if (list.some((o) => !o || typeof o !== 'object' || Array.isArray(o))) throw new ActionableError('--orders entries must be objects');
}

/** UM plain orders are LIMIT/MARKET only since the algo migration; tell the user where stop orders go. */
export function checkFuturesOrder(kind: DerivKind, p: Params): void {
  const type = p.type as string;
  if (kind === 'futures' && !(UM_PLAIN_ORDER_TYPES as readonly string[]).includes(type)) {
    throw new ActionableError(`${type} orders go through the algo endpoint on USDⓈ-M`, `2oolkit binance futures order algo-create -t ${type.toLowerCase().replace(/_/g, '-')} …`);
  }
  if (type === 'LIMIT') {
    need(p, 'quantity', 'timeInForce');
    if (p.priceMatch === undefined) need(p, 'price');
  } else if (type === 'MARKET') {
    if (p.closePosition === undefined) need(p, 'quantity');
  } else if (type === 'STOP' || type === 'TAKE_PROFIT') {
    need(p, 'quantity', 'price', 'stopPrice');
  } else if (type === 'STOP_MARKET' || type === 'TAKE_PROFIT_MARKET') {
    need(p, 'stopPrice');
  } else if (type === 'TRAILING_STOP_MARKET') {
    need(p, 'callbackRate');
  }
  if (p.timeInForce === 'GTD') need(p, 'goodTillDate');
}

export function checkAlgoOrder(p: Params): void {
  const type = p.type as string;
  if (type === 'TRAILING_STOP_MARKET') need(p, 'callbackRate');
  else need(p, 'triggerPrice');
  if ((type === 'STOP' || type === 'TAKE_PROFIT') && p.priceMatch === undefined) need(p, 'price');
  if (p.closePosition === 'true' && (p.quantity !== undefined || p.reduceOnly !== undefined)) throw new ActionableError('--close-position cannot be combined with --qty or --reduce-only');
  if (p.closePosition !== 'true') need(p, 'quantity');
}

export function registerDerivativesCommands(root: Command, kind: DerivKind): void {
  const um = kind === 'futures';
  const title = um ? 'USDⓈ-M futures' : 'COIN-M futures';
  const prefix = um ? '/fapi' : '/dapi';
  const client = (level: AuthLevel = 'signed') => {
    const creds = loadCredentials(level, 'futures');
    return (um ? new BinanceFuturesClient(creds, clientOptions()) : new BinanceCoinmClient(creds, clientOptions())) as unknown as AnyClient;
  };
  const pub = () => client('none');
  const g = root.command(kind).description(`${title}: market data, account, orders (incl. algo/conditional), positions${um ? ', convert' : ''}`);

  const tif = um ? UM_TIF : CM_TIF;
  const interval: P = { f: '-i, --interval <interval>', k: 'choice', c: FUTURES_KLINE_INTERVALS, def: '1h', d: 'kline interval' };
  const period: P = { f: '--period <period>', k: 'choice', c: FUTURES_DATA_PERIODS, req: true, d: 'statistics period' };
  const pairReq: P = { f: '--pair <pair>', k: 'sym', req: true, d: um ? 'pair, e.g. BTCUSDT' : 'pair, e.g. BTCUSD' };
  const pairOpt: P = { f: '--pair <pair>', k: 'sym', d: 'pair filter, e.g. BTCUSD' };
  const statsTarget: P[] = um ? [O.symbolReq] : [pairReq, { f: '--contract-type <type>', n: 'contractType', k: 'enum', c: CM_CONTRACT_TYPES, d: 'omit for all contract types' }];
  const symOrPair = um ? [O.symbol] : [O.symbol, pairOpt];

  // ── market ──
  const market = g.command('market').description(`${title} market data (public)`);
  read(market, { name: 'ping', desc: `Test connectivity (GET ${prefix}/v1/ping)`, run: () => pub().ping() });
  read(market, { name: 'time', desc: `Server time (GET ${prefix}/v1/time)`, run: () => pub().time() });
  read(market, { name: 'exchange-info', desc: `Trading rules and symbols (GET ${prefix}/v1/exchangeInfo)`, run: () => pub().exchangeInfo() });
  read(market, {
    name: 'depth <symbol>',
    desc: `Order book (GET ${prefix}/v1/depth)`,
    pos: ['symbol'],
    opts: [{ f: '--limit <n>', k: 'choice', c: ['5', '10', '20', '50', '100', '500', '1000'], d: 'levels' }],
    run: (p) => pub().depth({ ...p, limit: p.limit === undefined ? undefined : Number(p.limit) }),
  });
  if (um) read(market, { name: 'rpi-depth <symbol>', desc: 'Order book incl. RPI orders (GET /fapi/v1/rpiDepth)', pos: ['symbol'], opts: [O.limit], run: (p) => pub().rpiDepth(p) });
  read(market, { name: 'trades <symbol>', desc: `Recent trades (GET ${prefix}/v1/trades)`, pos: ['symbol'], opts: [O.limit], run: (p) => pub().trades(p) });
  read(market, { name: 'historical-trades <symbol>', desc: `Older trades (GET ${prefix}/v1/historicalTrades, weight 200, API key)`, pos: ['symbol'], opts: [O.limit, O.fromId], run: (p) => client('key').historicalTrades(p) });
  read(market, { name: 'agg-trades <symbol>', desc: `Aggregate trades (GET ${prefix}/v1/aggTrades)`, pos: ['symbol'], opts: [O.fromId, ...range()], run: (p) => pub().aggTrades(p) });
  read(market, { name: 'klines <symbol>', desc: `Klines (GET ${prefix}/v1/klines)`, pos: ['symbol'], opts: [interval, ...range()], run: (p) => pub().klines(p) });
  read(market, {
    name: 'continuous-klines <pair>',
    desc: `Continuous contract klines (GET ${prefix}/v1/continuousKlines)`,
    pos: ['pair'],
    opts: [
      { f: '--contract-type <type>', n: 'contractType', k: 'enum', c: um ? UM_CONTRACT_TYPES : CM_CONTRACT_TYPES, def: 'PERPETUAL', d: 'contract type' },
      um ? { ...interval, c: UM_CONTINUOUS_KLINE_INTERVALS } : interval,
      ...range(),
    ],
    run: (p) => pub().continuousKlines(p),
  });
  read(market, { name: 'index-klines <pair>', desc: `Index price klines (GET ${prefix}/v1/indexPriceKlines)`, pos: ['pair'], opts: [interval, ...range()], run: (p) => pub().indexPriceKlines(p) });
  read(market, { name: 'mark-klines <symbol>', desc: `Mark price klines (GET ${prefix}/v1/markPriceKlines)`, pos: ['symbol'], opts: [interval, ...range()], run: (p) => pub().markPriceKlines(p) });
  read(market, { name: 'premium-klines <symbol>', desc: `Premium index klines (GET ${prefix}/v1/premiumIndexKlines)`, pos: ['symbol'], opts: [interval, ...range()], run: (p) => pub().premiumIndexKlines(p) });
  read(market, { name: 'mark-price', desc: `Mark/index price and funding (GET ${prefix}/v1/premiumIndex)`, opts: symOrPair, run: (p) => pub().markPrice(p) });
  read(market, {
    name: 'funding-rate',
    desc: `Funding rate history (GET ${prefix}/v1/fundingRate)`,
    opts: [um ? O.symbol : O.symbolReq, ...range()],
    run: (p) => pub().fundingRate(p),
  });
  read(market, { name: 'funding-info', desc: `Adjusted funding caps/intervals (GET ${prefix}/v1/fundingInfo)`, run: () => pub().fundingInfo() });
  read(market, { name: 'ticker-24h', desc: `24h statistics (GET ${prefix}/v1/ticker/24hr); no filter = all`, opts: symOrPair, run: (p) => pub().ticker24hr(p) });
  read(market, {
    name: 'price',
    desc: um ? 'Latest price (GET /fapi/v2/ticker/price; --v1 → /fapi/v1/ticker/price)' : 'Latest price (GET /dapi/v1/ticker/price)',
    opts: [...symOrPair, ...(um ? [{ f: '--v1', n: '_v1', k: 'flag', d: 'use the older v1 endpoint' } as P] : [])],
    run: ({ _v1, ...p }) => (_v1 ? pub().tickerPriceV1(p) : pub().tickerPrice(p)),
  });
  read(market, { name: 'book-ticker', desc: `Best bid/ask (GET ${prefix}/v1/ticker/bookTicker)`, opts: symOrPair, run: (p) => pub().bookTicker(p) });
  read(market, { name: 'open-interest <symbol>', desc: `Open interest (GET ${prefix}/v1/openInterest)`, pos: ['symbol'], run: (p) => pub().openInterest(p) });
  read(market, { name: 'open-interest-hist', desc: 'Open interest statistics (GET /futures/data/openInterestHist)', opts: [...statsTarget, period, ...range()], run: (p) => pub().openInterestHist(p) });
  read(market, { name: 'top-ls-accounts', desc: 'Top trader long/short ratio, accounts (GET /futures/data/topLongShortAccountRatio)', opts: [...statsTarget, period, ...range()], run: (p) => pub().topLongShortAccountRatio(p) });
  read(market, { name: 'top-ls-positions', desc: 'Top trader long/short ratio, positions (GET /futures/data/topLongShortPositionRatio)', opts: [...statsTarget, period, ...range()], run: (p) => pub().topLongShortPositionRatio(p) });
  read(market, { name: 'long-short-ratio', desc: 'Global long/short account ratio (GET /futures/data/globalLongShortAccountRatio)', opts: [...statsTarget, period, ...range()], run: (p) => pub().globalLongShortAccountRatio(p) });
  read(market, {
    name: 'taker-volume',
    desc: `Taker buy/sell volume (GET /futures/data/${um ? 'takerlongshortRatio' : 'takerBuySellVol'})`,
    opts: um ? [O.symbolReq, period, ...range()] : [pairReq, { f: '--contract-type <type>', n: 'contractType', k: 'enum', c: CM_TAKER_CONTRACT_TYPES, def: 'ALL', d: 'contract type' }, period, ...range()],
    run: (p) => pub().takerBuySellVolume(p),
  });
  read(market, {
    name: 'basis',
    desc: 'Basis (GET /futures/data/basis)',
    opts: [pairReq, { f: '--contract-type <type>', n: 'contractType', k: 'enum', c: BASIS_CONTRACT_TYPES, def: 'PERPETUAL', d: 'contract type' }, period, ...range()],
    run: (p) => pub().basis(p),
  });
  read(market, { name: 'constituents <symbol>', desc: `Index price constituents (GET ${prefix}/v1/constituents)`, pos: ['symbol'], run: (p) => pub().constituents(p) });
  if (um) {
    read(market, { name: 'delivery-price <pair>', desc: 'Quarterly contract settlement prices (GET /futures/data/delivery-price)', pos: ['pair'], run: (p) => pub().deliveryPrice(p) });
    read(market, { name: 'index-info', desc: 'Composite index symbols (GET /fapi/v1/indexInfo)', opts: [O.symbol], run: (p) => pub().indexInfo(p) });
    read(market, { name: 'asset-index', desc: 'Asset index (GET /fapi/v1/assetIndex)', opts: [{ f: '-s, --symbol <symbol>', k: 'sym', d: 'asset pair, e.g. BTCUSD' }], run: (p) => pub().assetIndex(p) });
    read(market, { name: 'insurance-balance', desc: 'Insurance fund balance (GET /fapi/v1/insuranceBalance)', opts: [O.symbol], run: (p) => pub().insuranceBalance(p) });
    read(market, { name: 'adl-risk', desc: 'Symbol ADL risk rating (GET /fapi/v1/symbolAdlRisk)', opts: [O.symbol], run: (p) => pub().symbolAdlRisk(p) });
    read(market, { name: 'trading-schedule', desc: 'TradFi perps trading sessions (GET /fapi/v1/tradingSchedule)', run: () => pub().tradingSchedule() });
  }

  // ── account ──
  const account = g.command('account').description(`${title} account (signed)`);
  read(account, {
    name: 'info',
    desc: `Account information (GET ${um ? '/fapi/v3/account; --v2 → /fapi/v2/account' : '/dapi/v1/account'})`,
    opts: [...(um ? [{ f: '--v2', n: '_v2', k: 'flag', d: 'use the v2 endpoint' } as P] : []), O.recv],
    run: ({ _v2, ...p }) => (_v2 ? client().accountV2(p) : client().account(p)),
  });
  read(account, {
    name: 'balance',
    desc: `Balances (GET ${um ? '/fapi/v3/balance; --v2 → /fapi/v2/balance' : '/dapi/v1/balance'})`,
    opts: [...(um ? [{ f: '--v2', n: '_v2', k: 'flag', d: 'use the v2 endpoint' } as P] : []), O.recv],
    run: ({ _v2, ...p }) => (_v2 ? client().balanceV2(p) : client().balance(p)),
  });
  read(account, { name: 'position-mode', desc: `Hedge / one-way mode (GET ${prefix}/v1/positionSide/dual)`, opts: [O.recv], run: (p) => client().getPositionMode(p) });
  write(account, {
    name: 'set-position-mode <mode>',
    desc: `Set hedge or one-way mode for every symbol, UM and CM together (POST ${prefix}/v1/positionSide/dual)`,
    pos: ['_mode'],
    opts: [O.recv],
    check: (p) => {
      if (p._mode !== 'hedge' && p._mode !== 'one-way') throw new ActionableError('mode must be hedge or one-way');
      p.dualSidePosition = p._mode === 'hedge' ? 'true' : 'false';
    },
    endpoint: `POST ${prefix}/v1/positionSide/dual`,
    action: `${kind}.account.setPositionMode`,
    run: ({ _mode, ...p }) => client().setPositionMode(p),
  });
  read(account, {
    name: 'income',
    desc: `Income history (GET ${prefix}/v1/income)`,
    opts: [O.symbol, { f: '--type <type>', n: 'incomeType', k: 'enum', c: um ? UM_INCOME_TYPES : CM_INCOME_TYPES, d: 'income type' }, ...range(), O.recv],
    run: (p) => client().income(p),
  });
  read(account, { name: 'brackets', desc: `Notional and leverage brackets (GET ${um ? '/fapi/v1' : '/dapi/v2'}/leverageBracket)`, opts: [O.symbol, O.recv], run: (p) => client().leverageBracket(p) });
  if (!um) read(account, { name: 'pair-brackets', desc: 'Brackets per pair (GET /dapi/v1/leverageBracket)', opts: [pairOpt, O.recv], run: (p) => client().leverageBracketPair(p) });
  read(account, { name: 'commission <symbol>', desc: `Commission rate (GET ${prefix}/v1/commissionRate)`, pos: ['symbol'], opts: [O.recv], run: (p) => client().commissionRate(p) });
  for (const [what, base] of [['income', 'income'], ['order', 'order'], ['trade', 'trade']] as const) {
    read(account, {
      name: `download-id-${what}`,
      desc: `Request a ${what} history download id (GET ${prefix}/v1/${base}/asyn; weight 1000, monthly quota)`,
      opts: [{ ...O.start, req: true }, { ...O.end, req: true }, O.recv],
      run: (p) => client()[`${what}DownloadId`](p),
    });
    read(account, {
      name: `download-link-${what} <downloadId>`,
      desc: `Download link for a ${what} history id (GET ${prefix}/v1/${base}/asyn/id)`,
      pos: ['downloadId'],
      opts: [O.recv],
      run: (p) => client()[`${what}DownloadLink`](p),
    });
  }
  if (um) {
    read(account, { name: 'config', desc: 'Account configuration (GET /fapi/v1/accountConfig)', opts: [O.recv], run: (p) => client().accountConfig(p) });
    read(account, { name: 'symbol-config', desc: 'Per-symbol margin type and leverage (GET /fapi/v1/symbolConfig)', opts: [O.symbol, O.recv], run: (p) => client().symbolConfig(p) });
    read(account, { name: 'rate-limit', desc: 'Order rate limits (GET /fapi/v1/rateLimit/order)', opts: [O.recv], run: (p) => client().rateLimitOrder(p) });
    read(account, { name: 'multi-assets-mode', desc: 'Multi-assets mode (GET /fapi/v1/multiAssetsMargin)', opts: [O.recv], run: (p) => client().getMultiAssetsMode(p) });
    write(account, {
      name: 'set-multi-assets-mode <enabled>',
      desc: 'Enable/disable multi-assets mode (POST /fapi/v1/multiAssetsMargin)',
      pos: ['multiAssetsMargin'],
      opts: [O.recv],
      check: (p) => {
        if (p.multiAssetsMargin !== 'true' && p.multiAssetsMargin !== 'false') throw new ActionableError('enabled must be true or false');
      },
      endpoint: 'POST /fapi/v1/multiAssetsMargin',
      action: 'futures.account.setMultiAssetsMode',
      run: (p) => client().setMultiAssetsMode(p),
    });
    read(account, { name: 'api-trading-status', desc: 'Quantitative rules indicators (GET /fapi/v1/apiTradingStatus)', opts: [O.symbol, O.recv], run: (p) => client().apiTradingStatus(p) });
    read(account, { name: 'fee-burn', desc: 'BNB fee discount status (GET /fapi/v1/feeBurn)', opts: [O.recv], run: (p) => client().getFeeBurn(p) });
    write(account, {
      name: 'set-fee-burn <enabled>',
      desc: 'Toggle BNB fee discount (POST /fapi/v1/feeBurn)',
      pos: ['feeBurn'],
      opts: [O.recv],
      check: (p) => {
        if (p.feeBurn !== 'true' && p.feeBurn !== 'false') throw new ActionableError('enabled must be true or false');
      },
      endpoint: 'POST /fapi/v1/feeBurn',
      action: 'futures.account.setFeeBurn',
      run: (p) => client().setFeeBurn(p),
    });
    read(account, {
      name: 'pm-account-info',
      desc: 'Classic Portfolio Margin account info (GET /fapi/v1/pmAccountInfo)',
      opts: [{ f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset, e.g. USDT' }, O.recv],
      run: (p) => client().pmAccountInfo(p),
    });
    write(account, {
      name: 'sign-tradfi-contract',
      desc: 'Sign the TradFi-Perps agreement (POST /fapi/v1/stock/contract)',
      opts: [O.recv],
      endpoint: 'POST /fapi/v1/stock/contract',
      action: 'futures.account.signTradfiContract',
      run: (p) => client().signTradfiContract(p),
    });
  }

  // ── order ──
  const order = g.command('order').description(`${title} orders (signed)`);
  const orderOpts: P[] = [
    O.symbolReq,
    { f: '--side <side>', k: 'enum', c: SIDES, req: true, d: 'buy | sell' },
    { f: '-t, --type <type>', k: 'enum', c: FUTURES_ORDER_TYPES, req: true, d: um ? 'LIMIT or MARKET (stop/TP/trailing → order algo-create)' : 'order type (stop types move to algo-create after the CM cutover)' },
    { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', d: um ? 'quantity' : 'quantity in contracts' },
    { f: '-p, --price <price>', k: 'dec', d: 'limit price' },
    { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: tif, d: 'time in force' },
    { f: '--position-side <side>', n: 'positionSide', k: 'enum', c: POSITION_SIDES, d: 'BOTH (one-way) or LONG/SHORT (hedge)' },
    { f: '--reduce-only', n: 'reduceOnly', k: 'flag', d: 'reduce only (one-way mode)' },
    { f: '--client-id <id>', n: 'newClientOrderId', d: 'client order id' },
    { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: FUTURES_RESP_TYPES, d: 'ACK or RESULT' },
    { f: '--price-match <mode>', n: 'priceMatch', k: 'enum', c: PRICE_MATCH, d: 'price match instead of --price' },
    { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: FUTURES_STP_MODES, d: 'self-trade prevention' },
    ...(um
      ? [{ f: '--gtd <time>', n: 'goodTillDate', k: 'time', d: 'auto-cancel time for --tif GTD' } as P]
      : [
          { f: '--trigger-price <price>', n: 'stopPrice', k: 'dec', d: 'stop price (STOP*, TAKE_PROFIT*)' } as P,
          { f: '--close-position', n: 'closePosition', k: 'flag', d: 'close-all (STOP_MARKET/TAKE_PROFIT_MARKET)' } as P,
          { f: '--activation-price <price>', n: 'activationPrice', k: 'dec', d: 'TRAILING_STOP_MARKET activation price' } as P,
          { f: '--callback-rate <pct>', n: 'callbackRate', k: 'dec', d: 'TRAILING_STOP_MARKET callback rate % (0.1–10)' } as P,
          { f: '--working-type <type>', n: 'workingType', k: 'enum', c: WORKING_TYPES, d: 'trigger price source' } as P,
          { f: '--price-protect', n: 'priceProtect', k: 'flag', d: 'trigger price protection' } as P,
        ]),
    O.recv,
  ];
  write(order, {
    name: 'create',
    desc: `Place an order (POST ${prefix}/v1/order${um ? '; --test → /fapi/v1/order/test' : ''})`,
    opts: [...orderOpts, ...(um ? [{ f: '--test', n: '_test', k: 'flag', d: 'validate only (POST /fapi/v1/order/test)' } as P] : [])],
    check: (p) => checkFuturesOrder(kind, p),
    endpoint: (p) => (p._test ? 'POST /fapi/v1/order/test' : `POST ${prefix}/v1/order`),
    action: `${kind}.order.create`,
    run: ({ _test, ...p }) => (_test ? client().testOrder(p) : client().newOrder(p)),
  });
  write(order, {
    name: 'batch',
    desc: `Place up to 5 orders (POST ${prefix}/v1/batchOrders)`,
    opts: [{ f: '--orders <json>', n: 'batchOrders', k: 'json', req: true, d: 'JSON array of native order objects, e.g. [{"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","quantity":"0.01","price":"50000","timeInForce":"GTC"}]' }, O.recv],
    check: checkBatch,
    endpoint: `POST ${prefix}/v1/batchOrders`,
    action: `${kind}.order.batch`,
    run: (p) => client().batchOrders(p),
  });
  write(order, {
    name: 'modify',
    desc: `Modify a LIMIT order (PUT ${prefix}/v1/order)`,
    opts: [
      O.symbolReq,
      { f: '--side <side>', k: 'enum', c: SIDES, req: true, d: 'order side' },
      O.orderId,
      O.origClientId,
      { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', req: true, d: 'new quantity' },
      { f: '-p, --price <price>', k: 'dec', d: 'new price' },
      { f: '--price-match <mode>', n: 'priceMatch', k: 'enum', c: PRICE_MATCH, d: 'price match instead of --price' },
      { f: '--modify-id <n>', n: 'modifyId', k: 'int', d: 'your modification id (echoed back)' },
      ...(um ? [{ f: '--reduce-only <bool>', n: 'reduceOnly', k: 'bool', d: 'skip min-notional check for reduce-only orders' } as P] : []),
      O.recv,
    ],
    check: (p) => {
      needOne(p, 'orderId', 'origClientOrderId');
      needOne(p, 'price', 'priceMatch');
    },
    endpoint: `PUT ${prefix}/v1/order`,
    action: `${kind}.order.modify`,
    run: (p) => client().modifyOrder(p),
  });
  write(order, {
    name: 'modify-batch',
    desc: `Modify up to 5 orders (PUT ${prefix}/v1/batchOrders)`,
    opts: [{ f: '--orders <json>', n: 'batchOrders', k: 'json', req: true, d: 'JSON array of {symbol, side, orderId|origClientOrderId, quantity, price}' }, O.recv],
    check: checkBatch,
    endpoint: `PUT ${prefix}/v1/batchOrders`,
    action: `${kind}.order.modifyBatch`,
    run: (p) => client().modifyBatchOrders(p),
  });
  write(order, {
    name: 'cancel',
    desc: `Cancel an order (DELETE ${prefix}/v1/order)`,
    opts: [O.symbolReq, O.orderId, O.origClientId, O.recv],
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    endpoint: `DELETE ${prefix}/v1/order`,
    action: `${kind}.order.cancel`,
    run: (p) => client().cancelOrder(p),
  });
  write(order, {
    name: 'cancel-batch',
    desc: `Cancel up to 10 orders (DELETE ${prefix}/v1/batchOrders)`,
    opts: [O.symbolReq, { f: '--order-ids <list>', n: 'orderIdList', k: 'ints', d: 'comma-separated order ids' }, { f: '--client-ids <list>', n: 'origClientOrderIdList', k: 'list', d: 'comma-separated client order ids' }, O.recv],
    check: (p) => needOne(p, 'orderIdList', 'origClientOrderIdList'),
    endpoint: `DELETE ${prefix}/v1/batchOrders`,
    action: `${kind}.order.cancelBatch`,
    run: (p) => client().cancelBatchOrders(p),
  });
  write(order, {
    name: 'cancel-all',
    desc: `Cancel all open orders on a symbol (DELETE ${prefix}/v1/allOpenOrders)`,
    opts: [O.symbolReq, O.recv],
    endpoint: `DELETE ${prefix}/v1/allOpenOrders`,
    action: `${kind}.order.cancelAll`,
    run: (p) => client().cancelAllOpenOrders(p),
  });
  write(order, {
    name: 'countdown-cancel-all',
    desc: `Auto-cancel all orders after a countdown; call repeatedly as a heartbeat, 0 disables (POST ${prefix}/v1/countdownCancelAll)`,
    opts: [O.symbolReq, { f: '--countdown <ms>', n: 'countdownTime', k: 'int', req: true, d: 'countdown in ms (0 = off)' }, O.recv],
    endpoint: `POST ${prefix}/v1/countdownCancelAll`,
    action: `${kind}.order.countdownCancelAll`,
    run: (p) => client().countdownCancelAll(p),
  });
  read(order, { name: 'get', desc: `Query an order (GET ${prefix}/v1/order)`, opts: [O.symbolReq, O.orderId, O.origClientId, O.recv], check: (p) => needOne(p, 'orderId', 'origClientOrderId'), run: (p) => client().getOrder(p) });
  read(order, { name: 'get-open', desc: `Query one open order (GET ${prefix}/v1/openOrder)`, opts: [O.symbolReq, O.orderId, O.origClientId, O.recv], check: (p) => needOne(p, 'orderId', 'origClientOrderId'), run: (p) => client().getOpenOrder(p) });
  read(order, { name: 'open', desc: `Open orders (GET ${prefix}/v1/openOrders); no symbol = all (weight 40)`, opts: [...symOrPair, O.recv], run: (p) => client().openOrders(p) });
  read(order, {
    name: 'all',
    desc: `All orders (GET ${prefix}/v1/allOrders)`,
    opts: [...symOrPair, O.orderId, ...range(), O.recv],
    check: um ? undefined : (p) => needOne(p, 'symbol', 'pair'),
    run: (p) => client().allOrders(p),
  });
  read(order, {
    name: 'trades',
    desc: `Account trade list (GET ${prefix}/v1/userTrades)`,
    opts: [...(um ? [O.symbolReq] : symOrPair), um ? O.orderId : { f: '--order-id <id>', n: 'orderId', d: 'exchange order id' }, O.fromId, ...range(), O.recv],
    check: um ? undefined : (p) => needOne(p, 'symbol', 'pair'),
    run: (p) => client().userTrades(p),
  });
  read(order, {
    name: 'amendments',
    desc: `Order modify history (GET ${prefix}/v1/orderAmendment)`,
    opts: [O.symbolReq, O.orderId, O.origClientId, ...range(), O.recv],
    check: (p) => needOne(p, 'orderId', 'origClientOrderId'),
    run: (p) => client().orderAmendment(p),
  });
  read(order, {
    name: 'force-orders',
    desc: `Liquidation and ADL orders (GET ${prefix}/v1/forceOrders)`,
    opts: [O.symbol, { f: '--auto-close-type <type>', n: 'autoCloseType', k: 'enum', c: AUTO_CLOSE_TYPES, d: 'LIQUIDATION or ADL' }, ...range(), O.recv],
    run: (p) => client().forceOrders(p),
  });

  // algo (conditional)
  write(order, {
    name: 'algo-create',
    desc: `Place a conditional order: TP/SL, trailing stop (POST ${prefix}/v1/algoOrder)`,
    opts: [
      O.symbolReq,
      { f: '--side <side>', k: 'enum', c: SIDES, req: true, d: 'buy | sell' },
      { f: '-t, --type <type>', k: 'enum', c: ALGO_ORDER_TYPES, req: true, d: 'conditional type' },
      { f: '-q, --qty <qty>', n: 'quantity', k: 'dec', d: 'quantity' },
      { f: '-p, --price <price>', k: 'dec', d: 'limit price (STOP / TAKE_PROFIT)' },
      { f: '--trigger-price <price>', n: 'triggerPrice', k: 'dec', d: 'trigger price' },
      { f: '--working-type <type>', n: 'workingType', k: 'enum', c: WORKING_TYPES, d: 'trigger price source' },
      { f: '--price-match <mode>', n: 'priceMatch', k: 'enum', c: PRICE_MATCH, d: 'price match instead of --price' },
      { f: '--close-position', n: 'closePosition', k: 'flag', d: 'close-all when triggered (STOP_MARKET/TAKE_PROFIT_MARKET)' },
      { f: '--price-protect', n: 'priceProtect', k: 'flag', d: 'trigger price protection' },
      { f: '--reduce-only', n: 'reduceOnly', k: 'flag', d: 'reduce only' },
      { f: '--activate-price <price>', n: 'activatePrice', k: 'dec', d: 'TRAILING_STOP_MARKET activation price' },
      { f: '--callback-rate <pct>', n: 'callbackRate', k: 'dec', d: 'TRAILING_STOP_MARKET callback rate %' },
      { f: '--position-side <side>', n: 'positionSide', k: 'enum', c: POSITION_SIDES, d: 'BOTH / LONG / SHORT' },
      { f: '--tif <tif>', n: 'timeInForce', k: 'enum', c: tif, d: 'time in force' },
      { f: '--client-id <id>', n: 'clientAlgoId', d: 'client algo id' },
      { f: '--resp-type <type>', n: 'newOrderRespType', k: 'enum', c: FUTURES_RESP_TYPES, d: 'ACK or RESULT' },
      { f: '--stp <mode>', n: 'selfTradePreventionMode', k: 'enum', c: FUTURES_STP_MODES, d: 'self-trade prevention' },
      ...(um ? [{ f: '--gtd <time>', n: 'goodTillDate', k: 'time', d: 'auto-cancel time for --tif GTD' } as P] : []),
      O.recv,
    ],
    check: (p) => {
      checkAlgoOrder(p);
      p.algoType = 'CONDITIONAL';
    },
    endpoint: `POST ${prefix}/v1/algoOrder`,
    action: `${kind}.order.algoCreate`,
    run: (p) => client().newAlgoOrder({ algoType: 'CONDITIONAL', ...p }),
  });
  const algoId: P[] = [{ f: '--algo-id <id>', n: 'algoId', k: 'int', d: 'algo order id' }, { f: '--client-id <id>', n: 'clientAlgoId', d: 'client algo id' }];
  write(order, {
    name: 'algo-cancel',
    desc: `Cancel a conditional order (DELETE ${prefix}/v1/algoOrder)`,
    opts: [...algoId, O.recv],
    check: (p) => needOne(p, 'algoId', 'clientAlgoId'),
    endpoint: `DELETE ${prefix}/v1/algoOrder`,
    action: `${kind}.order.algoCancel`,
    run: (p) => client().cancelAlgoOrder(p),
  });
  write(order, {
    name: 'algo-cancel-all',
    desc: `Cancel all conditional orders on a symbol (DELETE ${prefix}/v1/algoOpenOrders)`,
    opts: [O.symbolReq, O.recv],
    endpoint: `DELETE ${prefix}/v1/algoOpenOrders`,
    action: `${kind}.order.algoCancelAll`,
    run: (p) => client().cancelAllAlgoOpenOrders(p),
  });
  read(order, { name: 'algo-get', desc: `Query a conditional order (GET ${prefix}/v1/algoOrder)`, opts: [...algoId, O.recv], check: (p) => needOne(p, 'algoId', 'clientAlgoId'), run: (p) => client().getAlgoOrder(p) });
  read(order, {
    name: 'algo-open',
    desc: `Open conditional orders (GET ${prefix}/v1/openAlgoOrders)`,
    opts: [O.symbol, { f: '--algo-type <type>', n: 'algoType', d: 'e.g. CONDITIONAL' }, { f: '--algo-id <id>', n: 'algoId', k: 'int', d: 'algo order id' }, O.recv],
    run: (p) => client().openAlgoOrders(p),
  });
  read(order, {
    name: 'algo-all',
    desc: `All conditional orders (GET ${prefix}/v1/allAlgoOrders)`,
    opts: [O.symbolReq, { f: '--algo-id <id>', n: 'algoId', k: 'int', d: 'from algo id' }, ...range(), O.recv],
    run: (p) => client().allAlgoOrders(p),
  });

  // ── position ──
  const position = g.command('position').description(`${title} positions, leverage and margin (signed)`);
  read(position, {
    name: 'list',
    desc: `Positions (GET ${um ? '/fapi/v3/positionRisk; --v2 → /fapi/v2/positionRisk' : '/dapi/v1/positionRisk'})`,
    opts: um ? [O.symbol, { f: '--v2', n: '_v2', k: 'flag', d: 'v2: every symbol' }, O.recv] : [{ f: '--margin-asset <asset>', n: 'marginAsset', k: 'sym', d: 'margin asset filter' }, pairOpt, O.recv],
    run: ({ _v2, ...p }) => (_v2 ? client().positionRiskV2(p) : client().positionRisk(p)),
  });
  write(position, {
    name: 'leverage',
    desc: `Set initial leverage (POST ${prefix}/v1/leverage)`,
    opts: [O.symbolReq, { f: '-l, --leverage <n>', k: 'int', req: true, d: um ? 'leverage (max per symbol bracket 1)' : 'leverage 1–125' }, O.recv],
    endpoint: `POST ${prefix}/v1/leverage`,
    action: `${kind}.position.leverage`,
    run: (p) => client().setLeverage(p),
  });
  write(position, {
    name: 'margin-type',
    desc: `Set ISOLATED or CROSSED (POST ${prefix}/v1/marginType)`,
    opts: [O.symbolReq, { f: '-m, --margin-type <type>', n: 'marginType', k: 'enum', c: MARGIN_TYPES, req: true, d: 'margin type' }, O.recv],
    endpoint: `POST ${prefix}/v1/marginType`,
    action: `${kind}.position.marginType`,
    run: (p) => client().setMarginType(p),
  });
  write(position, {
    name: 'margin <action>',
    desc: `Add or reduce isolated position margin (POST ${prefix}/v1/positionMargin)`,
    pos: ['_action'],
    opts: [O.symbolReq, { f: '-a, --amount <amount>', k: 'dec', req: true, d: 'margin amount' }, { f: '--position-side <side>', n: 'positionSide', k: 'enum', c: POSITION_SIDES, d: 'required in hedge mode' }, O.recv],
    check: (p) => {
      if (p._action !== 'add' && p._action !== 'reduce') throw new ActionableError('action must be add or reduce');
      p.type = p._action === 'add' ? 1 : 2;
    },
    endpoint: `POST ${prefix}/v1/positionMargin`,
    action: `${kind}.position.margin`,
    run: ({ _action, ...p }) => client().modifyPositionMargin(p),
  });
  read(position, {
    name: 'margin-history',
    desc: `Isolated margin change history (GET ${prefix}/v1/positionMargin/history)`,
    opts: [O.symbolReq, { f: '--type <n>', k: 'choice', c: ['1', '2'], d: '1 add, 2 reduce' }, ...range(), O.recv],
    run: (p) => client().positionMarginHistory({ ...p, type: p.type === undefined ? undefined : Number(p.type) }),
  });
  read(position, { name: 'adl-quantile', desc: `ADL quantile per position (GET ${prefix}/v1/adlQuantile)`, opts: [O.symbol, O.recv], run: (p) => client().adlQuantile(p) });

  // ── convert (UM only) ──
  if (um) {
    const convert = g.command('convert').description('Futures convert (USDⓈ-M wallet)');
    read(convert, { name: 'pairs', desc: 'Convertible pairs and limits (GET /fapi/v1/convert/exchangeInfo)', opts: [{ f: '--from <asset>', n: 'fromAsset', k: 'sym', d: 'asset you pay' }, { f: '--to <asset>', n: 'toAsset', k: 'sym', d: 'asset you receive' }], check: (p) => needOne(p, 'fromAsset', 'toAsset'), run: (p) => pub().convertExchangeInfo(p) });
    read(convert, {
      name: 'quote',
      desc: 'Request a quote; no funds move until accepted (POST /fapi/v1/convert/getQuote)',
      opts: [{ f: '--from <asset>', n: 'fromAsset', k: 'sym', req: true, d: 'asset you pay' }, { f: '--to <asset>', n: 'toAsset', k: 'sym', req: true, d: 'asset you receive' }, { f: '--from-amount <amount>', n: 'fromAmount', k: 'dec', d: 'amount debited' }, { f: '--to-amount <amount>', n: 'toAmount', k: 'dec', d: 'amount credited' }, { f: '--valid-time <t>', n: 'validTime', d: '10s (default)' }, O.recv],
      check: (p) => needOne(p, 'fromAmount', 'toAmount'),
      run: (p) => client().convertGetQuote(p),
    });
    write(convert, { name: 'accept <quoteId>', desc: 'Accept a quote (POST /fapi/v1/convert/acceptQuote)', pos: ['quoteId'], opts: [O.recv], endpoint: 'POST /fapi/v1/convert/acceptQuote', action: 'futures.convert.accept', run: (p) => client().convertAcceptQuote(p) });
    read(convert, { name: 'status', desc: 'Convert order status (GET /fapi/v1/convert/orderStatus)', opts: [{ f: '--order-id <id>', n: 'orderId', d: 'order id' }, { f: '--quote-id <id>', n: 'quoteId', d: 'quote id' }], check: (p) => needOne(p, 'orderId', 'quoteId'), run: (p) => client().convertOrderStatus(p) });
  }
}
