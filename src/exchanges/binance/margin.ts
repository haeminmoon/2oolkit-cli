import { randomUUID } from 'crypto';
import { BinanceRestBase, type BinanceClientOptions, type BinanceCredentials } from './base';

/**
 * Binance Margin Trading REST API (cross + isolated margin) — `/sapi` on the spot host, production only.
 * https://developers.binance.com/docs/margin_trading (inventory: developers.binance.com/en/docs/llms.txt
 * "Margin REST API", 70 endpoints, checked 2026-12-05; plus `POST /sapi/v1/userListenToken` from the
 * "Listen Token User Data Stream" page).
 *
 * Notes from the current docs:
 * - `isIsolated` is the string "TRUE" / "FALSE" (default cross margin); isolated calls also need `symbol`.
 * - Order weight is 6 (UID), or 1500 (UID) when `sideEffectType` is MARGIN_BUY or AUTO_BORROW_REPAY.
 * - Accounts migrated to the new margin engine reject STOP_LOSS / TAKE_PROFIT (-3116) and the v1 listenKey /
 *   listenToken endpoints (-3086): they use the v2 listenKey (`createListenKey`) on
 *   wss://fstream.binance.com/private/ws/<listenKey>, which carries cross and isolated events.
 * - Spot ↔ margin transfers go through the wallet universal transfer (MAIN_MARGIN, MARGIN_MAIN,
 *   MARGIN_ISOLATEDMARGIN, … → `BinanceWalletClient.universalTransfer`).
 */

type Recv = { recvWindow?: number };

/** GET /sapi/v1/margin/capital-flow — Query Cross Isolated Margin Capital Flow (USER_DATA). */
export type MarginCapitalFlowParams = {
  asset?: string;
  /** Mandatory for Isolated data */
  symbol?: string;
  type?: 'TRANSFER' | 'BORROW' | 'REPAY' | 'BUY_INCOME' | 'BUY_EXPENSE' | 'SELL_INCOME' | 'SELL_EXPENSE' | 'TRADING_COMMISSION' | 'BUY_LIQUIDATION' | 'SELL_LIQUIDATION' | 'REPAY_LIQUIDATION' | 'OTHER_LIQUIDATION' | 'LIQUIDATION_FEE' | 'SMALL_BALANCE_CONVERT' | 'COMMISSION_RETURN' | 'SMALL_CONVERT';
  startTime?: number;
  endTime?: number;
  fromId?: number;
  limit?: number;
  recvWindow?: number;
};

/** GET /sapi/v2/margin/capital-flow — Query Cross Isolated Margin Capital Flow V2 (USER_DATA). */
export type MarginCapitalFlowV2Params = {
  asset?: string;
  /** Mandatory for Isolated data */
  symbol?: string;
  type?: 'TRANSFER' | 'BORROW' | 'REPAY' | 'BUY_INCOME' | 'BUY_EXPENSE' | 'SELL_INCOME' | 'SELL_EXPENSE' | 'TRADING_COMMISSION' | 'BUY_LIQUIDATION' | 'SELL_LIQUIDATION' | 'REPAY_LIQUIDATION' | 'OTHER_LIQUIDATION' | 'LIQUIDATION_FEE' | 'SMALL_BALANCE_CONVERT' | 'COMMISSION_RETURN' | 'SMALL_CONVERT';
  startTime?: number;
  endTime?: number;
  fromId?: number;
  limit?: number;
  recvWindow?: number;
};

/** GET /sapi/v1/margin/interestHistory — Get Interest History (USER_DATA). */
export type MarginInterestHistoryParams = {
  asset?: string;
  isolatedSymbol?: string;
  /** Only supports querying data from the past 90 days. */
  startTime?: number;
  endTime?: number;
  current?: number;
  size?: number;
  recvWindow?: number;
};

/** POST /sapi/v1/margin/borrow-repay — Margin account borrow/repay (USER_DATA). */
export type MarginBorrowRepayParams = {
  asset: string;
  /** TRUE for Isolated Margin, FALSE for Cross Margin */
  isIsolated: 'TRUE' | 'FALSE';
  amount: string;
  type: 'BORROW' | 'REPAY';
  /** Only for Isolated margin */
  symbol?: string;
  recvWindow?: number;
};

/** GET /sapi/v1/margin/borrow-repay — Query borrow/repay records in Margin account (USER_DATA). */
export type MarginBorrowRepayRecordsParams = {
  type: 'BORROW' | 'REPAY';
  asset?: string;
  isolatedSymbol?: string;
  txId?: number;
  startTime?: number;
  endTime?: number;
  current?: number;
  size?: number;
  recvWindow?: number;
};

/** POST /sapi/v1/margin/apiKey — Create Special Key(Low-Latency Trading) (TRADE). */
export type MarginCreateSpecialKeyParams = {
  apiName: string;
  symbol?: string;
  /** Can be added in batches, separated by commas. Max 30 for an API key */
  ip?: string;
  /** 1. If publicKey is inputted it will create an RSA or Ed25519 key. */
  publicKey?: string;
  /** This parameter is only for the Ed25519 API key, and does not effact for other encryption methods. The value can be TRADE (TRADE for all permissions) or READ… */
  permissionMode?: 'TRADE' | 'READ';
  recvWindow?: number;
};

/** GET /sapi/v1/margin/forceLiquidationRec — Get Force Liquidation Record (USER_DATA). */
export type MarginForceLiquidationRecordsParams = {
  startTime?: number;
  endTime?: number;
  isolatedSymbol?: string;
  current?: number;
  size?: number;
  recvWindow?: number;
};

/** DELETE /sapi/v1/margin/orderList — Margin Account Cancel OCO (TRADE). */
export type MarginCancelOrderListParams = {
  symbol: string;
  isIsolated?: 'TRUE' | 'FALSE';
  orderListId?: number;
  listClientOrderId?: string;
  newClientOrderId?: string;
  recvWindow?: number;
};

/** DELETE /sapi/v1/margin/order — Margin Account Cancel Order (TRADE). */
export type MarginCancelOrderParams = {
  symbol: string;
  isIsolated?: 'TRUE' | 'FALSE';
  orderId?: number;
  origClientOrderId?: string;
  newClientOrderId?: string;
  recvWindow?: number;
};

/** POST /sapi/v1/margin/order/oco — Margin Account New OCO (TRADE). */
export type MarginNewOcoParams = {
  symbol: string;
  side: 'BUY' | 'SELL';
  quantity: string;
  price: string;
  stopPrice: string;
  isIsolated?: 'TRUE' | 'FALSE';
  /** A unique Id for the entire orderList */
  listClientOrderId?: string;
  /** A unique Id for the limit order */
  limitClientOrderId?: string;
  limitIcebergQty?: string;
  /** A unique Id for the stop loss/stop loss limit leg */
  stopClientOrderId?: string;
  /** If provided, stopLimitTimeInForce is required. */
  stopLimitPrice?: string;
  stopIcebergQty?: string;
  stopLimitTimeInForce?: 'GTC' | 'FOK' | 'IOC';
  newOrderRespType?: 'ACK' | 'RESULT' | 'FULL';
  sideEffectType?: 'NO_SIDE_EFFECT' | 'MARGIN_BUY' | 'AUTO_REPAY' | 'AUTO_BORROW_REPAY';
  selfTradePreventionMode?: 'EXPIRE_TAKER' | 'EXPIRE_MAKER' | 'EXPIRE_BOTH' | 'NONE';
  /** Only when MARGIN_BUY or AUTO_BORROW_REPAY order takes effect, true means that the debt generated by the order needs to be repay after the order is cancelled. */
  autoRepayAtCancel?: boolean;
  recvWindow?: number;
};

/** POST /sapi/v1/margin/order — Margin Account New Order (TRADE). */
export type MarginNewOrderParams = {
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'LIMIT' | 'MARKET' | 'STOP_LOSS' | 'STOP_LOSS_LIMIT' | 'TAKE_PROFIT' | 'TAKE_PROFIT_LIMIT' | 'LIMIT_MAKER';
  isIsolated?: 'TRUE' | 'FALSE';
  quantity?: string;
  quoteOrderQty?: string;
  price?: string;
  /** Used with STOP_LOSS, STOP_LOSS_LIMIT, TAKE_PROFIT, and TAKE_PROFIT_LIMIT orders. */
  stopPrice?: string;
  /** A unique id among open orders. Automatically generated if not sent. */
  newClientOrderId?: string;
  /** Used with LIMIT, STOP_LOSS_LIMIT, and TAKE_PROFIT_LIMIT to create an iceberg order. */
  icebergQty?: string;
  /** MARKET and LIMIT order types default to FULL, all other orders default to ACK. */
  newOrderRespType?: 'ACK' | 'RESULT' | 'FULL';
  sideEffectType?: 'NO_SIDE_EFFECT' | 'MARGIN_BUY' | 'AUTO_REPAY' | 'AUTO_BORROW_REPAY';
  timeInForce?: 'GTC' | 'IOC' | 'FOK';
  selfTradePreventionMode?: 'EXPIRE_TAKER' | 'EXPIRE_MAKER' | 'EXPIRE_BOTH' | 'NONE';
  /** Used with STOP_LOSS, STOP_LOSS_LIMIT, TAKE_PROFIT, and TAKE_PROFIT_LIMIT orders. */
  trailingDelta?: number;
  /** Only when MARGIN_BUY or AUTO_BORROW_REPAY order takes effect, true means that the debt generated by the order needs to be repaid after the order is cancelled. */
  autoRepayAtCancel?: boolean;
  recvWindow?: number;
};

/** POST /sapi/v1/margin/order/oto — Margin Account New OTO (TRADE). */
export type MarginNewOtoParams = {
  symbol: string;
  workingType: 'LIMIT' | 'LIMIT_MAKER';
  workingSide: 'BUY' | 'SELL';
  workingPrice: string;
  /** Sets the quantity for the working order. */
  workingQuantity: string;
  /** This can only be used if workingTimeInForce is GTC. */
  workingIcebergQty: string;
  pendingType: 'LIMIT' | 'MARKET' | 'STOP_LOSS' | 'STOP_LOSS_LIMIT' | 'TAKE_PROFIT' | 'TAKE_PROFIT_LIMIT' | 'LIMIT_MAKER';
  pendingSide: 'BUY' | 'SELL';
  /** Sets the quantity for the pending order. */
  pendingQuantity: string;
  isIsolated?: 'TRUE' | 'FALSE';
  /** Arbitrary unique ID among open order lists. Automatically generated if not sent.A new order list with the same listClientOrderId is accepted only when the… */
  listClientOrderId?: string;
  /** MARKET and LIMIT order types default to FULL, all other orders default to ACK. */
  newOrderRespType?: 'ACK' | 'RESULT' | 'FULL';
  sideEffectType?: 'NO_SIDE_EFFECT' | 'MARGIN_BUY' | 'AUTO_BORROW_REPAY';
  selfTradePreventionMode?: 'EXPIRE_TAKER' | 'EXPIRE_MAKER' | 'EXPIRE_BOTH' | 'NONE';
  /** Only when MARGIN_BUY order takes effect, true means that the debt generated by the order needs to be repaid after the order is cancelled. */
  autoRepayAtCancel?: boolean;
  /** Arbitrary unique ID among open orders for the working order. Automatically generated if not sent. */
  workingClientOrderId?: string;
  workingTimeInForce?: 'GTC' | 'IOC' | 'FOK';
  /** Arbitrary unique ID among open orders for the pending order. Automatically generated if not sent. */
  pendingClientOrderId?: string;
  pendingPrice?: string;
  pendingStopPrice?: string;
  pendingTrailingDelta?: string;
  /** This can only be used if pendingTimeInForce is GTC. */
  pendingIcebergQty?: string;
  pendingTimeInForce?: 'GTC' | 'IOC' | 'FOK';
};

/** POST /sapi/v1/margin/order/otoco — Margin Account New OTOCO (TRADE). */
export type MarginNewOtocoParams = {
  symbol: string;
  workingType: 'LIMIT' | 'LIMIT_MAKER';
  workingSide: 'BUY' | 'SELL';
  workingPrice: string;
  workingQuantity: string;
  pendingSide: 'BUY' | 'SELL';
  pendingQuantity: string;
  pendingAboveType: 'LIMIT_MAKER' | 'STOP_LOSS' | 'STOP_LOSS_LIMIT';
  isIsolated?: 'TRUE' | 'FALSE';
  sideEffectType?: 'NO_SIDE_EFFECT' | 'MARGIN_BUY' | 'AUTO_BORROW_REPAY';
  /** Only when MARGIN_BUY order takes effect, true means that the debt generated by the order needs to be repaid after the order is cancelled. */
  autoRepayAtCancel?: boolean;
  /** Arbitrary unique ID among open order lists. Automatically generated if not sent. A new order list with the same listClientOrderId is accepted only when the… */
  listClientOrderId?: string;
  newOrderRespType?: 'ACK' | 'RESULT' | 'FULL';
  selfTradePreventionMode?: 'EXPIRE_TAKER' | 'EXPIRE_MAKER' | 'EXPIRE_BOTH' | 'NONE';
  /** Arbitrary unique ID among open orders for the working order. Automatically generated if not sent. */
  workingClientOrderId?: string;
  /** This can only be used if workingTimeInForce is GTC. */
  workingIcebergQty?: string;
  workingTimeInForce?: 'GTC' | 'IOC' | 'FOK';
  /** Arbitrary unique ID among open orders for the pending above order. Automatically generated if not sent. */
  pendingAboveClientOrderId?: string;
  pendingAbovePrice?: string;
  pendingAboveStopPrice?: string;
  pendingAboveTrailingDelta?: string;
  /** This can only be used if pendingAboveTimeInForce is GTC. */
  pendingAboveIcebergQty?: string;
  pendingAboveTimeInForce?: 'GTC' | 'IOC' | 'FOK';
  pendingBelowType?: 'LIMIT_MAKER' | 'STOP_LOSS' | 'STOP_LOSS_LIMIT';
  /** Arbitrary unique ID among open orders for the pending below order. Automatically generated if not sent. */
  pendingBelowClientOrderId?: string;
  pendingBelowPrice?: string;
  pendingBelowStopPrice?: string;
  pendingBelowTrailingDelta?: string;
  /** This can only be used if pendingBelowTimeInForce is GTC. */
  pendingBelowIcebergQty?: string;
  pendingBelowTimeInForce?: 'GTC' | 'IOC' | 'FOK';
};

/** GET /sapi/v1/margin/allOrderList — Query Margin Account's all OCO (USER_DATA). */
export type MarginAllOrderListsParams = {
  isIsolated?: 'TRUE' | 'FALSE';
  symbol?: string;
  fromId?: number;
  startTime?: number;
  endTime?: number;
  limit?: number;
  recvWindow?: number;
};

/** GET /sapi/v1/margin/allOrders — Query Margin Account's All Orders (USER_DATA). */
export type MarginAllOrdersParams = {
  symbol: string;
  isIsolated?: 'TRUE' | 'FALSE';
  orderId?: number;
  startTime?: number;
  endTime?: number;
  limit?: number;
  recvWindow?: number;
};

/** GET /sapi/v1/margin/myTrades — Query Margin Account's Trade List (USER_DATA). */
export type MarginMyTradesParams = {
  symbol: string;
  isIsolated?: 'TRUE' | 'FALSE';
  orderId?: number;
  startTime?: number;
  endTime?: number;
  fromId?: number;
  limit?: number;
  recvWindow?: number;
};

/** GET /sapi/v1/margin/myPreventedMatches — Query Prevented Matches (USER_DATA). */
export type MarginMyPreventedMatchesParams = {
  symbol: string;
  preventedMatchId?: number;
  orderId?: number;
  fromPreventedMatchId?: number;
  isIsolated?: 'TRUE' | 'FALSE';
  recvWindow?: number;
};

/** GET /sapi/v1/margin/transfer — Get Cross Margin Transfer History (USER_DATA). */
export type MarginTransferHistoryParams = {
  asset?: string;
  type?: 'ROLL_IN' | 'ROLL_OUT';
  startTime?: number;
  endTime?: number;
  current?: number;
  size?: number;
  isolatedSymbol?: string;
  recvWindow?: number;
};

export class BinanceMarginClient extends BinanceRestBase {
  protected override readonly sapiOnly = true;

  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions = {}) {
    super(creds, opts, (h) => h.spotRest, '/api/v3/time');
  }

  // ─── Account ───────────────────────────────────────────────────────────────

  /** POST /sapi/v1/margin/max-leverage — Adjust cross margin max leverage (USER_DATA). Weight(UID): 3000, 1 times/min per IP */
  adjustMaxLeverage(params: { maxLeverage: number }) {
    return this.signed('POST', '/sapi/v1/margin/max-leverage', params);
  }

  /** DELETE /sapi/v1/margin/isolated/account — Disable Isolated Margin Account (TRADE). Weight(UID): 300 */
  disableIsolatedAccount(params: { symbol: string } & Recv) {
    return this.signed('DELETE', '/sapi/v1/margin/isolated/account', params);
  }

  /** POST /sapi/v1/margin/isolated/account — Enable Isolated Margin Account (TRADE). Weight(UID): 300 */
  enableIsolatedAccount(params: { symbol: string } & Recv) {
    return this.signed('POST', '/sapi/v1/margin/isolated/account', params);
  }

  /** GET /sapi/v1/bnbBurn — Get BNB Burn Status (USER_DATA). Weight(IP): 1 */
  bnbBurnStatus(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/bnbBurn', params);
  }

  /** GET /sapi/v1/margin/tradeCoeff — Get Summary of Margin account (USER_DATA). Weight(IP): 10 */
  accountSummary(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/tradeCoeff', params);
  }

  /** GET /sapi/v1/margin/capital-flow — Query Cross Isolated Margin Capital Flow (USER_DATA). Weight(IP): 100 */
  capitalFlow(params: MarginCapitalFlowParams = {}) {
    return this.signed('GET', '/sapi/v1/margin/capital-flow', params);
  }

  /** GET /sapi/v2/margin/capital-flow — Query Cross Isolated Margin Capital Flow V2 (USER_DATA). Weight(IP): 100 */
  capitalFlowV2(params: MarginCapitalFlowV2Params = {}) {
    return this.signed('GET', '/sapi/v2/margin/capital-flow', params);
  }

  /** GET /sapi/v1/margin/account — Query Cross Margin Account Details (USER_DATA). Weight(IP): 10 */
  account(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/account', params);
  }

  /** GET /sapi/v1/margin/crossMarginData — Query Cross Margin Fee Data (USER_DATA). Weight: 1 when coin is specified;(IP) 5 when the coin parameter is omitted(IP) */
  crossMarginData(params: { vipLevel?: number; coin?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/crossMarginData', params);
  }

  /** GET /sapi/v1/margin/isolated/accountLimit — Query Enabled Isolated Margin Account Limit (USER_DATA). Weight(IP): 1 */
  isolatedAccountLimit(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/isolated/accountLimit', params);
  }

  /** GET /sapi/v1/margin/isolated/account — Query Isolated Margin Account Info (USER_DATA). Weight(IP): 10 */
  isolatedAccount(params: { symbols?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/isolated/account', params);
  }

  /** GET /sapi/v1/margin/isolatedMarginData — Query Isolated Margin Fee Data (USER_DATA). Weight: 1 when a single is specified;(IP) 10 when the symbol parameter is omitted(IP) */
  isolatedMarginData(params: { vipLevel?: number; symbol?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/isolatedMarginData', params);
  }

  // ─── Borrow / repay ────────────────────────────────────────────────────────

  /** GET /sapi/v1/margin/next-hourly-interest-rate — Get future hourly interest rate (USER_DATA). Weight(IP): 100 */
  nextHourlyInterestRate(params: { assets: string; isIsolated: 'TRUE' | 'FALSE' }) {
    return this.signed('GET', '/sapi/v1/margin/next-hourly-interest-rate', params);
  }

  /** GET /sapi/v1/margin/interestHistory — Get Interest History (USER_DATA). Weight(IP): 1 */
  interestHistory(params: MarginInterestHistoryParams = {}) {
    return this.signed('GET', '/sapi/v1/margin/interestHistory', params);
  }

  /** POST /sapi/v1/margin/borrow-repay — Margin account borrow/repay (USER_DATA). Weight(UID): 1500 */
  borrowRepay(params: MarginBorrowRepayParams) {
    return this.signed('POST', '/sapi/v1/margin/borrow-repay', params);
  }

  /** GET /sapi/v1/margin/borrow-repay — Query borrow/repay records in Margin account (USER_DATA). Weight(IP): 10 */
  borrowRepayRecords(params: MarginBorrowRepayRecordsParams) {
    return this.signed('GET', '/sapi/v1/margin/borrow-repay', params);
  }

  /** GET /sapi/v1/margin/interestRateHistory — Query Margin Interest Rate History (USER_DATA). Weight(IP): 1 */
  interestRateHistory(params: { asset: string; vipLevel?: number; startTime?: number; endTime?: number } & Recv) {
    return this.signed('GET', '/sapi/v1/margin/interestRateHistory', params);
  }

  /** GET /sapi/v1/margin/maxBorrowable — Query Max Borrow (USER_DATA). Weight(IP): 50 */
  maxBorrowable(params: { asset: string; isolatedSymbol?: string } & Recv) {
    return this.signed('GET', '/sapi/v1/margin/maxBorrowable', params);
  }

  // ─── Market data ───────────────────────────────────────────────────────────

  /** GET /sapi/v1/margin/crossMarginCollateralRatio — Cross margin collateral ratio (MARKET_DATA), API key. Weight(IP): 100 */
  crossMarginCollateralRatio() {
    return this.keyed('GET', '/sapi/v1/margin/crossMarginCollateralRatio');
  }

  /** GET /sapi/v1/margin/allPairs — Get All Cross Margin Pairs (MARKET_DATA), API key. Weight(IP): 1 */
  allPairs(params: { symbol?: string } = {}) {
    return this.keyed('GET', '/sapi/v1/margin/allPairs', params);
  }

  /** GET /sapi/v1/margin/isolated/allPairs — Get All Isolated Margin Symbol (MARKET_DATA); signed — the docs require timestamp. Weight(IP): 10 */
  isolatedAllPairs(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/isolated/allPairs', params);
  }

  /** GET /sapi/v1/margin/allAssets — Get All Margin Assets (MARKET_DATA), API key. Weight(IP): 1 */
  allAssets(params: { asset?: string } = {}) {
    return this.keyed('GET', '/sapi/v1/margin/allAssets', params);
  }

  /** GET /sapi/v1/margin/delist-schedule — Get Delist Schedule (MARKET_DATA); signed — the docs require timestamp. Weight(IP): 100 */
  delistSchedule(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/delist-schedule', params);
  }

  /** GET /sapi/v1/margin/limit-price-pairs — Get Limit Price Pairs (MARKET_DATA), API key. Weight(IP): 1 */
  limitPricePairs() {
    return this.keyed('GET', '/sapi/v1/margin/limit-price-pairs');
  }

  /** GET /sapi/v1/margin/list-schedule — Get list Schedule (MARKET_DATA); signed — the docs require timestamp. Weight(IP): 100 */
  listSchedule(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/list-schedule', params);
  }

  /** GET /sapi/v1/margin/risk-based-liquidation-ratio — Get Margin Asset Risk-Based Liquidation Ratio (MARKET_DATA), API key. Weight(IP): 1 */
  riskBasedLiquidationRatio() {
    return this.keyed('GET', '/sapi/v1/margin/risk-based-liquidation-ratio');
  }

  /** GET /sapi/v1/margin/restricted-asset — Get Margin Restricted Assets (MARKET_DATA), API key. Weight(IP): 1 */
  restrictedAssets() {
    return this.keyed('GET', '/sapi/v1/margin/restricted-asset');
  }

  /** GET /sapi/v1/margin/isolatedMarginTier — Query Isolated Margin Tier Data (USER_DATA). Weight(IP): 1 */
  isolatedMarginTier(params: { symbol: string; tier?: number } & Recv) {
    return this.signed('GET', '/sapi/v1/margin/isolatedMarginTier', params);
  }

  /** GET /sapi/v1/margin/leverageBracket — Query Liability Coin Leverage Bracket in Cross Margin Pro Mode (MARKET_DATA), API key. Weight(IP): 1 */
  leverageBracket() {
    return this.keyed('GET', '/sapi/v1/margin/leverageBracket');
  }

  /** GET /sapi/v1/margin/available-inventory — Query Margin Available Inventory (USER_DATA). Weight(UID): 50 */
  availableInventory(params: { type: 'MARGIN' | 'ISOLATED' }) {
    return this.signed('GET', '/sapi/v1/margin/available-inventory', params);
  }

  /** GET /sapi/v1/margin/priceIndex — Query Margin PriceIndex (MARKET_DATA), API key. Weight(IP): 10 */
  priceIndex(params: { symbol: string }) {
    return this.keyed('GET', '/sapi/v1/margin/priceIndex', params);
  }

  // ─── Trade ─────────────────────────────────────────────────────────────────

  /** POST /sapi/v1/margin/apiKey — Create Special Key(Low-Latency Trading) (TRADE). Weight(UID): 1 */
  createSpecialKey(params: MarginCreateSpecialKeyParams) {
    return this.signed('POST', '/sapi/v1/margin/apiKey', params);
  }

  /** DELETE /sapi/v1/margin/apiKey — Delete Special Key(Low-Latency Trading) (TRADE). Weight(UID): 1 */
  deleteSpecialKey(params: { /** the special key to delete (wins over apiName) */ apiKey?: string; apiName?: string; symbol?: string } & Recv = {}) {
    return this.signed('DELETE', '/sapi/v1/margin/apiKey', params);
  }

  /** PUT /sapi/v1/margin/apiKey/ip — Edit ip for Special Key(Low-Latency Trading) (TRADE). Weight(UID): 1 */
  editSpecialKeyIp(params: { /** the special key */ apiKey: string; ip: string; symbol?: string } & Recv) {
    return this.signed('PUT', '/sapi/v1/margin/apiKey/ip', params);
  }

  /** POST /sapi/v1/margin/exit-special-key-mode — Exit Special Key Mode (TRADE). Weight(UID): 10 */
  exitSpecialKeyMode(params: Recv = {}) {
    return this.signed('POST', '/sapi/v1/margin/exit-special-key-mode', params);
  }

  /** GET /sapi/v1/margin/forceLiquidationRec — Get Force Liquidation Record (USER_DATA). Weight(IP): 1 */
  forceLiquidationRecords(params: MarginForceLiquidationRecordsParams = {}) {
    return this.signed('GET', '/sapi/v1/margin/forceLiquidationRec', params);
  }

  /** GET /sapi/v1/margin/exchange-small-liability — Get Small Liability Exchange Coin List (USER_DATA). Weight(IP): 100 */
  smallLiabilityExchangeCoins(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/exchange-small-liability', params);
  }

  /** GET /sapi/v1/margin/exchange-small-liability-history — Get Small Liability Exchange History (USER_DATA). Weight(UID): 100 */
  smallLiabilityExchangeHistory(params: { current: number; size: number; startTime?: number; endTime?: number } & Recv) {
    return this.signed('GET', '/sapi/v1/margin/exchange-small-liability-history', params);
  }

  /** POST /sapi/v1/margin/liquidation-loan/repay — Liquidation Loan Repay (MARGIN). Weight(UID): 100 */
  liquidationLoanRepay(params: { asset: string; amount: string } & Recv) {
    return this.signed('POST', '/sapi/v1/margin/liquidation-loan/repay', params);
  }

  /** DELETE /sapi/v1/margin/openOrders — Margin Account Cancel all Open Orders on a Symbol (TRADE). Weight(IP): 1 */
  cancelOpenOrders(params: { symbol: string; isIsolated?: 'TRUE' | 'FALSE' } & Recv) {
    return this.signed('DELETE', '/sapi/v1/margin/openOrders', params);
  }

  /** DELETE /sapi/v1/margin/orderList — Margin Account Cancel OCO (TRADE). Weight(UID): 1 */
  cancelOrderList(params: MarginCancelOrderListParams) {
    return this.signed('DELETE', '/sapi/v1/margin/orderList', params);
  }

  /** DELETE /sapi/v1/margin/order — Margin Account Cancel Order (TRADE). Weight(IP): 10 */
  cancelOrder(params: MarginCancelOrderParams) {
    return this.signed('DELETE', '/sapi/v1/margin/order', params);
  }

  /** POST /sapi/v1/margin/order/oco — Margin Account New OCO (TRADE). Weight: 6(UID) or 1500(UID) when sideEffectType is MARGIN_BUY or AUTO_BORROW_REPAY */
  newOco(params: MarginNewOcoParams) {
    return this.signed('POST', '/sapi/v1/margin/order/oco', params);
  }

  /** POST /sapi/v1/margin/order — Margin Account New Order (TRADE). Weight: 6(UID) or 1500(UID) when sideEffectType is MARGIN_BUY or AUTO_BORROW_REPAY */
  newOrder(params: MarginNewOrderParams) {
    return this.signed('POST', '/sapi/v1/margin/order', params);
  }

  /** POST /sapi/v1/margin/order/oto — Margin Account New OTO (TRADE). Weight: 6(UID) or 1500(UID) when sideEffectType is MARGIN_BUY or AUTO_BORROW_REPAY */
  newOto(params: MarginNewOtoParams) {
    return this.signed('POST', '/sapi/v1/margin/order/oto', params);
  }

  /** POST /sapi/v1/margin/order/otoco — Margin Account New OTOCO (TRADE). Weight: 6(UID) or 1500(UID) when sideEffectType is MARGIN_BUY or AUTO_BORROW_REPAY */
  newOtoco(params: MarginNewOtocoParams) {
    return this.signed('POST', '/sapi/v1/margin/order/otoco', params);
  }

  /** POST /sapi/v1/margin/manual-liquidation — Margin Manual Liquidation (TRADE). Weight(UID): 3000 */
  manualLiquidation(params: { type: 'MARGIN' | 'ISOLATED'; symbol?: string } & Recv) {
    return this.signed('POST', '/sapi/v1/margin/manual-liquidation', params);
  }

  /** GET /sapi/v1/margin/rateLimit/order — Query Current Margin Order Count Usage (TRADE). Weight(IP): 20 */
  orderRateLimit(params: { isIsolated?: 'TRUE' | 'FALSE'; symbol?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/rateLimit/order', params);
  }

  /** GET /sapi/v1/margin/liquidation-loan — Query Liquidation Loan (USER_DATA). Weight(UID): 100 */
  liquidationLoan(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/liquidation-loan', params);
  }

  /** GET /sapi/v1/margin/liquidation-loan/repay-history — Query Liquidation Loan Repay History (USER_DATA). Weight(UID): 100 */
  liquidationLoanRepayHistory(params: { startTime?: number; endTime?: number; current?: number; size?: number } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/liquidation-loan/repay-history', params);
  }

  /** GET /sapi/v1/margin/allOrderList — Query Margin Account's all OCO (USER_DATA). Weight(IP): 200 */
  allOrderLists(params: MarginAllOrderListsParams = {}) {
    return this.signed('GET', '/sapi/v1/margin/allOrderList', params);
  }

  /** GET /sapi/v1/margin/allOrders — Query Margin Account's All Orders (USER_DATA). Weight(IP): 200 */
  allOrders(params: MarginAllOrdersParams) {
    return this.signed('GET', '/sapi/v1/margin/allOrders', params);
  }

  /** GET /sapi/v1/margin/orderList — Query Margin Account's OCO (USER_DATA). Weight(IP): 10 */
  getOrderList(params: { isIsolated?: 'TRUE' | 'FALSE'; symbol?: string; orderListId?: number; origClientOrderId?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/orderList', params);
  }

  /** GET /sapi/v1/margin/openOrderList — Query Margin Account's Open OCO (USER_DATA). Weight(IP): 10 */
  openOrderLists(params: { isIsolated?: 'TRUE' | 'FALSE'; symbol?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/openOrderList', params);
  }

  /** GET /sapi/v1/margin/openOrders — Query Margin Account's Open Orders (USER_DATA). Weight(IP): 10 */
  openOrders(params: { symbol?: string; isIsolated?: 'TRUE' | 'FALSE' } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/openOrders', params);
  }

  /** GET /sapi/v1/margin/oto/openOrderList — Query Margin Account's Open OTO/OTOCO Order Lists (USER_DATA). Weight(UID): 10 */
  openOtoOrderLists(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/oto/openOrderList', params);
  }

  /** GET /sapi/v1/margin/order — Query Margin Account's Order (USER_DATA). Weight(IP): 10 */
  getOrder(params: { symbol: string; isIsolated?: 'TRUE' | 'FALSE'; orderId?: number; origClientOrderId?: string } & Recv) {
    return this.signed('GET', '/sapi/v1/margin/order', params);
  }

  /** GET /sapi/v1/margin/myTrades — Query Margin Account's Trade List (USER_DATA). Weight(IP): 10 */
  myTrades(params: MarginMyTradesParams) {
    return this.signed('GET', '/sapi/v1/margin/myTrades', params);
  }

  /** GET /sapi/v1/margin/myPreventedMatches — Query Prevented Matches (USER_DATA). Weight(IP): 10 */
  myPreventedMatches(params: MarginMyPreventedMatchesParams) {
    return this.signed('GET', '/sapi/v1/margin/myPreventedMatches', params);
  }

  /** GET /sapi/v1/margin/apiKey — Query Special key(Low Latency Trading) (TRADE). Weight(UID): 1 */
  specialKey(params: { /** the special key */ apiKey: string; symbol?: string } & Recv) {
    return this.signed('GET', '/sapi/v1/margin/apiKey', params);
  }

  /** GET /sapi/v1/margin/api-key-list — Query Special key List(Low Latency Trading) (TRADE). Weight(UID): 1 */
  specialKeyList(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/margin/api-key-list', params);
  }

  /** POST /sapi/v1/margin/exchange-small-liability — Small Liability Exchange (MARGIN). Weight(UID): 3000 */
  smallLiabilityExchange(params: { assetNames: string } & Recv) {
    return this.signed('POST', '/sapi/v1/margin/exchange-small-liability', params);
  }

  // ─── Transfer ──────────────────────────────────────────────────────────────

  /** GET /sapi/v1/margin/transfer — Get Cross Margin Transfer History (USER_DATA). Weight(IP): 1 */
  transferHistory(params: MarginTransferHistoryParams = {}) {
    return this.signed('GET', '/sapi/v1/margin/transfer', params);
  }

  /** GET /sapi/v1/margin/maxTransferable — Query Max Transfer-Out Amount (USER_DATA). Weight(IP): 50 */
  maxTransferable(params: { asset: string; isolatedSymbol?: string } & Recv) {
    return this.signed('GET', '/sapi/v1/margin/maxTransferable', params);
  }

  // ─── User data stream ──────────────────────────────────────────────────────

  /** DELETE /sapi/v1/margin/listen-key — Close User Data Stream (USER_STREAM), API key. Weight(UID): 3000 */
  closeListenKeyV1() {
    return this.keyed('DELETE', '/sapi/v1/margin/listen-key');
  }

  /** DELETE /sapi/v2/margin/listen-key — Close User Data Stream V2 (USER_STREAM), API key. Weight(IP): 1 */
  closeListenKey() {
    return this.keyed('DELETE', '/sapi/v2/margin/listen-key');
  }

  /** PUT /sapi/v1/margin/listen-key — Keepalive User Data Stream (USER_STREAM), API key. Weight(UID): 1 */
  keepaliveListenKeyV1(params: { listenKey: string }) {
    return this.keyed('PUT', '/sapi/v1/margin/listen-key', params);
  }

  /** PUT /sapi/v2/margin/listen-key — Keepalive User Data Stream V2 (USER_STREAM), API key. Weight(IP): 1 */
  keepaliveListenKey() {
    return this.keyed('PUT', '/sapi/v2/margin/listen-key');
  }

  /** POST /sapi/v1/margin/listen-key — Start User Data Stream (USER_STREAM), API key. Weight(UID): 1 */
  createListenKeyV1() {
    return this.keyed('POST', '/sapi/v1/margin/listen-key');
  }

  /** POST /sapi/v2/margin/listen-key — Start User Data Stream V2 (USER_STREAM), API key. Weight(IP): 1 */
  createListenKey() {
    return this.keyed('POST', '/sapi/v2/margin/listen-key');
  }

  /** POST /sapi/v1/userListenToken — Create a margin listenToken for the WebSocket API user data stream (USER_STREAM). Weight(UID): 1 */
  createListenToken(params: { symbol?: string; isIsolated?: boolean; validity?: number } & Recv = {}) {
    return this.signed('POST', '/sapi/v1/userListenToken', params);
  }
}

// ─── WebSocket ───────────────────────────────────────────────────────────────

/** Margin user data stream (v2 listenKey, cross + isolated events): wss://fstream.binance.com/private/ws/<listenKey>. */
export function marginUserStreamUrl(listenKey: string): string {
  return `wss://fstream.binance.com/private/ws/${listenKey}`;
}

/** Margin risk data stream (legacy v1 listenKey; MARGIN_LEVEL_STATUS_CHANGE, USER_LIABILITY_CHANGE): wss://margin-stream.binance.com/ws/<listenKey>. */
export function marginRiskStreamUrl(listenKey: string): string {
  return `wss://margin-stream.binance.com/ws/${listenKey}`;
}

/** Spot WebSocket API request that subscribes a margin listenToken (no signature; weight 2). */
export function buildMarginListenTokenSubscribe(listenToken: string, id: string = randomUUID()) {
  return { id, method: 'userDataStream.subscribe.listenToken', params: { listenToken } };
}
