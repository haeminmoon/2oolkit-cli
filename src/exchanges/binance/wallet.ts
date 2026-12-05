import { BinanceRestBase, type BinanceClientOptions, type BinanceCredentials } from './base';

/**
 * Binance Wallet API (`/sapi` on the spot host; production only).
 * https://developers.binance.com/docs/wallet
 *
 * Weights are IP weights on the SAPI limiter (`x-sapi-used-ip-weight-1m`) unless noted as UID weight.
 */

type Recv = { recvWindow?: number };
type Range = { startTime?: number; endTime?: number };

export interface WithdrawParams {
  coin: string;
  address: string;
  amount: string;
  /** Client-side id for later lookup. */
  withdrawOrderId?: string;
  network?: string;
  addressTag?: string;
  /** Internal transfer: true = fee paid by the recipient. */
  transactionFeeFlag?: boolean;
  /** Address description (URL-encoded by the client like every other param). */
  name?: string;
  /** 0 = spot wallet, 1 = funding wallet. */
  walletType?: 0 | 1;
  recvWindow?: number;
}

export class BinanceWalletClient extends BinanceRestBase {
  protected override readonly sapiOnly = true;

  constructor(creds: BinanceCredentials = {}, opts: BinanceClientOptions = {}) {
    super(creds, opts, (h) => h.spotRest, '/api/v3/time');
  }

  // ─── Others ────────────────────────────────────────────────────────────

  /** GET /sapi/v1/system/status — 0 normal, 1 maintenance. Weight 1. */
  systemStatus() {
    return this.publicGet('/sapi/v1/system/status');
  }

  /** GET /sapi/v1/spot/delist-schedule — MARKET_DATA (API key). Weight 100. */
  delistSchedule(params: Recv = {}) {
    return this.keyed('GET', '/sapi/v1/spot/delist-schedule', params);
  }

  /** GET /sapi/v1/spot/open-symbol-list — MARKET_DATA (API key). Weight 100. */
  openSymbolList() {
    return this.keyed('GET', '/sapi/v1/spot/open-symbol-list');
  }

  /** GET /sapi/v1/spot/asset/tags — MARKET_DATA (API key). Weight 100. Comma-separated tags, OR semantics. */
  assetTags(params: { tag?: string } = {}) {
    return this.keyed('GET', '/sapi/v1/spot/asset/tags', params);
  }

  // ─── Capital ───────────────────────────────────────────────────────────

  /** GET /sapi/v1/capital/config/getall — all coins: networks, fees, limits. Weight 10. */
  allCoins(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/capital/config/getall', params);
  }

  /** GET /sapi/v1/capital/deposit/address — weight 10 */
  depositAddress(params: { coin: string; network?: string; amount?: string } & Recv) {
    return this.signed('GET', '/sapi/v1/capital/deposit/address', params);
  }

  /** GET /sapi/v1/capital/deposit/address/list — weight 10 */
  depositAddressList(params: { coin: string; network?: string } & Recv) {
    return this.signed('GET', '/sapi/v1/capital/deposit/address/list', params);
  }

  /** GET /sapi/v1/capital/deposit/hisrec — weight 1. status 0 pending, 1 success, 2 rejected, 6 credited-no-withdraw, 7 wrong, 8 waiting confirm. */
  depositHistory(params: { includeSource?: boolean; coin?: string; status?: number; offset?: number; limit?: number; txId?: string } & Range & Recv = {}) {
    return this.signed('GET', '/sapi/v1/capital/deposit/hisrec', params);
  }

  /** POST /sapi/v1/capital/deposit/credit-apply — one-click arrival for deposits to expired addresses. Weight 1. */
  depositCreditApply(params: { depositId?: number; txId?: string; subAccountId?: string; subUserId?: number } & Recv) {
    return this.signed('POST', '/sapi/v1/capital/deposit/credit-apply', params);
  }

  /** POST /sapi/v1/capital/withdraw/apply — weight 900 (UID). */
  withdraw(params: WithdrawParams) {
    return this.signed('POST', '/sapi/v1/capital/withdraw/apply', params as unknown as Record<string, unknown>);
  }

  /** GET /sapi/v1/capital/withdraw/history — weight 18000 UID (10 req/s). status 0 email sent … 6 completed. */
  withdrawHistory(params: { coin?: string; withdrawOrderId?: string; status?: number; offset?: number; limit?: number; idList?: string } & Range & Recv = {}) {
    return this.signed('GET', '/sapi/v1/capital/withdraw/history', params);
  }

  /** GET /sapi/v1/capital/withdraw/address/list — whitelisted withdraw addresses. Weight 10. */
  withdrawAddressList() {
    return this.signed('GET', '/sapi/v1/capital/withdraw/address/list');
  }

  /** GET /sapi/v1/capital/withdraw/quota — weight 10 */
  withdrawQuota() {
    return this.signed('GET', '/sapi/v1/capital/withdraw/quota');
  }

  // ─── Asset ─────────────────────────────────────────────────────────────

  /** POST /sapi/v1/asset/transfer — universal transfer between wallets. Weight 300. */
  universalTransfer(params: { type: string; asset: string; amount: string; fromSymbol?: string; toSymbol?: string } & Recv) {
    return this.signed('POST', '/sapi/v1/asset/transfer', params);
  }

  /** GET /sapi/v1/asset/transfer — weight 1 */
  universalTransferHistory(params: { type: string; current?: number; size?: number; fromSymbol?: string; toSymbol?: string } & Range & Recv) {
    return this.signed('GET', '/sapi/v1/asset/transfer', params);
  }

  /** POST /sapi/v1/asset/get-funding-asset — funding wallet balances. Weight 1. */
  fundingWallet(params: { asset?: string; needBtcValuation?: boolean } & Recv = {}) {
    return this.signed('POST', '/sapi/v1/asset/get-funding-asset', params);
  }

  /** POST /sapi/v3/asset/getUserAsset — spot assets with positive balance. Weight 5. */
  userAsset(params: { asset?: string; needBtcValuation?: boolean } & Recv = {}) {
    return this.signed('POST', '/sapi/v3/asset/getUserAsset', params);
  }

  /** GET /sapi/v1/asset/wallet/balance — balance per wallet type. Weight 60. */
  walletBalance(params: { quoteAsset?: string; needBalanceDetail?: boolean } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/asset/wallet/balance', params);
  }

  /** GET /sapi/v1/asset/assetDetail — min withdraw, fees, deposit/withdraw status. Weight 1. */
  assetDetail(params: { asset?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/asset/assetDetail', params);
  }

  /** GET /sapi/v1/asset/tradeFee — spot maker/taker fee per symbol. Weight 1. */
  tradeFee(params: { symbol?: string } & Recv = {}) {
    return this.signed('GET', '/sapi/v1/asset/tradeFee', params);
  }

  /** GET /sapi/v1/asset/assetDividend — weight 10 */
  assetDividend(params: { asset?: string; limit?: number } & Range & Recv = {}) {
    return this.signed('GET', '/sapi/v1/asset/assetDividend', params);
  }

  /** POST /sapi/v1/asset/dust-btc — assets convertible to BNB. Weight 1. */
  dustAssets(params: { accountType?: 'SPOT' | 'MARGIN' } & Recv = {}) {
    return this.signed('POST', '/sapi/v1/asset/dust-btc', params);
  }

  /** POST /sapi/v1/asset/dust — convert dust to BNB. `asset` is comma-separated (e.g. "BTC,USDT"). Weight 10. */
  dustTransfer(params: { asset: string; accountType?: 'SPOT' | 'MARGIN' } & Recv) {
    return this.signed('POST', '/sapi/v1/asset/dust', params);
  }

  /** GET /sapi/v1/asset/dribblet — dust conversion log. Weight 1. */
  dustLog(params: { accountType?: 'SPOT' | 'MARGIN' } & Range & Recv = {}) {
    return this.signed('GET', '/sapi/v1/asset/dribblet', params);
  }

  /** POST /sapi/v1/asset/dust-convert/query-convertible-assets — weight 1 */
  dustConvertibleAssets(params: { targetAsset: string; accountType?: string; dustQuotaAssetToTargetAssetPrice?: string } & Recv) {
    return this.signed('POST', '/sapi/v1/asset/dust-convert/query-convertible-assets', params);
  }

  /** POST /sapi/v1/asset/dust-convert/convert — weight 10 */
  dustConvert(params: { asset: string; accountType?: string; clientId?: string; targetAsset?: string; thirdPartyClientId?: string; dustQuotaAssetToTargetAssetPrice?: string } & Recv) {
    return this.signed('POST', '/sapi/v1/asset/dust-convert/convert', params);
  }

  /** POST /sapi/v1/bnbBurn — BNB for spot fees / margin interest ("true"/"false"). Weight 1. */
  bnbBurn(params: { spotBNBBurn?: 'true' | 'false'; interestBNBBurn?: 'true' | 'false' } & Recv) {
    return this.signed('POST', '/sapi/v1/bnbBurn', params);
  }

  /** GET /sapi/v1/asset/custody/transfer-history — delegation history (master account). Weight 60. */
  delegationHistory(params: { email: string; startTime: number; endTime: number; type?: 'DELEGATE' | 'UNDELEGATE'; asset?: string; current?: number; size?: number } & Recv) {
    return this.signed('GET', '/sapi/v1/asset/custody/transfer-history', params);
  }

  // ─── Account ───────────────────────────────────────────────────────────

  /** GET /sapi/v1/account/info — VIP level, margin/futures enabled. Weight 1. */
  accountInfo(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/account/info', params);
  }

  /** GET /sapi/v1/account/status — weight 1 */
  accountStatus(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/account/status', params);
  }

  /** GET /sapi/v1/account/apiTradingStatus — weight 1 */
  apiTradingStatus(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/account/apiTradingStatus', params);
  }

  /** GET /sapi/v1/account/apiRestrictions — API key permissions. Weight 1. */
  apiRestrictions(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/account/apiRestrictions', params);
  }

  /** GET /sapi/v1/accountSnapshot — SPOT | MARGIN | FUTURES daily snapshots. Weight 2400. */
  accountSnapshot(params: { type: 'SPOT' | 'MARGIN' | 'FUTURES'; limit?: number } & Range & Recv) {
    return this.signed('GET', '/sapi/v1/accountSnapshot', params);
  }

  /** POST /sapi/v1/account/enableFastWithdrawSwitch — weight 1 */
  enableFastWithdraw(params: Recv = {}) {
    return this.signed('POST', '/sapi/v1/account/enableFastWithdrawSwitch', params);
  }

  /** POST /sapi/v1/account/disableFastWithdrawSwitch — weight 1 */
  disableFastWithdraw(params: Recv = {}) {
    return this.signed('POST', '/sapi/v1/account/disableFastWithdrawSwitch', params);
  }

  // ─── Travel rule (local entities that require it) ──────────────────────
  // `questionnaire` / `originatorPii` / `beneficiaryPii` are JSON strings whose schema depends on the entity
  // (see the Wallet docs "Travel Rule" → questionnaire / StandardPii sections).

  /** GET /sapi/v1/addressVerify/list — verified withdrawal addresses. Weight 1. */
  addressVerificationList(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/addressVerify/list', params);
  }

  /** GET /sapi/v1/localentity/questionnaire-requirements — which questionnaire your entity needs. Weight 1. */
  travelRuleQuestionnaireRequirements(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/localentity/questionnaire-requirements', params);
  }

  /** GET /sapi/v1/localentity/country/list — weight 1 */
  travelRuleCountryList(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/localentity/country/list', params);
  }

  /** GET /sapi/v1/localentity/region/list — regions of an ISO 2-letter country code. Weight 1. */
  travelRuleRegionList(params: { countryCode: string } & Recv) {
    return this.signed('GET', '/sapi/v1/localentity/region/list', params);
  }

  /** GET /sapi/v1/localentity/vasp — VASP list. Weight 1. */
  travelRuleVaspList(params: Recv = {}) {
    return this.signed('GET', '/sapi/v1/localentity/vasp', params);
  }

  /** POST /sapi/v1/localentity/withdraw/apply — withdraw with a travel-rule questionnaire. Weight 600 (UID). */
  travelRuleWithdraw(params: Omit<WithdrawParams, 'recvWindow'> & { questionnaire: string } & Recv) {
    return this.signed('POST', '/sapi/v1/localentity/withdraw/apply', params as unknown as Record<string, unknown>);
  }

  /** GET /sapi/v1/localentity/withdraw/history — travelRuleStatus 0 completed, 1 pending, 2 failed. Weight 1. */
  travelRuleWithdrawHistory(params: TravelRuleWithdrawQuery = {}) {
    return this.signed('GET', '/sapi/v1/localentity/withdraw/history', params);
  }

  /** GET /sapi/v2/localentity/withdraw/history — weight 1 */
  travelRuleWithdrawHistoryV2(params: TravelRuleWithdrawQuery = {}) {
    return this.signed('GET', '/sapi/v2/localentity/withdraw/history', params);
  }

  /** GET /sapi/v1/localentity/deposit/history — `trId`/`txId`/`tranId` are comma-separated lists. Weight 1. */
  travelRuleDepositHistory(params: { trId?: string; txId?: string; tranId?: string; network?: string; coin?: string; travelRuleStatus?: 0 | 1 | 2; pendingQuestionnaire?: boolean; offset?: number; limit?: number } & Range = {}) {
    return this.signed('GET', '/sapi/v1/localentity/deposit/history', params);
  }

  /** GET /sapi/v2/localentity/deposit/history — weight 1 */
  travelRuleDepositHistoryV2(params: { depositId?: string; txId?: string; network?: string; coin?: string; retrieveQuestionnaire?: boolean; offset?: number; limit?: number } & Range = {}) {
    return this.signed('GET', '/sapi/v2/localentity/deposit/history', params);
  }

  /** PUT /sapi/v1/localentity/deposit/provide-info — answer the questionnaire of a deposit (by tranId). Weight 600 (UID). */
  travelRuleSubmitDepositQuestionnaire(params: { tranId: number; questionnaire: string }) {
    return this.signed('PUT', '/sapi/v1/localentity/deposit/provide-info', params);
  }

  /** PUT /sapi/v2/localentity/deposit/provide-info — same, by depositId. Weight 600 (UID). */
  travelRuleSubmitDepositQuestionnaireV2(params: { depositId: number; questionnaire: string }) {
    return this.signed('PUT', '/sapi/v2/localentity/deposit/provide-info', params);
  }

  /** POST /sapi/v1/localentity/broker/withdraw/apply — broker withdraw on behalf of a user. Weight 600 (UID). */
  travelRuleBrokerWithdraw(params: { address: string; coin: string; amount: string; withdrawOrderId: string; questionnaire: string; originatorPii: string; addressTag?: string; network?: string; addressName?: string; transactionFeeFlag?: boolean; walletType?: 0 | 1 }) {
    return this.signed('POST', '/sapi/v1/localentity/broker/withdraw/apply', params);
  }

  /** PUT /sapi/v1/localentity/broker/deposit/provide-info — broker deposit questionnaire. Weight 600 (UID). */
  travelRuleBrokerSubmitDepositQuestionnaire(params: { subAccountId: string; depositId: number; questionnaire: string; beneficiaryPii: string; network?: string; coin?: string; amount?: string; address?: string; addressTag?: string }) {
    return this.signed('PUT', '/sapi/v1/localentity/broker/deposit/provide-info', params);
  }
}

type TravelRuleWithdrawQuery = { trId?: string; txId?: string; withdrawOrderId?: string; network?: string; coin?: string; travelRuleStatus?: 0 | 1 | 2; offset?: number; limit?: number } & Range & Recv;
