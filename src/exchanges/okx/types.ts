/**
 * OKX V5 request/response shapes. Field names are OKX's own (already camelCase), so request objects are sent as-is.
 * Every numeric value is a decimal string, exactly as OKX sends it.
 * Response types list the fields callers rely on; OKX returns more — they pass through untouched.
 */
import type { OKX_ALGO_ORD_TYPES, OKX_ORD_TYPES, OKX_STP_MODES, OKX_TRIGGER_PX_TYPES } from './constants';

export type OkxInstType = 'SPOT' | 'MARGIN' | 'SWAP' | 'FUTURES' | 'OPTION' | 'EVENTS';
export type OkxTdMode = 'cross' | 'isolated' | 'cash' | 'spot_isolated';
export type OkxMgnMode = 'cross' | 'isolated';
export type OkxSide = 'buy' | 'sell';
/** long/short in long_short_mode, net in net_mode. */
export type OkxPosSide = 'long' | 'short' | 'net';
export type OkxPosMode = 'long_short_mode' | 'net_mode';
export type OkxOrdType = (typeof OKX_ORD_TYPES)[number];
export type OkxAlgoOrdType = (typeof OKX_ALGO_ORD_TYPES)[number];
export type OkxTriggerPxType = (typeof OKX_TRIGGER_PX_TYPES)[number];
export type OkxStpMode = (typeof OKX_STP_MODES)[number];
/** Terminal: filled / canceled / mmp_canceled. IOC/market orders end "canceled" after a partial fill — read accFillSz. */
export type OkxOrderState = 'live' | 'partially_filled' | 'filled' | 'canceled' | 'mmp_canceled';
/** Candle bar. ≥ 6H bars without `utc` are aligned to UTC+8; prefer the `…utc` variants. */
export type OkxBar = string;

/** Loose param bag for endpoints whose params are passed through untouched. */
export type OkxParams = Record<string, string | number | boolean | undefined | null>;

export interface OkxEnvelope<T> {
  code: string;
  msg: string;
  data: T;
}

// ─── market / public ─────────────────────────────────────────────────

/**
 * Instrument (GET /api/v5/public/instruments).
 * ⚠ FUTURES/SWAP/OPTION sizes (sz, pos, accFillSz) are CONTRACTS. 1 contract = ctVal × ctMult of ctValCcy.
 * Convert with coinToContracts / contractsToCoin (decimal math, floored to lotSz).
 */
export interface OkxInstrument {
  instType: string;
  instId: string;
  /** Integer code used by WebSocket trading ops (instIdCode). */
  instIdCode?: number;
  instFamily: string;
  uly: string;
  baseCcy?: string;
  quoteCcy?: string;
  settleCcy: string;
  ctVal: string;
  ctMult: string;
  ctValCcy: string;
  ctType: string;
  lotSz: string;
  minSz: string;
  tickSz: string;
  lever: string;
  maxMktSz: string;
  maxLmtSz: string;
  maxMktAmt?: string;
  maxLmtAmt?: string;
  maxStopSz?: string;
  maxTriggerSz?: string;
  maxTwapSz?: string;
  maxIcebergSz?: string;
  state: string;
  groupId?: string;
  listTime?: string;
  expTime?: string;
  ruleType?: string;
  tradeQuoteCcyList?: string[];
}

export interface OkxTicker {
  instType: string;
  instId: string;
  last: string;
  lastSz: string;
  askPx: string;
  askSz: string;
  bidPx: string;
  bidSz: string;
  open24h: string;
  high24h: string;
  low24h: string;
  volCcy24h: string;
  vol24h: string;
  sodUtc0?: string;
  sodUtc8?: string;
  ts: string;
}

/** Each level = [price, size (contracts for derivatives), deprecated "0", order count]. */
export interface OkxOrderBook {
  asks: string[][];
  bids: string[][];
  ts: string;
  seqId?: number;
}

/** [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm] — newest first; confirm "0" = still forming. */
export type OkxCandle = string[];

export interface OkxCandleParams {
  instId: string;
  bar?: OkxBar;
  /** Records EARLIER than this ts (paginate backwards). */
  after?: string | number;
  /** Records NEWER than this ts. */
  before?: string | number;
  limit?: number;
  /** Equity perpetuals only: `forward`. */
  adjust?: string;
}

export interface OkxFundingRate {
  instId: string;
  instType: string;
  fundingRate: string;
  nextFundingRate?: string;
  fundingTime: string;
  nextFundingTime: string;
  [k: string]: unknown;
}

/** Position tier (GET /api/v5/public/position-tiers). maxSz is in contracts. */
export interface OkxPositionTier {
  instFamily: string;
  uly: string;
  tier: string;
  minSz: string;
  maxSz: string;
  mmr: string;
  imr: string;
  maxLever: string;
  [k: string]: unknown;
}

// ─── trade ───────────────────────────────────────────────────────────

/** Attached TP/SL or trailing stop on a regular order (attachAlgoOrds[]). */
export interface OkxAttachAlgoOrd {
  attachAlgoClOrdId?: string;
  tpTriggerPx?: string;
  tpTriggerRatio?: string;
  tpOrdPx?: string;
  tpOrdKind?: 'condition' | 'limit';
  slTriggerPx?: string;
  slTriggerRatio?: string;
  slOrdPx?: string;
  tpTriggerPxType?: OkxTriggerPxType;
  slTriggerPxType?: OkxTriggerPxType;
  sz?: string;
  amendPxOnTriggerType?: '0' | '1';
  callbackRatio?: string;
  callbackSpread?: string;
  activePx?: string;
}

/** POST /api/v5/trade/order (also each element of batch-orders). */
export interface OkxPlaceOrderRequest {
  instId: string;
  tdMode: OkxTdMode;
  side: OkxSide;
  ordType: OkxOrdType;
  /** SPOT/MARGIN: base (or per tgtCcy); FUTURES/SWAP/OPTION: contracts. */
  sz: string;
  px?: string;
  /** Required in long_short_mode for FUTURES/SWAP. Never send for SPOT/MARGIN. */
  posSide?: OkxPosSide;
  ccy?: string;
  /** 1-32 alphanumerics. */
  clOrdId?: string;
  /** 1-16 alphanumerics. */
  tag?: string;
  reduceOnly?: boolean;
  /** SPOT market orders: base_ccy | quote_ccy. */
  tgtCcy?: 'base_ccy' | 'quote_ccy';
  banAmend?: boolean;
  /** "1" lets the server clamp px into the price limit instead of rejecting (51006). */
  pxAmendType?: '0' | '1';
  tradeQuoteCcy?: string;
  /** SPOT/margin market orders: max slippage 0 – 0.05. */
  slippagePct?: string;
  stpMode?: OkxStpMode;
  pxUsd?: string;
  pxVol?: string;
  rpiTakerAccess?: boolean;
  rpiPxRound?: boolean;
  /** EVENTS only (required there): yes | no. */
  outcome?: 'yes' | 'no';
  /** EVENTS non-post-only orders: "1" (documented on batch-orders / WS order). */
  speedBump?: string;
  attachAlgoOrds?: OkxAttachAlgoOrd[];
  [k: string]: unknown;
}

/** Order ack (not a fill confirmation). */
export interface OkxOrderAck {
  ordId: string;
  clOrdId: string;
  tag: string;
  ts: string;
  sCode: string;
  sMsg: string;
  subCode?: string;
}

export interface OkxCancelOrderRequest {
  instId: string;
  ordId?: string;
  clOrdId?: string;
}

export interface OkxAmendOrderRequest {
  instId: string;
  ordId?: string;
  clOrdId?: string;
  cxlOnFail?: boolean;
  reqId?: string;
  /** New TOTAL size (not the remaining part). */
  newSz?: string;
  newPx?: string;
  newPxUsd?: string;
  newPxVol?: string;
  pxAmendType?: '0' | '1';
  attachAlgoOrds?: Record<string, unknown>[];
  rpiTakerAccess?: boolean;
  rpiPxRound?: boolean;
  /** EVENTS non-post-only orders: "1". */
  speedBump?: string;
  [k: string]: unknown;
}

export interface OkxClosePositionRequest {
  instId: string;
  mgnMode: OkxMgnMode;
  /** Required in long_short_mode. */
  posSide?: OkxPosSide;
  ccy?: string;
  /** Cancel pending close orders first. */
  autoCxl?: boolean;
  clOrdId?: string;
  tag?: string;
}

export interface OkxOrder {
  instType: string;
  instId: string;
  ordId: string;
  clOrdId: string;
  tag: string;
  px: string;
  sz: string;
  ordType: string;
  side: OkxSide;
  posSide: OkxPosSide;
  tdMode: string;
  accFillSz: string;
  avgPx: string;
  fillPx: string;
  fillSz: string;
  state: OkxOrderState;
  lever: string;
  fee: string;
  feeCcy: string;
  pnl: string;
  category: string;
  reduceOnly: string;
  cancelSource: string;
  uTime: string;
  cTime: string;
  [k: string]: unknown;
}

export interface OkxOrderListParams {
  instType?: OkxInstType;
  instFamily?: string;
  instId?: string;
  ordType?: string;
  state?: string;
  category?: string;
  after?: string;
  before?: string;
  begin?: string | number;
  end?: string | number;
  limit?: number;
}

export interface OkxFillsParams {
  instType?: OkxInstType;
  instFamily?: string;
  instId?: string;
  ordId?: string;
  subType?: string;
  after?: string;
  before?: string;
  begin?: string | number;
  end?: string | number;
  limit?: number;
}

export interface OkxFill {
  instId: string;
  tradeId: string;
  ordId: string;
  clOrdId: string;
  billId: string;
  fillPx: string;
  fillSz: string;
  side: OkxSide;
  posSide: OkxPosSide;
  execType: string;
  fee: string;
  feeCcy: string;
  ts: string;
  [k: string]: unknown;
}

// ─── algo ────────────────────────────────────────────────────────────

/** POST /api/v5/trade/order-algo. Which fields apply depends on ordType (see docs / CLI `algo place --help`). */
export interface OkxPlaceAlgoOrderRequest {
  instId: string;
  tdMode: OkxTdMode;
  side: OkxSide;
  ordType: OkxAlgoOrdType;
  sz?: string;
  posSide?: OkxPosSide;
  ccy?: string;
  tag?: string;
  tgtCcy?: 'base_ccy' | 'quote_ccy';
  algoClOrdId?: string;
  /** conditional/oco on FUTURES/SWAP: "1" closes the whole position (instead of sz). */
  closeFraction?: string;
  tradeQuoteCcy?: string;
  reduceOnly?: boolean;
  // conditional / oco
  tpTriggerPx?: string;
  tpTriggerPxType?: OkxTriggerPxType;
  tpOrdPx?: string;
  tpOrdKind?: 'condition' | 'limit';
  slTriggerPx?: string;
  slTriggerPxType?: OkxTriggerPxType;
  slOrdPx?: string;
  cxlOnClosePos?: boolean;
  // chase
  chaseType?: 'distance' | 'ratio';
  chaseVal?: string;
  maxChaseType?: 'distance' | 'ratio';
  maxChaseVal?: string;
  // trigger
  triggerPx?: string;
  orderPx?: string;
  triggerPxType?: OkxTriggerPxType;
  advanceOrdType?: 'fok' | 'ioc' | 'chase' | '';
  advChaseParams?: Record<string, unknown>[];
  attachAlgoOrds?: OkxAttachAlgoOrd[];
  // move_order_stop (trailing)
  callbackRatio?: string;
  callbackSpread?: string;
  activePx?: string;
  // twap / smart_iceberg
  pxVar?: string;
  pxSpread?: string;
  szLimit?: string;
  pxLimit?: string;
  timeInterval?: string;
  lmtOrderNumber?: string;
  aggressiveness?: 'radical' | 'mid' | 'conservative';
  triggerParams?: Record<string, unknown>[];
  [k: string]: unknown;
}

export interface OkxCancelAlgoRequest {
  instId: string;
  algoId?: string;
  algoClOrdId?: string;
}

export interface OkxAmendAlgoRequest {
  instId: string;
  algoId?: string;
  algoClOrdId?: string;
  cxlOnFail?: boolean;
  reqId?: string;
  newSz?: string;
  newTpTriggerPx?: string;
  newTpOrdPx?: string;
  newSlTriggerPx?: string;
  newSlOrdPx?: string;
  newTpTriggerPxType?: OkxTriggerPxType;
  newSlTriggerPxType?: OkxTriggerPxType;
  newTriggerPx?: string;
  newOrdPx?: string;
  newTriggerPxType?: OkxTriggerPxType;
  attachAlgoOrds?: Record<string, unknown>[];
  advChaseParams?: Record<string, unknown>[];
  [k: string]: unknown;
}

export interface OkxAlgoListParams {
  ordType: string;
  algoId?: string;
  state?: string;
  instType?: OkxInstType;
  instId?: string;
  after?: string;
  before?: string;
  limit?: number;
}

// ─── account ─────────────────────────────────────────────────────────

/** GET /api/v5/account/config — also carries the calling key's permissions (perm) and bound IPs (ip). */
export interface OkxAccountConfig {
  uid: string;
  mainUid: string;
  /** "1" Spot / "2" Futures / "3" Multi-currency margin / "4" Portfolio margin. */
  acctLv: string;
  posMode: OkxPosMode;
  /** read_only, trade, withdraw (comma separated). */
  perm: string;
  /** Bound IPs; "" = none (trade keys without IP expire after 14 idle days). */
  ip: string;
  label: string;
  level: string;
  autoLoan: boolean;
  /** "0" main / "1" sub-account … */
  type: string;
  [k: string]: unknown;
}

export interface OkxPosition {
  instType: string;
  instId: string;
  mgnMode: OkxMgnMode;
  posId: string;
  posSide: OkxPosSide;
  /** Contracts. Always positive in long_short_mode; negative = short in net_mode. */
  pos: string;
  availPos: string;
  avgPx: string;
  upl: string;
  uplLastPx: string;
  markPx: string;
  liqPx: string;
  lever: string;
  notionalUsd: string;
  margin: string;
  mgnRatio: string;
  imr: string;
  mmr: string;
  fee: string;
  fundingFee: string;
  realizedPnl: string;
  adl: string;
  ccy: string;
  cTime: string;
  uTime: string;
  [k: string]: unknown;
}

export interface OkxLeverageInfo {
  instId: string;
  mgnMode: OkxMgnMode;
  posSide: OkxPosSide;
  lever: string;
  ccy: string;
}

export interface OkxSetLeverageRequest {
  lever: string;
  mgnMode: OkxMgnMode;
  instId?: string;
  ccy?: string;
  /** Only for isolated margin in long_short_mode (FUTURES/SWAP). */
  posSide?: OkxPosSide;
}

export interface OkxBalanceDetail {
  ccy: string;
  eq: string;
  cashBal: string;
  availEq: string;
  availBal: string;
  frozenBal: string;
  upl: string;
  eqUsd: string;
  imr: string;
  mmr: string;
  mgnRatio: string;
  [k: string]: unknown;
}

export interface OkxBalance {
  totalEq: string;
  adjEq: string;
  imr: string;
  mmr: string;
  upl: string;
  uTime: string;
  details: OkxBalanceDetail[];
  [k: string]: unknown;
}

export interface OkxFeeGroup {
  groupId: string;
  /** Negative = fee charged, positive = rebate (fraction: -0.0005 = 0.05%). */
  taker: string;
  maker: string;
}

export interface OkxTradeFee {
  instType: string;
  level: string;
  feeGroup: OkxFeeGroup[];
  takerU: string;
  makerU: string;
  taker: string;
  maker: string;
  [k: string]: unknown;
}

export interface OkxMaxSize {
  instId: string;
  ccy: string;
  maxBuy: string;
  maxSell: string;
}

export interface OkxBillsParams {
  instType?: OkxInstType;
  instId?: string;
  ccy?: string;
  mgnMode?: OkxMgnMode;
  ctType?: 'linear' | 'inverse';
  type?: string;
  subType?: string;
  after?: string;
  before?: string;
  begin?: string | number;
  end?: string | number;
  limit?: number;
}

// ─── funding ─────────────────────────────────────────────────────────

/** POST /api/v5/asset/transfer. from/to: "6" funding, "18" trading. */
export interface OkxTransferRequest {
  ccy: string;
  amt: string;
  from: string;
  to: string;
  /** 0 within account (default), 1 master→sub, 2 sub→master (master key), 3 sub→master (sub key), 4 sub→sub (sub key). */
  type?: '0' | '1' | '2' | '3' | '4';
  subAcct?: string;
  loanTrans?: boolean;
  omitPosRisk?: string;
  clientId?: string;
}

/** POST /api/v5/asset/withdrawal. dest "3" internal, "4" on-chain. */
export interface OkxWithdrawalRequest {
  ccy: string;
  amt: string;
  dest: '3' | '4';
  toAddr: string;
  toAddrType?: '1' | '2';
  chain?: string;
  areaCode?: string;
  rcvrInfo?: Record<string, string>;
  clientId?: string;
}

/** POST /api/v5/asset/subaccount/transfer (master key moves funds between two sub-accounts). */
export interface OkxSubAccountTransferRequest {
  ccy: string;
  amt: string;
  from: string;
  to: string;
  fromSubAccount: string;
  toSubAccount: string;
  loanTrans?: boolean;
  omitPosRisk?: string;
}

// ─── websocket ───────────────────────────────────────────────────────

export interface OkxWsArg {
  channel: string;
  instType?: string;
  instFamily?: string;
  instId?: string;
  ccy?: string;
  algoId?: string;
  extraParams?: string;
  [k: string]: unknown;
}

export interface OkxWsMessage {
  id?: string;
  op: string;
  args: unknown[];
  expTime?: string;
}

// ─── account: MMP / move positions ───────────────────────────────────

/** POST /api/v5/account/move-positions (block-trade based move between master and sub-accounts; "0" = master). */
export interface OkxMovePositionsRequest {
  fromAcct: string;
  toAcct: string;
  legs: Array<{
    from: { posId: string; sz: string; side: OkxSide };
    to?: { tdMode?: 'cross' | 'isolated'; posSide?: OkxPosSide; ccy?: string };
  }>;
  /** Required: 1-32 alphanumerics. */
  clientId: string;
}

// ─── trading bots (/api/v5/tradingBot) ───────────────────────────────

/** triggerParams element shared by grid / DCA / iceberg (start/stop by instant, price or RSI). */
export interface OkxBotTriggerParam {
  triggerAction: 'start' | 'stop';
  triggerStrategy: 'instant' | 'price' | 'rsi';
  delaySeconds?: string;
  timeframe?: string;
  thold?: string;
  triggerCond?: 'cross_up' | 'cross_down' | 'above' | 'below' | 'cross';
  timePeriod?: string;
  triggerPx?: string;
  stopType?: '1' | '2';
  [k: string]: unknown;
}

/** POST /api/v5/tradingBot/grid/order-algo. Spot grid: quoteSz|baseSz. Contract grid: sz (USDT margin), direction, lever. */
export interface OkxGridOrderRequest {
  instId: string;
  algoOrdType: 'grid' | 'contract_grid';
  maxPx: string;
  minPx: string;
  gridNum: string;
  runType?: '1' | '2';
  tpTriggerPx?: string;
  slTriggerPx?: string;
  algoClOrdId?: string;
  tag?: string;
  profitSharingRatio?: string;
  triggerParams?: OkxBotTriggerParam[];
  // spot grid
  quoteSz?: string;
  baseSz?: string;
  tradeQuoteCcy?: string;
  // contract grid
  sz?: string;
  direction?: 'long' | 'short' | 'neutral';
  lever?: string;
  basePos?: boolean;
  tpRatio?: string;
  slRatio?: string;
  [k: string]: unknown;
}

/** POST /api/v5/tradingBot/dca/create. */
export interface OkxDcaOrderRequest {
  instId: string;
  algoOrdType: 'spot_dca' | 'contract_dca';
  initOrdAmt: string;
  maxSafetyOrds: string;
  tpPct: string;
  /** Required by the docs (contract_dca only in practice). */
  lever: string;
  triggerParams: OkxBotTriggerParam[];
  allowReinvest?: string;
  safetyOrdAmt?: string;
  pxSteps?: string;
  pxStepsMult?: string;
  volMult?: string;
  slPct?: string;
  slMode?: 'limit' | 'market';
  direction?: 'long' | 'short';
  profitSharingRatio?: string;
  trackingMode?: 'sync' | 'async';
  tag?: string;
  algoClOrdId?: string;
  tradeQuoteCcy?: string;
  [k: string]: unknown;
}

/** POST /api/v5/tradingBot/signal/order-algo. */
export interface OkxSignalBotRequest {
  signalChanId: string;
  lever: string;
  investAmt: string;
  /** 1 limit, 2 market, 9 TradingView signal. */
  subOrdType: '1' | '2' | '9';
  includeAll?: boolean;
  /** The parameter table says comma-separated string; the request example sends an array. Both shapes are passed through. */
  instIds?: string[] | string;
  ratio?: string;
  entrySettingParam?: Record<string, unknown>;
  exitSettingParam?: Record<string, unknown>;
  [k: string]: unknown;
}

/** POST /api/v5/tradingBot/recurring/order-algo. */
export interface OkxRecurringBuyRequest {
  stgyName: string;
  recurringList: Array<{ ccy: string; ratio: string; minPx?: string; maxPx?: string }>;
  period: 'monthly' | 'weekly' | 'daily' | 'hourly';
  recurringDay?: string;
  recurringHour?: string;
  recurringTime: string;
  timeZone: string;
  amt: string;
  investmentCcy: string;
  tdMode: 'cross' | 'cash';
  algoClOrdId?: string;
  tag?: string;
  tradeQuoteCcy?: string;
  source?: string[];
  recurringTimeType?: '1' | '2';
  [k: string]: unknown;
}

// ─── block trading (/api/v5/rfq) ─────────────────────────────────────

export interface OkxRfqLeg {
  instId: string;
  sz: string;
  side: OkxSide;
  tdMode?: OkxTdMode;
  ccy?: string;
  lmtPx?: string;
  posSide?: OkxPosSide;
  tgtCcy?: 'base_ccy' | 'quote_ccy';
  tradeQuoteCcy?: string;
  [k: string]: unknown;
}

/** POST /api/v5/rfq/create-rfq (taker). */
export interface OkxCreateRfqRequest {
  counterparties: string[];
  legs: OkxRfqLeg[];
  anonymous?: boolean;
  clRfqId?: string;
  tag?: string;
  allowPartialExecution?: boolean;
  acctAlloc?: Array<{ acct: string; legs: Array<Record<string, unknown>> }>;
  [k: string]: unknown;
}

/** POST /api/v5/rfq/create-quote (maker). */
export interface OkxCreateQuoteRequest {
  rfqId: string;
  quoteSide: OkxSide;
  legs: Array<OkxRfqLeg & { px: string }>;
  clQuoteId?: string;
  tag?: string;
  anonymous?: boolean;
  expiresIn?: string;
  [k: string]: unknown;
}

// ─── spread trading (/api/v5/sprd) ───────────────────────────────────

/** POST /api/v5/sprd/order. sz: USD for inverse spreads, base currency for linear/hybrid. */
export interface OkxSpreadOrderRequest {
  sprdId: string;
  side: OkxSide;
  ordType: 'market' | 'limit' | 'post_only' | 'ioc';
  sz: string;
  px?: string;
  clOrdId?: string;
  tag?: string;
  [k: string]: unknown;
}

export interface OkxSpreadAmendRequest {
  ordId?: string;
  clOrdId?: string;
  reqId?: string;
  newSz?: string;
  newPx?: string;
  [k: string]: unknown;
}
