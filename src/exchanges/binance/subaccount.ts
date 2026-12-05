import { BinanceRestBase, type BinanceClientOptions, type BinanceCredentials } from './base';

/**
 * Binance Sub-account API (`/sapi`, production only). https://developers.binance.com/docs/sub_account
 *
 * "For Master Account" endpoints need the master account's API key; "For Sub-account" endpoints the sub's.
 * futuresType: 1 = USDⓈ-M, 2 = COIN-M.
 */

type Recv = { recvWindow?: number };
type Range = { startTime?: number; endTime?: number };
type FuturesType = 1 | 2;

export class BinanceSubAccountClient extends BinanceRestBase {
  protected override readonly sapiOnly = true;

  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions = {}) {
    super(creds, opts, (h) => h.spotRest, '/api/v3/time');
  }

  // ─── Account management ────────────────────────────────────────────────

  /** GET /sapi/v1/sub-account/list — weight 1 */
  list(params: { email?: string; isFreeze?: 'true' | 'false'; page?: number; limit?: number } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/sub-account/list', params);
  }

  /** POST /sapi/v1/sub-account/virtualSubAccount — creates a virtual-email sub-account. Weight 1. */
  createVirtual(params: { subAccountString: string } & Recv) {
    return this.signed('POST', '/sapi/v1/sub-account/virtualSubAccount', params);
  }

  /** GET /sapi/v1/sub-account/status — margin/futures enablement per sub. Weight 10. */
  status(params: { email?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/sub-account/status', params);
  }

  /** POST /sapi/v1/sub-account/futures/enable — weight 1 */
  enableFutures(params: { email: string } & Recv) {
    return this.signed('POST', '/sapi/v1/sub-account/futures/enable', params);
  }

  /** GET /sapi/v1/sub-account/transaction-statistics — weight 60 */
  transactionStatistics(params: { email?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/sub-account/transaction-statistics', params);
  }

  // ─── Balances ──────────────────────────────────────────────────────────

  /** GET /sapi/v3/sub-account/assets — weight 60 */
  assets(params: { email: string } & Recv) {
    return this.signed('GET', '/sapi/v3/sub-account/assets', params);
  }

  /** GET /sapi/v4/sub-account/assets — weight 60 */
  assetsV4(params: { email: string } & Recv) {
    return this.signed('GET', '/sapi/v4/sub-account/assets', params);
  }

  /** GET /sapi/v1/sub-account/spotSummary — BTC value of every sub's spot assets. Weight 1. */
  spotSummary(params: { email?: string; page?: number; size?: number } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/sub-account/spotSummary', params);
  }

  /** GET /sapi/v2/sub-account/futures/account — weight 1 */
  futuresAccount(params: { email: string; futuresType: FuturesType } & Recv) {
    return this.signed('GET', '/sapi/v2/sub-account/futures/account', params);
  }

  /** GET /sapi/v1/sub-account/futures/account — USDⓈ-M only (older). Weight 10. */
  futuresAccountV1(params: { email: string } & Recv) {
    return this.signed('GET', '/sapi/v1/sub-account/futures/account', params);
  }

  /** GET /sapi/v2/sub-account/futures/accountSummary — weight 10 */
  futuresAccountSummary(params: { futuresType: FuturesType; page?: number; limit?: number } & Recv) {
    return this.signed('GET', '/sapi/v2/sub-account/futures/accountSummary', params);
  }

  /** GET /sapi/v1/sub-account/futures/accountSummary — USDⓈ-M only (older). Weight 1. */
  futuresAccountSummaryV1(params: { page: number; limit: number } & Recv) {
    return this.signed('GET', '/sapi/v1/sub-account/futures/accountSummary', params);
  }

  /** GET /sapi/v2/sub-account/futures/positionRisk — weight 1 */
  futuresPositionRisk(params: { email: string; futuresType: FuturesType } & Recv) {
    return this.signed('GET', '/sapi/v2/sub-account/futures/positionRisk', params);
  }

  /** GET /sapi/v1/sub-account/futures/positionRisk — USDⓈ-M only (older). Weight 10. */
  futuresPositionRiskV1(params: { email: string } & Recv) {
    return this.signed('GET', '/sapi/v1/sub-account/futures/positionRisk', params);
  }

  // ─── Deposits ──────────────────────────────────────────────────────────

  /** GET /sapi/v1/capital/deposit/subAddress — weight 1 */
  depositAddress(params: { email: string; coin: string; network?: string; amount?: string } & Recv) {
    return this.signed('GET', '/sapi/v1/capital/deposit/subAddress', params);
  }

  /** GET /sapi/v1/capital/deposit/subHisrec — weight 1 */
  depositHistory(params: { email: string; includeSource?: boolean; coin?: string; status?: number; limit?: number; offset?: number; txId?: string } & Range & Recv) {
    return this.signed('GET', '/sapi/v1/capital/deposit/subHisrec', params);
  }

  // ─── Transfers ─────────────────────────────────────────────────────────

  /** POST /sapi/v1/sub-account/universalTransfer — master ↔ sub / sub ↔ sub across account types. Weight 1. */
  universalTransfer(params: { fromEmail?: string; toEmail?: string; fromAccountType: string; toAccountType: string; clientTranId?: string; symbol?: string; asset: string; amount: string } & Recv) {
    return this.signed('POST', '/sapi/v1/sub-account/universalTransfer', params);
  }

  /** GET /sapi/v1/sub-account/universalTransfer — weight 1 */
  universalTransferHistory(params: { fromEmail?: string; toEmail?: string; clientTranId?: string; page?: number; limit?: number } & Range & Recv = {}) {
    return this.signed('GET', '/sapi/v1/sub-account/universalTransfer', params);
  }

  /** POST /sapi/v1/sub-account/futures/transfer — within a sub: 1 spot→UM, 2 UM→spot, 3 spot→CM, 4 CM→spot. Weight 1. */
  futuresTransfer(params: { email: string; asset: string; amount: string; type: 1 | 2 | 3 | 4 } & Recv) {
    return this.signed('POST', '/sapi/v1/sub-account/futures/transfer', params);
  }

  /** POST /sapi/v1/sub-account/futures/internalTransfer — futures wallet of one account to another's. Weight 1. */
  futuresInternalTransfer(params: { fromEmail: string; toEmail: string; futuresType: FuturesType; asset: string; amount: string } & Recv) {
    return this.signed('POST', '/sapi/v1/sub-account/futures/internalTransfer', params);
  }

  /** GET /sapi/v1/sub-account/futures/internalTransfer — weight 1 */
  futuresInternalTransferHistory(params: { email: string; futuresType: FuturesType; page?: number; limit?: number } & Range & Recv) {
    return this.signed('GET', '/sapi/v1/sub-account/futures/internalTransfer', params);
  }

  /** GET /sapi/v1/sub-account/sub/transfer/history — spot transfer history (master). Weight 1. */
  spotTransferHistory(params: { fromEmail?: string; toEmail?: string; page?: number; limit?: number } & Range & Recv = {}) {
    return this.signed('GET', '/sapi/v1/sub-account/sub/transfer/history', params);
  }

  /** POST /sapi/v1/sub-account/transfer/subToMaster — (sub-account key). Weight 1. */
  transferToMaster(params: { asset: string; amount: string } & Recv) {
    return this.signed('POST', '/sapi/v1/sub-account/transfer/subToMaster', params);
  }

  /** POST /sapi/v1/sub-account/transfer/subToSub — (sub-account key). Weight 1. */
  transferToSub(params: { toEmail: string; asset: string; amount: string } & Recv) {
    return this.signed('POST', '/sapi/v1/sub-account/transfer/subToSub', params);
  }

  /** GET /sapi/v1/sub-account/transfer/subUserHistory — (sub-account key) type 1 in, 2 out. Weight 1. */
  subTransferHistory(params: { asset?: string; type?: 1 | 2; limit?: number; returnFailHistory?: boolean } & Range & Recv = {}) {
    return this.signed('GET', '/sapi/v1/sub-account/transfer/subUserHistory', params);
  }

  /**
   * POST /sapi/v1/sub-account/futures/move-position — move UM/OPTION positions between accounts (max 10). Weight 1.
   * `orderArgs` is sent as indexed fields (`orderArgs[0].symbol=…&orderArgs[0].quantity=…&orderArgs[0].positionSide=…`),
   * the encoding the docs specify for this endpoint.
   */
  movePosition(params: MovePositionParams) {
    return this.signed('POST', '/sapi/v1/sub-account/futures/move-position', movePositionParams(params));
  }

  /** GET /sapi/v1/sub-account/futures/move-position — weight 1 */
  movePositionHistory(params: { symbol: string; page: number; rows: number; productType?: 'UM' | 'OPTION' } & Range & Recv) {
    return this.signed('GET', '/sapi/v1/sub-account/futures/move-position', params);
  }

  /** POST /sapi/v1/sub-account/eoptions/enable — enable European options for a sub-account. Weight 1. */
  enableOptions(params: { email: string } & Recv) {
    return this.signed('POST', '/sapi/v1/sub-account/eoptions/enable', params);
  }

  // ─── Margin (master) ───────────────────────────────────────────────────

  /** GET /sapi/v1/sub-account/margin/account — weight 10 */
  marginAccount(params: { email: string } & Recv) {
    return this.signed('GET', '/sapi/v1/sub-account/margin/account', params);
  }

  /** GET /sapi/v1/sub-account/margin/accountSummary — weight 10 */
  marginAccountSummary(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/sub-account/margin/accountSummary', params);
  }

  /** POST /sapi/v1/sub-account/margin/transfer — within a sub: 1 spot → margin, 2 margin → spot. Weight 1. */
  marginTransfer(params: { email: string; asset: string; amount: string; type: 1 | 2 } & Recv) {
    return this.signed('POST', '/sapi/v1/sub-account/margin/transfer', params);
  }

  // ─── API key management (master) ───────────────────────────────────────
  // status: 1 unrestricted, 2 trusted IPs only (needs ipAddress), 3 third-party IP restriction (needs thirdPartyName).

  /** GET /sapi/v1/sub-account/subAccountApi — weight 3000 (UID). */
  apiKeys(params: { email: string; subAccountApiKey?: string; page?: number; size?: number } & Recv) {
    return this.signed('GET', '/sapi/v1/sub-account/subAccountApi', params);
  }

  /** POST /sapi/v1/sub-account/subAccountApi — weight 3000 (UID). */
  createApiKey(params: SubAccountApiKeyParams) {
    return this.signed('POST', '/sapi/v1/sub-account/subAccountApi', params as unknown as Record<string, unknown>);
  }

  /**
   * POST /sapi/v2/sub-account/subAccountApi — weight 3000 (UID). The docs reject `publicKey` in the query string,
   * so it travels in the form body (the signature covers query + body).
   */
  createApiKeyV2(params: SubAccountApiKeyParams) {
    return this.signedBody('POST', '/sapi/v2/sub-account/subAccountApi', params as unknown as Record<string, unknown>, ['publicKey']);
  }

  /** DELETE /sapi/v1/sub-account/subAccountApi — weight 3000 (UID). */
  deleteApiKey(params: { email: string; subAccountApiKey: string } & Recv) {
    return this.signed('DELETE', '/sapi/v1/sub-account/subAccountApi', params);
  }

  /** POST /sapi/v1/sub-account/subAccountApiPermission — omitted flags keep their value. Weight 3000 (UID). */
  modifyApiKeyPermission(params: { email: string; subAccountApiKey: string } & ApiPermissions & Recv) {
    return this.signed('POST', '/sapi/v1/sub-account/subAccountApiPermission', params);
  }

  /** GET /sapi/v1/sub-account/subAccountApi/ipRestriction — weight 3000 (UID). */
  apiKeyIpRestriction(params: { email: string; subAccountApiKey: string } & Recv) {
    return this.signed('GET', '/sapi/v1/sub-account/subAccountApi/ipRestriction', params);
  }

  /** POST /sapi/v2/sub-account/subAccountApi/ipRestriction — status 1 unrestricted / 2 trusted IPs; ipAddress comma-separated. Weight 3000 (UID). */
  addApiKeyIpRestriction(params: { email: string; subAccountApiKey: string; status: 1 | 2; ipAddress?: string } & Recv) {
    return this.signed('POST', '/sapi/v2/sub-account/subAccountApi/ipRestriction', params);
  }

  /** DELETE /sapi/v1/sub-account/subAccountApi/ipRestriction/ipList — ipAddress comma-separated. Weight 3000 (UID). */
  deleteApiKeyIpList(params: { email: string; subAccountApiKey: string; ipAddress: string } & Recv) {
    return this.signed('DELETE', '/sapi/v1/sub-account/subAccountApi/ipRestriction/ipList', params);
  }

  // ─── Managed sub-accounts (investor / trading team) ────────────────────

  /** GET /sapi/v1/managed-subaccount/info — managed sub-account list (investor). Weight 60 (UID). */
  managedList(params: { email?: string; page?: number; limit?: number } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/managed-subaccount/info', params);
  }

  /** GET /sapi/v1/managed-subaccount/asset — weight 1 */
  managedAssets(params: { email: string } & Recv) {
    return this.signed('GET', '/sapi/v1/managed-subaccount/asset', params);
  }

  /** GET /sapi/v1/managed-subaccount/fetch-future-asset — accountType USDT_FUTURE (default) | COIN_FUTURE. Weight 60 (UID). */
  managedFuturesAssets(params: { email: string; accountType?: 'USDT_FUTURE' | 'COIN_FUTURE' }) {
    return this.signed('GET', '/sapi/v1/managed-subaccount/fetch-future-asset', params);
  }

  /** GET /sapi/v1/managed-subaccount/marginAsset — accountType MARGIN (default) | ISOLATED_MARGIN. Weight 1. */
  managedMarginAssets(params: { email: string; accountType?: 'MARGIN' | 'ISOLATED_MARGIN' }) {
    return this.signed('GET', '/sapi/v1/managed-subaccount/marginAsset', params);
  }

  /** GET /sapi/v1/managed-subaccount/accountSnapshot — SPOT | MARGIN | FUTURES; ≤ 30-day range within the last month. Weight 2400. */
  managedSnapshot(params: { email: string; type: 'SPOT' | 'MARGIN' | 'FUTURES'; limit?: number } & Range & Recv) {
    return this.signed('GET', '/sapi/v1/managed-subaccount/accountSnapshot', params);
  }

  /** GET /sapi/v1/managed-subaccount/deposit/address — weight 1 (UID). */
  managedDepositAddress(params: { email: string; coin: string; network?: string; amount?: string } & Recv) {
    return this.signed('GET', '/sapi/v1/managed-subaccount/deposit/address', params);
  }

  /** POST /sapi/v1/managed-subaccount/deposit — investor master → managed sub. Weight 1. */
  managedDeposit(params: { toEmail: string; asset: string; amount: string } & Recv) {
    return this.signed('POST', '/sapi/v1/managed-subaccount/deposit', params);
  }

  /** POST /sapi/v1/managed-subaccount/withdraw — managed sub → investor master; optional scheduled `transferDate`. Weight 1. */
  managedWithdraw(params: { fromEmail: string; asset: string; amount: string; transferDate?: number } & Recv) {
    return this.signed('POST', '/sapi/v1/managed-subaccount/withdraw', params);
  }

  /** GET /sapi/v1/managed-subaccount/queryTransLogForInvestor — ≤ half-year range. Weight 1. */
  managedTransferLogInvestor(params: ManagedTransferLogQuery & { email: string }) {
    return this.signed('GET', '/sapi/v1/managed-subaccount/queryTransLogForInvestor', params);
  }

  /** GET /sapi/v1/managed-subaccount/queryTransLogForTradeParent — trading team master. Weight 60 (UID). */
  managedTransferLogTradingTeam(params: ManagedTransferLogQuery & { email: string }) {
    return this.signed('GET', '/sapi/v1/managed-subaccount/queryTransLogForTradeParent', params);
  }

  /** GET /sapi/v1/managed-subaccount/query-trans-log — called with the managed sub-account's key. Weight 60 (UID). */
  managedTransferLogSubAccount(params: ManagedTransferLogQuery & Recv) {
    return this.signed('GET', '/sapi/v1/managed-subaccount/query-trans-log', params);
  }
}

export interface MovePositionParams {
  fromUserEmail: string;
  toUserEmail: string;
  /** A single request cannot mix UM and OPTION positions. */
  productType: 'UM' | 'OPTION';
  orderArgs: Array<{ symbol: string; quantity: string; positionSide: 'BOTH' | 'LONG' | 'SHORT' }>;
  recvWindow?: number;
}

/** Flattens `orderArgs` into `orderArgs[i].symbol` / `.quantity` / `.positionSide` fields (exported for tests). */
export function movePositionParams(p: MovePositionParams): Record<string, unknown> {
  const { orderArgs, recvWindow, ...rest } = p;
  const out: Record<string, unknown> = { ...rest };
  orderArgs.forEach((a, i) => {
    out[`orderArgs[${i}].symbol`] = a.symbol;
    out[`orderArgs[${i}].quantity`] = a.quantity;
    out[`orderArgs[${i}].positionSide`] = a.positionSide;
  });
  if (recvWindow !== undefined) out.recvWindow = recvWindow;
  return out;
}

type ApiPermissions = {
  canTrade?: boolean;
  canMarginLoanRepay?: boolean;
  canFuturesTrade?: boolean;
  canUniversalTransfer?: boolean;
  canVanillaOptions?: boolean;
  /** Ed25519 keys only (else -9000). */
  canFixApiTrading?: boolean;
  /** Ed25519 keys only (else -9000). */
  canFixApiReading?: boolean;
};

export interface SubAccountApiKeyParams extends ApiPermissions {
  email: string;
  apiName: string;
  /** 1 unrestricted, 2 trusted IPs (ipAddress), 3 third-party (thirdPartyName). */
  status: 1 | 2 | 3;
  ipAddress?: string;
  thirdPartyName?: string;
  /** RSA (v2) or Ed25519 public key; omit for an HMAC key. */
  publicKey?: string;
  recvWindow?: number;
}

type ManagedTransferLogQuery = {
  startTime: number;
  endTime: number;
  page: number;
  limit: number;
  /** FROM | TO */
  transfers?: string;
  transferFunctionAccountType?: 'SPOT' | 'MARGIN' | 'ISOLATED_MARGIN' | 'USDT_FUTURE' | 'COIN_FUTURE';
};
