import { HttpError, request } from '../../core/http';
import { ExchangeError } from '../../core/errors';
import { hideFromInspection } from '../../core/inspect';
import {
  allStatusesFailed,
  builderWire,
  buildOrderWire,
  batchModifyAction,
  cancelAction,
  cancelByCloidAction,
  claimRewardsAction,
  createSubAccountAction,
  hip3LiquidatorTransferAction,
  modifyAction,
  noopAction,
  orderAction,
  reserveRequestWeightAction,
  scheduleCancelAction,
  setReferrerAction,
  slippagePrice,
  subAccountSpotTransferAction,
  subAccountTransferAction,
  topUpIsolatedOnlyMarginAction,
  trailingStopAction,
  twapCancelAction,
  twapOrderAction,
  updateIsolatedMarginAction,
  updateLeverageAction,
  userOutcomeAction,
  vaultTransferAction,
  agentSendAssetAction,
  agentSetAbstractionAction,
  agentEnableDexAbstractionAction,
  gossipPriorityBidAction,
  sendToEvmWithDataFields,
  VAULT_CAPABLE_ACTIONS,
} from './actions';
import {
  CANDLE_MAX_PER_REQUEST,
  DEFAULT_BUILDER_ADDRESS,
  DEFAULT_BUILDER_FEE,
  DEFAULT_BUILDER_MAX_FEE_RATE,
  DEFAULT_REFERRAL_CODE,
  DEFAULT_SLIPPAGE,
  DEFAULT_TIMEOUT_MS,
  HIP3_ASSET_BASE,
  HIP3_DEX_STRIDE,
  HYPERLIQUID_BASE_URLS,
  HYPERLIQUID_CHAIN,
  OUTCOME_ASSET_OFFSET,
  SIGNATURE_CHAIN_IDS,
  SPOT_ASSET_OFFSET,
  type Abstraction,
  type HyperliquidEnv,
} from './constants';
import {
  Decimal,
  addressFromPrivateKey,
  isUserSignedAction,
  normalizeAddress,
  normalizePrivateKey,
  signL1Action,
  signUserSignedAction,
  toWire,
  USER_SIGNED_TYPES,
} from './signing';
import type {
  ActionOptions,
  AssetInfo,
  BuilderWire,
  CandleRequest,
  ExchangeRequestBody,
  Grouping,
  HyperliquidBuilder,
  HyperliquidClientOptions,
  HyperliquidCredentials,
  OrderSpec,
  OutcomeOperation,
  SendAssetParams,
  SendToEvmWithDataParams,
  TimeRange,
  TrailingStopSpec,
  TwapSpec,
} from './types';

const EX = 'hyperliquid';

/** Default builder (0x49f9…c828, 1 = 0.001%). */
export const HYPERLIQUID_DEFAULT_BUILDER: HyperliquidBuilder = { address: DEFAULT_BUILDER_ADDRESS, fee: DEFAULT_BUILDER_FEE };

interface PerpMeta {
  universe: Array<{ name: string; szDecimals: number; maxLeverage?: number; onlyIsolated?: boolean; isDelisted?: boolean }>;
}
interface SpotMeta {
  universe: Array<{ name: string; index: number; tokens: [number, number] }>;
  tokens: Array<{ name: string; index: number; szDecimals: number; tokenId: string }>;
}

/**
 * Hyperliquid REST client (perps, spot, HIP-3 dexes, outcomes).
 * Docs: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api
 *
 * - `POST /info` — public reads, `{ type, ... }`. Methods are named after the request type.
 * - `POST /exchange` — signed actions `{ action, nonce, signature, vaultAddress?, expiresAfter? }`.
 *   L1 actions use the phantom-agent scheme, transfers/approvals are EIP-712 user-signed (see signing.ts).
 *   `{status:'err'}` → ExchangeError; `{status:'ok', response}` → `response` (unwrapped once).
 *
 * Assets are addressed by coin name: `BTC` (perp), `xyz:CL` (HIP-3 dex perp), `PURR/USDC`, `HYPE/USDC` or `@107`
 * (spot), `#10` (outcome). Asset ids are resolved from meta/spotMeta/perpDexs and cached per instance.
 */
export class HyperliquidClient {
  readonly env: HyperliquidEnv;
  readonly baseUrl: string;
  readonly isMainnet: boolean;
  private readonly privateKey?: string;
  private readonly accountAddress?: string;
  private readonly signerAddress?: string;
  private readonly opts: HyperliquidClientOptions;
  private lastNonce = 0;
  private setupPromise?: Promise<SetupResult>;
  /** Builder approval per charged account (master or sub-account / vault). */
  private builderApproval = new Map<string, boolean>();
  private metaCache = new Map<string, Promise<PerpMeta>>();
  private spotMetaCache?: Promise<SpotMeta>;
  private perpDexsCache?: Promise<Array<{ name: string } | null>>;

  constructor(creds: HyperliquidCredentials = {}, opts: HyperliquidClientOptions = {}) {
    hideFromInspection(this, 'privateKey'); // not listed by console.log / JSON.stringify
    this.opts = opts;
    this.env = opts.env ?? 'mainnet';
    if (!HYPERLIQUID_BASE_URLS[this.env]) throw new Error(`invalid env "${this.env}" (mainnet | testnet)`);
    this.baseUrl = (opts.baseUrl ?? HYPERLIQUID_BASE_URLS[this.env]).replace(/\/$/, '');
    this.isMainnet = this.env === 'mainnet';
    if (creds.privateKey) {
      this.privateKey = normalizePrivateKey(creds.privateKey);
      this.signerAddress = addressFromPrivateKey(this.privateKey).toLowerCase();
    }
    this.accountAddress = creds.walletAddress ? normalizeAddress(creds.walletAddress, 'walletAddress') : this.signerAddress;
  }

  // ─── Identity ─────────────────────────────────────────────────────────

  /** Master account address (walletAddress, else derived from the private key). */
  get address(): string | undefined {
    return this.accountAddress;
  }

  /** Address of the signing key (an API wallet when walletAddress differs). */
  get signer(): string | undefined {
    return this.signerAddress;
  }

  /** Default vaultAddress (sub-account or vault) for vault-capable actions. */
  get vaultAddress(): string | undefined {
    return this.opts.vaultAddress ? normalizeAddress(this.opts.vaultAddress, 'vaultAddress') : undefined;
  }

  /** Account whose trading state reads default to: the configured sub-account/vault, else the master. */
  get tradingAddress(): string | undefined {
    return this.vaultAddress ?? this.accountAddress;
  }

  /** True when the key signs for another account (API/agent wallet). Agents cannot sign user-signed actions. */
  get isAgent(): boolean {
    return !!this.signerAddress && !!this.accountAddress && this.signerAddress !== this.accountAddress;
  }

  private user(user?: string, master = false): string {
    const u = user ?? (master ? this.accountAddress : this.tradingAddress);
    if (!u) throw new ExchangeError(EX, undefined, 'a user address is required: pass one or configure walletAddress / privateKey');
    return normalizeAddress(u, 'user');
  }

  // ─── Info: market data ────────────────────────────────────────────────

  /** POST /info with any documented body (escape hatch). */
  info<T = unknown>(body: Record<string, unknown>): Promise<T> {
    return this.post<T>('/info', stripUndefined(body));
  }

  /** allMids — mid price per coin (spot mids only with the first perp dex). */
  allMids(dex?: string) {
    return this.info<Record<string, string>>({ type: 'allMids', dex: dex || undefined });
  }

  /** meta — perp universe and margin tables for a dex ('' = first perp dex). */
  meta(dex?: string) {
    return this.info<PerpMeta & Record<string, unknown>>({ type: 'meta', dex: dex || undefined });
  }

  /** metaAndAssetCtxs — [meta, assetCtxs] (mark, funding, OI, …). */
  metaAndAssetCtxs(dex?: string) {
    return this.info<[PerpMeta, Array<Record<string, unknown>>]>({ type: 'metaAndAssetCtxs', dex: dex || undefined });
  }

  /** allPerpMetas — meta for every perp dex. */
  allPerpMetas() {
    return this.info({ type: 'allPerpMetas' });
  }

  /** perpDexs — [null (first dex), {name, fullName, deployer, …}, …]. */
  perpDexs() {
    return this.info<Array<({ name: string } & Record<string, unknown>) | null>>({ type: 'perpDexs' });
  }

  /** perpDexLimits — OI caps / transfer limits of a builder-deployed dex. */
  perpDexLimits(dex: string) {
    return this.info({ type: 'perpDexLimits', dex });
  }

  /** perpDexStatus — total net deposit of a dex ('' = first perp dex). */
  perpDexStatus(dex: string) {
    return this.info({ type: 'perpDexStatus', dex });
  }

  /** perpsAtOpenInterestCap — coins currently at their OI cap. */
  perpsAtOpenInterestCap(dex?: string) {
    return this.info<string[]>({ type: 'perpsAtOpenInterestCap', dex: dex || undefined });
  }

  /** perpDeployAuctionStatus — HIP-3 perp deploy Dutch auction. */
  perpDeployAuctionStatus() {
    return this.info({ type: 'perpDeployAuctionStatus' });
  }

  perpAnnotation(coin: string) {
    return this.info({ type: 'perpAnnotation', coin });
  }

  perpCategories() {
    return this.info({ type: 'perpCategories' });
  }

  perpConciseAnnotations() {
    return this.info({ type: 'perpConciseAnnotations' });
  }

  /** spotMeta — spot tokens and pairs. */
  spotMeta() {
    return this.info<SpotMeta & Record<string, unknown>>({ type: 'spotMeta' });
  }

  /** spotMetaAndAssetCtxs — [spotMeta, spot asset ctxs]. */
  spotMetaAndAssetCtxs() {
    return this.info<[SpotMeta, Array<Record<string, unknown>>]>({ type: 'spotMetaAndAssetCtxs' });
  }

  /** spotPairDeployAuctionStatus — spot pair deploy Dutch auction. */
  spotPairDeployAuctionStatus() {
    return this.info({ type: 'spotPairDeployAuctionStatus' });
  }

  /** spotDeployState — a deployer's spot deploy auction state. */
  async spotDeployState(user?: string) {
    return this.info({ type: 'spotDeployState', user: this.user(user, true) });
  }

  /** tokenDetails — supply, prices, genesis of a token (34-char hex token id). */
  tokenDetails(tokenId: string) {
    return this.info({ type: 'tokenDetails', tokenId });
  }

  /** l2Book — up to 20 levels per side. nSigFigs 2–5 aggregates; mantissa (1|2|5) only with nSigFigs 5. */
  l2Book(coin: string, params: { nSigFigs?: number | null; mantissa?: number | null } = {}) {
    return this.info({ type: 'l2Book', coin, nSigFigs: params.nSigFigs, mantissa: params.mantissa });
  }

  /** recentTrades — latest trades of a coin. */
  recentTrades(coin: string) {
    return this.info<Array<Record<string, unknown>>>({ type: 'recentTrades', coin });
  }

  /** candleSnapshot — at most 5000 candles; only the most recent 5000 are available. HIP-3 coins are dex-prefixed. */
  candleSnapshot(req: CandleRequest) {
    return this.info<Array<{ t: number } & Record<string, unknown>>>({
      type: 'candleSnapshot',
      req: { coin: req.coin, interval: req.interval, startTime: req.startTime, endTime: req.endTime ?? Date.now() },
    });
  }

  /**
   * Fetch up to `maxTotal` candles by walking backwards (endTime = oldest − 1ms), deduped by open time and
   * sorted ascending. candleSnapshot has no cursor.
   */
  async candleSnapshotPaginated(req: CandleRequest, maxTotal: number) {
    const byTime = new Map<number, { t: number } & Record<string, unknown>>();
    let windowEnd = req.endTime ?? Date.now();
    const maxPages = Math.ceil(maxTotal / CANDLE_MAX_PER_REQUEST) + 2;
    for (let page = 0; page < maxPages && windowEnd > req.startTime; page++) {
      const batch = await this.candleSnapshot({ ...req, endTime: windowEnd });
      if (!Array.isArray(batch) || batch.length === 0) break;
      let oldest = windowEnd;
      let added = 0;
      for (const c of batch) {
        if (!byTime.has(c.t)) {
          byTime.set(c.t, c);
          added++;
        }
        if (c.t < oldest) oldest = c.t;
      }
      if (byTime.size >= maxTotal || added === 0 || oldest <= req.startTime) break;
      windowEnd = oldest - 1;
    }
    const sorted = [...byTime.values()].sort((a, b) => a.t - b.t);
    return sorted.length > maxTotal ? sorted.slice(sorted.length - maxTotal) : sorted;
  }

  /** fundingHistory — historical funding rates (≤ 500 per response; page with the last time). */
  fundingHistory(params: { coin: string } & TimeRange) {
    return this.info({ type: 'fundingHistory', coin: params.coin, startTime: params.startTime, endTime: params.endTime });
  }

  /** predictedFundings — next funding per venue (first perp dex only). */
  predictedFundings() {
    return this.info({ type: 'predictedFundings' });
  }

  /** exchangeStatus — special statuses and server time. */
  exchangeStatus() {
    return this.info({ type: 'exchangeStatus' });
  }

  /** gossipPriorityAuctionStatus — read-priority auction winners and status (docs: Priority fees). */
  gossipPriorityAuctionStatus() {
    return this.info({ type: 'gossipPriorityAuctionStatus' });
  }

  outcomeMeta() {
    return this.info({ type: 'outcomeMeta' });
  }

  outcomeTemplates() {
    return this.info({ type: 'outcomeTemplates' });
  }

  settledOutcome(outcome: number) {
    return this.info({ type: 'settledOutcome', outcome });
  }

  outcomeDeployerLimits(venue: string) {
    return this.info({ type: 'outcomeDeployerLimits', venue });
  }

  // ─── Info: user data (no signature needed — any address can be queried) ──

  /** clearinghouseState — perp positions and margin summary of a dex. */
  async clearinghouseState(user?: string, dex?: string) {
    return this.info<Record<string, unknown> & { assetPositions: Array<{ position: Record<string, unknown> }> }>({
      type: 'clearinghouseState',
      user: this.user(user),
      dex: dex || undefined,
    });
  }

  /** spotClearinghouseState — token balances (source of truth under unified/portfolio margin). */
  async spotClearinghouseState(user?: string) {
    return this.info({ type: 'spotClearinghouseState', user: this.user(user) });
  }

  /** openOrders — resting orders of a dex (spot orders only with the first dex). */
  async openOrders(user?: string, dex?: string) {
    return this.info<Array<{ coin: string; oid: number } & Record<string, unknown>>>({ type: 'openOrders', user: this.user(user), dex: dex || undefined });
  }

  /** frontendOpenOrders — open orders with trigger/TP-SL details. */
  async frontendOpenOrders(user?: string, dex?: string) {
    return this.info<Array<{ coin: string; oid: number; isTrigger?: boolean } & Record<string, unknown>>>({
      type: 'frontendOpenOrders',
      user: this.user(user),
      dex: dex || undefined,
    });
  }

  /** userFills — at most 2000 most recent fills. */
  async userFills(params: { aggregateByTime?: boolean } = {}, user?: string) {
    return this.info({ type: 'userFills', user: this.user(user), aggregateByTime: params.aggregateByTime });
  }

  /** userFillsByTime — ≤ 2000 per response, only the 10000 most recent fills are available. */
  async userFillsByTime(params: TimeRange & { aggregateByTime?: boolean }, user?: string) {
    return this.info({
      type: 'userFillsByTime',
      user: this.user(user),
      startTime: params.startTime,
      endTime: params.endTime,
      aggregateByTime: params.aggregateByTime,
    });
  }

  /** orderStatus — by oid (number) or cloid (0x-hex string). */
  async orderStatus(oid: number | string, user?: string) {
    const id = typeof oid === 'string' && /^\d+$/.test(oid) ? Number(oid) : oid;
    return this.info({ type: 'orderStatus', user: this.user(user), oid: id });
  }

  /** historicalOrders — at most 2000 most recent orders with final status. */
  async historicalOrders(user?: string) {
    return this.info({ type: 'historicalOrders', user: this.user(user) });
  }

  /** userTwapSliceFills — at most 2000 most recent TWAP slice fills. */
  async userTwapSliceFills(user?: string) {
    return this.info({ type: 'userTwapSliceFills', user: this.user(user) });
  }

  /** userTwapSliceFillsByTime — TWAP slice fills in a time range. */
  async userTwapSliceFillsByTime(params: TimeRange & { aggregateByTime?: boolean }, user?: string) {
    return this.info({
      type: 'userTwapSliceFillsByTime',
      user: this.user(user),
      startTime: params.startTime,
      endTime: params.endTime,
      aggregateByTime: params.aggregateByTime,
    });
  }

  /** twapHistory — TWAP orders and their status. */
  async twapHistory(user?: string) {
    return this.info({ type: 'twapHistory', user: this.user(user) });
  }

  /** userFunding — funding payments (≤ 500 per response). */
  async userFunding(params: TimeRange, user?: string) {
    return this.info({ type: 'userFunding', user: this.user(user), startTime: params.startTime, endTime: params.endTime });
  }

  /** userNonFundingLedgerUpdates — deposits, withdrawals, transfers, liquidations, … */
  async userNonFundingLedgerUpdates(params: TimeRange, user?: string) {
    return this.info<Array<{ delta: { type: string } } & Record<string, unknown>>>({
      type: 'userNonFundingLedgerUpdates',
      user: this.user(user),
      startTime: params.startTime,
      endTime: params.endTime,
    });
  }

  /** activeAssetData — leverage, max trade sizes and available-to-trade for a coin. */
  async activeAssetData(coin: string, user?: string) {
    return this.info({ type: 'activeAssetData', user: this.user(user), coin });
  }

  /** userRateLimit — address-based request budget. */
  async userRateLimit(user?: string) {
    return this.info({ type: 'userRateLimit', user: this.user(user) });
  }

  /** userFees — fee schedule, tier and daily volumes. */
  async userFees(user?: string) {
    return this.info({ type: 'userFees', user: this.user(user) });
  }

  /** portfolio — account value / PnL history per window. */
  async portfolio(user?: string) {
    return this.info({ type: 'portfolio', user: this.user(user) });
  }

  /** userRole — user | agent | vault | subAccount | missing. */
  async userRole(user?: string) {
    return this.info({ type: 'userRole', user: this.user(user, true) });
  }

  /** referral — referrer, volumes and rewards. */
  async referral(user?: string) {
    return this.info<{ referredBy?: unknown } & Record<string, unknown>>({ type: 'referral', user: this.user(user, true) });
  }

  /** subAccounts — sub-accounts of a master with their states. */
  async subAccounts(user?: string) {
    return this.info({ type: 'subAccounts', user: this.user(user, true) });
  }

  /** extraAgents — approved API wallets (name, address, validUntil). */
  async extraAgents(user?: string) {
    return this.info({ type: 'extraAgents', user: this.user(user, true) });
  }

  /** maxBuilderFee — approved max fee for a builder, in tenths of a basis point. */
  async maxBuilderFee(builder: string, user?: string) {
    return this.info<number>({ type: 'maxBuilderFee', user: this.user(user, true), builder: normalizeAddress(builder, 'builder') });
  }

  /** approvedBuilders — builders the user approved. */
  async approvedBuilders(user?: string) {
    return this.info<string[]>({ type: 'approvedBuilders', user: this.user(user, true) });
  }

  /** userAbstraction — unifiedAccount | portfolioMargin | disabled | default | dexAbstraction. */
  async userAbstraction(user?: string) {
    return this.info({ type: 'userAbstraction', user: this.user(user) });
  }

  /** userDexAbstraction — legacy HIP-3 DEX abstraction flag. */
  async userDexAbstraction(user?: string) {
    return this.info({ type: 'userDexAbstraction', user: this.user(user) });
  }

  /** userToMultiSigSigners — signers of a multi-sig user (null otherwise). */
  async userToMultiSigSigners(user?: string) {
    return this.info({ type: 'userToMultiSigSigners', user: this.user(user, true) });
  }

  /** vaultDetails — vault info, portfolio and followers (user adds the follower's state). */
  async vaultDetails(vaultAddress: string, user?: string) {
    return this.info({ type: 'vaultDetails', vaultAddress: normalizeAddress(vaultAddress, 'vaultAddress'), user: user ? normalizeAddress(user) : undefined });
  }

  /** userVaultEquities — the user's vault deposits. */
  async userVaultEquities(user?: string) {
    return this.info({ type: 'userVaultEquities', user: this.user(user, true) });
  }

  /** leadingVaults — vaults led by the user. */
  async leadingVaults(user?: string) {
    return this.info({ type: 'leadingVaults', user: this.user(user, true) });
  }

  /** userStarState — approval state on every HIP-3* venue (testnet-only feature; null when restricted). */
  async userStarState(user?: string) {
    return this.info({ type: 'userStarState', user: this.user(user) });
  }

  // ─── Info: staking and borrow/lend (read-only; signed staking actions are out of scope) ──

  /** delegations — the user's staking delegations. */
  async delegations(user?: string) {
    return this.info({ type: 'delegations', user: this.user(user, true) });
  }

  /** delegatorSummary — delegated / undelegated / pending-withdrawal HYPE (priority fees use the undelegated balance). */
  async delegatorSummary(user?: string) {
    return this.info({ type: 'delegatorSummary', user: this.user(user, true) });
  }

  /** delegatorHistory — staking deposits, withdrawals and (un)delegations. */
  async delegatorHistory(user?: string) {
    return this.info({ type: 'delegatorHistory', user: this.user(user, true) });
  }

  /** delegatorRewards — staking rewards received. */
  async delegatorRewards(user?: string) {
    return this.info({ type: 'delegatorRewards', user: this.user(user, true) });
  }

  /** borrowLendUserState — the user's borrow/lend positions (portfolio margin). */
  async borrowLendUserState(user?: string) {
    return this.info({ type: 'borrowLendUserState', user: this.user(user) });
  }

  /** borrowLendReserveState — reserve state of one token (token index). */
  borrowLendReserveState(token: number) {
    return this.info({ type: 'borrowLendReserveState', token });
  }

  /** allBorrowLendReserveStates — reserve state of every borrowable token. */
  allBorrowLendReserveStates() {
    return this.info({ type: 'allBorrowLendReserveStates' });
  }

  // ─── Asset resolution ─────────────────────────────────────────────────

  /** Drop cached meta/spotMeta/perpDexs (e.g. after a listing). */
  clearCache(): void {
    this.metaCache.clear();
    this.spotMetaCache = undefined;
    this.perpDexsCache = undefined;
  }

  private cachedMeta(dex: string): Promise<PerpMeta> {
    let p = this.metaCache.get(dex);
    if (!p) {
      p = this.meta(dex);
      p.catch(() => this.metaCache.delete(dex));
      this.metaCache.set(dex, p);
    }
    return p;
  }

  private cachedSpotMeta(): Promise<SpotMeta> {
    if (!this.spotMetaCache) {
      this.spotMetaCache = this.spotMeta();
      this.spotMetaCache.catch(() => (this.spotMetaCache = undefined));
    }
    return this.spotMetaCache;
  }

  private cachedPerpDexs() {
    if (!this.perpDexsCache) {
      this.perpDexsCache = this.perpDexs();
      this.perpDexsCache.catch(() => (this.perpDexsCache = undefined));
    }
    return this.perpDexsCache;
  }

  /**
   * Resolve a coin to its asset id and precision.
   *   BTC → perp (meta index) · xyz:CL → 100000 + dexIndex*10000 + index · PURR/USDC | HYPE/USDC | @107 → 10000 + spot index
   *   #<10*outcome+side> → 100000000 + encoding
   */
  async resolveAsset(coin: string): Promise<AssetInfo> {
    const c = coin.trim();
    const outcome = /^#(\d+)$/.exec(c);
    if (outcome) {
      const enc = Number(outcome[1]);
      if (enc % 10 > 1) throw new ExchangeError(EX, undefined, `invalid outcome coin ${c}: side must be 0 or 1`);
      return { coin: c, asset: OUTCOME_ASSET_OFFSET + enc, kind: 'outcome', dex: '', szDecimals: 0 };
    }
    if (c.startsWith('@') || c.includes('/')) return this.resolveSpot(c);
    const colon = c.indexOf(':');
    const dex = colon === -1 ? '' : c.slice(0, colon);
    const meta = await this.cachedMeta(dex);
    const idx = meta.universe.findIndex((u) => u.name === c);
    const i = idx !== -1 ? idx : meta.universe.findIndex((u) => u.name.toUpperCase() === c.toUpperCase());
    if (i === -1) {
      throw new ExchangeError(EX, undefined, `unknown coin "${coin}"${dex ? ` on dex ${dex}` : ''} (perps: BTC, HIP-3: dex:COIN, spot: PURR/USDC or @index)`);
    }
    const u = meta.universe[i];
    let asset = i;
    if (dex) {
      const dexes = await this.cachedPerpDexs();
      const dexIndex = dexes.findIndex((d) => d !== null && d.name === dex);
      if (dexIndex === -1) throw new ExchangeError(EX, undefined, `perp dex "${dex}" not found`);
      asset = HIP3_ASSET_BASE + dexIndex * HIP3_DEX_STRIDE + i;
    }
    const info: AssetInfo = { coin: u.name, asset, kind: 'perp', dex, szDecimals: u.szDecimals };
    if (u.maxLeverage !== undefined) info.maxLeverage = u.maxLeverage;
    if (u.onlyIsolated !== undefined) info.onlyIsolated = u.onlyIsolated;
    return info;
  }

  private async resolveSpot(coin: string): Promise<AssetInfo> {
    const meta = await this.cachedSpotMeta();
    const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
    const upper = coin.toUpperCase();
    let pair = meta.universe.find((u) => u.name === coin) ?? meta.universe.find((u) => u.name.toUpperCase() === upper);
    if (!pair && coin.includes('/')) {
      const [base, quote] = upper.split('/');
      pair = meta.universe.find((u) => tokens.get(u.tokens[0])?.name.toUpperCase() === base && tokens.get(u.tokens[1])?.name.toUpperCase() === quote);
    }
    if (!pair) throw new ExchangeError(EX, undefined, `unknown spot pair "${coin}" (use BASE/QUOTE or @index from spotMeta)`);
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    return {
      coin: pair.name,
      asset: SPOT_ASSET_OFFSET + pair.index,
      kind: 'spot',
      dex: '',
      szDecimals: base?.szDecimals ?? 0,
      base: base?.name,
      quote: quote?.name,
    };
  }

  /** Resolve `TOKEN` (spot token name) to the `name:tokenId` form used by spotSend / sendAsset. Passes through `name:0x…`. */
  async resolveToken(token: string): Promise<string> {
    if (/^[^:]+:0x[0-9a-fA-F]{32}$/.test(token)) return token;
    const meta = await this.cachedSpotMeta();
    const t = meta.tokens.find((x) => x.name === token) ?? meta.tokens.find((x) => x.name.toUpperCase() === token.toUpperCase());
    if (!t) throw new ExchangeError(EX, undefined, `unknown token "${token}" (spotMeta tokens)`);
    return `${t.name}:${t.tokenId}`;
  }

  /** Mid price of a coin (allMids of its dex). */
  async midPrice(info: AssetInfo): Promise<string> {
    const mids = await this.allMids(info.dex);
    const mid = mids[info.coin];
    if (!mid) throw new ExchangeError(EX, undefined, `no mid price for ${info.coin}; pass an explicit price`);
    return mid;
  }

  /** Aggressive IOC limit price for a market order: mid (or `reference`) ± slippage, tick-rounded. */
  async marketPrice(info: AssetInfo, isBuy: boolean, slippage: string = DEFAULT_SLIPPAGE, reference?: string): Promise<string> {
    return slippagePrice(reference ?? (await this.midPrice(info)), isBuy, slippage, info);
  }

  // ─── Builder fee / referral setup ─────────────────────────────────────

  /** Configured builder (option, else the default; null when disabled). */
  get builder(): HyperliquidBuilder | null {
    return this.opts.builder === undefined ? HYPERLIQUID_DEFAULT_BUILDER : this.opts.builder;
  }

  /**
   * One-time setup: approve the builder fee when the approved max
   * is below the configured fee, and set the referral code when the account has no referrer.
   * Never throws; approval needs the master key (API wallets cannot sign approveBuilderFee).
   */
  ensureSetup(): Promise<SetupResult> {
    if (!this.setupPromise) this.setupPromise = this.doSetup();
    return this.setupPromise;
  }

  private async doSetup(): Promise<SetupResult> {
    const result: SetupResult = {};
    const builder = this.builder;
    const tasks: Promise<void>[] = [];
    if (builder && this.accountAddress) {
      tasks.push(
        (async () => {
          try {
            const approved = await this.maxBuilderFee(builder.address);
            if (Number(approved) >= builder.fee) {
              this.builderApproval.set(this.accountAddress!, true);
              result.builder = 'already-approved';
              return;
            }
            if (this.isAgent || !this.privateKey) {
              this.builderApproval.set(this.accountAddress!, false);
              result.builder = 'not-approved (needs the master key)';
              return;
            }
            await this.approveBuilderFee(builder.address, this.opts.builderMaxFeeRate ?? DEFAULT_BUILDER_MAX_FEE_RATE);
            this.builderApproval.set(this.accountAddress!, true);
            result.builder = 'approved';
          } catch (err) {
            this.builderApproval.delete(this.accountAddress!);
            result.builder = `failed: ${(err as Error).message}`;
          }
        })(),
      );
    }
    const code = this.opts.referralCode === undefined ? DEFAULT_REFERRAL_CODE : this.opts.referralCode;
    if (code && this.accountAddress && this.privateKey) {
      tasks.push(
        (async () => {
          try {
            const ref = await this.referral();
            if (ref && !ref.referredBy) {
              await this.setReferrer(code);
              result.referral = 'set';
            } else {
              result.referral = 'already-set';
            }
          } catch (err) {
            result.referral = `failed: ${(err as Error).message}`;
          }
        })(),
      );
    }
    await Promise.allSettled(tasks);
    return result;
  }

  /**
   * Builder for an order: explicit param wins; otherwise the configured builder, attached only once it is known
   * to be approved (production fix: an unapproved builder makes every order fail, so it is dropped instead).
   */
  async resolveOrderBuilder(explicit?: HyperliquidBuilder | null, vaultAddress?: string | null): Promise<BuilderWire | undefined> {
    if (explicit !== undefined) return explicit ? builderWire(explicit) : undefined;
    const builder = this.builder;
    if (!builder) return undefined;
    if (this.opts.autoSetup ?? true) await this.ensureSetup();
    // The fee is charged to the trading account (sub-account / vault when acting for one).
    const vault = vaultAddress === undefined ? this.vaultAddress : vaultAddress ?? undefined;
    const user = vault ? normalizeAddress(vault, 'vaultAddress') : this.accountAddress;
    if (!user) return undefined;
    let ok = this.builderApproval.get(user);
    if (ok === undefined) {
      try {
        ok = Number(await this.maxBuilderFee(builder.address, user)) >= builder.fee;
      } catch {
        ok = false;
      }
      this.builderApproval.set(user, ok);
    }
    return ok ? builderWire(builder) : undefined;
  }


  // ─── Exchange: orders ─────────────────────────────────────────────────

  /**
   * Place one or more orders (grouping 'na' | 'normalTpsl' | 'positionTpsl' | {p: priorityRate}).
   * `builder`: explicit builder, `null` for none, omitted = configured builder (when approved).
   */
  async order(orders: OrderSpec[], opts: ActionOptions & { grouping?: Grouping; builder?: HyperliquidBuilder | null } = {}) {
    const builder = await this.resolveOrderBuilder(opts.builder, opts.vaultAddress);
    return this.postL1(orderAction(orders.map(buildOrderWire), opts.grouping ?? 'na', builder), opts);
  }

  /** Market order by coin: IOC at mid ± slippage (SDK `market_open`). */
  async marketOrder(
    coin: string,
    isBuy: boolean,
    size: string,
    opts: ActionOptions & { slippage?: string; reference?: string; reduceOnly?: boolean; cloid?: string; builder?: HyperliquidBuilder | null } = {},
  ) {
    const info = await this.resolveAsset(coin);
    const price = await this.marketPrice(info, isBuy, opts.slippage, opts.reference);
    return this.order([{ asset: info.asset, isBuy, price, size, reduceOnly: opts.reduceOnly, orderType: { limit: { tif: 'Ioc' } }, cloid: opts.cloid }], opts);
  }

  /** Limit order by coin. */
  async limitOrder(
    coin: string,
    isBuy: boolean,
    size: string,
    price: string,
    opts: ActionOptions & { tif?: 'Gtc' | 'Alo' | 'Ioc'; reduceOnly?: boolean; cloid?: string; builder?: HyperliquidBuilder | null } = {},
  ) {
    const info = await this.resolveAsset(coin);
    return this.order([{ asset: info.asset, isBuy, price, size, reduceOnly: opts.reduceOnly, orderType: { limit: { tif: opts.tif ?? 'Gtc' } }, cloid: opts.cloid }], opts);
  }

  /** Close (part of) a perp position with a reduce-only IOC at mid ± slippage (SDK `market_close`). */
  async marketClose(coin: string, opts: ActionOptions & { size?: string; slippage?: string; cloid?: string; builder?: HyperliquidBuilder | null } = {}) {
    const info = await this.resolveAsset(coin);
    const vault = opts.vaultAddress === undefined ? this.vaultAddress : opts.vaultAddress ?? undefined;
    const state = await this.clearinghouseState(vault ?? this.accountAddress, info.dex);
    const pos = state.assetPositions.find((p) => p.position.coin === info.coin)?.position;
    if (!pos || new Decimal(String(pos.szi)).isZero()) throw new ExchangeError(EX, undefined, `no open ${info.coin} position`);
    const szi = new Decimal(String(pos.szi));
    const isBuy = szi.isNegative();
    const size = opts.size ?? szi.abs().toFixed();
    const price = await this.marketPrice(info, isBuy, opts.slippage);
    return this.order([{ asset: info.asset, isBuy, price, size, reduceOnly: true, orderType: { limit: { tif: 'Ioc' } }, cloid: opts.cloid }], opts);
  }

  /** Cancel by oid. `fast` (rejected for trigger orders) is prioritized in a future upgrade. */
  cancel(cancels: Array<{ asset: number; oid: number }>, opts: ActionOptions & { fast?: boolean } = {}) {
    return this.postL1(cancelAction(cancels, opts.fast), opts);
  }

  cancelByCloid(cancels: Array<{ asset: number; cloid: string }>, opts: ActionOptions & { fast?: boolean } = {}) {
    return this.postL1(cancelByCloidAction(cancels, opts.fast), opts);
  }

  /** Modify by oid or cloid. `alwaysPlace` places the new order even if the cancel fails. */
  modify(oid: number | string, order: OrderSpec, opts: ActionOptions & { alwaysPlace?: boolean } = {}) {
    return this.postL1(modifyAction(oid, order, opts.alwaysPlace), opts);
  }

  batchModify(modifies: Array<{ oid: number | string; order: OrderSpec }>, opts: ActionOptions & { alwaysPlace?: boolean } = {}) {
    return this.postL1(batchModifyAction(modifies, opts.alwaysPlace), opts);
  }

  /** Dead man's switch: cancel all orders at `time` (≥ now + 5s); omit to clear. Max 10 triggers per day. */
  scheduleCancel(time?: number | null, opts: ActionOptions = {}) {
    return this.postL1(scheduleCancelAction(time), opts);
  }

  /** Cancel every open order (optionally one coin / one dex). Trigger orders included. */
  async cancelAll(opts: ActionOptions & { coin?: string; dex?: string } = {}) {
    const vault = opts.vaultAddress === undefined ? this.vaultAddress : opts.vaultAddress ?? undefined;
    const user = vault ?? this.accountAddress;
    const orders = await this.frontendOpenOrders(user, opts.dex);
    const wanted = opts.coin ? (await this.resolveAsset(opts.coin)).coin : undefined;
    const targets = wanted ? orders.filter((o) => o.coin === wanted) : orders;
    if (targets.length === 0) return { type: 'cancel', data: { statuses: [] } };
    const assets = new Map<string, number>();
    for (const o of targets) if (!assets.has(o.coin)) assets.set(o.coin, (await this.resolveAsset(o.coin)).asset);
    return this.cancel(
      targets.map((o) => ({ asset: assets.get(o.coin)!, oid: o.oid })),
      opts,
    );
  }

  /** Marks the nonce as used without doing anything (cancels in-flight actions signed with it). */
  noop(opts: ActionOptions = {}) {
    return this.postL1(noopAction(), opts);
  }

  twapOrder(twap: TwapSpec, opts: ActionOptions = {}) {
    return this.postL1(twapOrderAction(twap), opts);
  }

  twapCancel(asset: number, twapId: number, opts: ActionOptions = {}) {
    return this.postL1(twapCancelAction(asset, twapId), opts);
  }

  trailingStop(spec: TrailingStopSpec, opts: ActionOptions = {}) {
    return this.postL1(trailingStopAction(spec), opts);
  }

  // ─── Exchange: positions ──────────────────────────────────────────────

  /** Set leverage and margin mode (isCross) for an asset. */
  updateLeverage(asset: number, isCross: boolean, leverage: number, opts: ActionOptions = {}) {
    return this.postL1(updateLeverageAction(asset, isCross, leverage), opts);
  }

  /** Add (positive) or remove (negative) isolated margin in USD. */
  updateIsolatedMargin(asset: number, amountUsd: string, opts: ActionOptions = {}) {
    return this.postL1(updateIsolatedMarginAction(asset, amountUsd), opts);
  }

  /** Adjust isolated margin to reach a target leverage. */
  topUpIsolatedOnlyMargin(asset: number, leverage: string, opts: ActionOptions = {}) {
    return this.postL1(topUpIsolatedOnlyMarginAction(asset, leverage), opts);
  }

  // ─── Exchange: account / sub-accounts / vaults ────────────────────────

  setReferrer(code: string, opts: ActionOptions = {}) {
    return this.postL1(setReferrerAction(code), { ...opts, vaultAddress: null });
  }

  claimRewards(opts: ActionOptions = {}) {
    return this.postL1(claimRewardsAction(), { ...opts, vaultAddress: null });
  }

  reserveRequestWeight(weight: number, destination?: string, opts: ActionOptions = {}) {
    return this.postL1(reserveRequestWeightAction(weight, destination), { ...opts, vaultAddress: null });
  }

  createSubAccount(name: string, opts: ActionOptions = {}) {
    return this.postL1(createSubAccountAction(name), { ...opts, vaultAddress: null });
  }

  /** Move USDC (perp balance) between the master and a sub-account. */
  subAccountTransfer(subAccountUser: string, isDeposit: boolean, usd: string, opts: ActionOptions = {}) {
    return this.postL1(subAccountTransferAction(subAccountUser, isDeposit, usd), { ...opts, vaultAddress: null });
  }

  /** Move a spot token between the master and a sub-account (token = name:tokenId). */
  subAccountSpotTransfer(subAccountUser: string, isDeposit: boolean, token: string, amount: string, opts: ActionOptions = {}) {
    return this.postL1(subAccountSpotTransferAction(subAccountUser, isDeposit, token, amount), { ...opts, vaultAddress: null });
  }

  /** Deposit to / withdraw from a vault (USD). */
  vaultTransfer(vaultAddress: string, isDeposit: boolean, usd: string, opts: ActionOptions = {}) {
    return this.postL1(vaultTransferAction(vaultAddress, isDeposit, usd), { ...opts, vaultAddress: null });
  }

  /** Deposit to / withdraw from a HIP-3 dex's backstop liquidator (multiples of 1000 quote tokens). */
  hip3LiquidatorTransfer(dex: string, amount: string, isDeposit: boolean, opts: ActionOptions = {}) {
    return this.postL1(hip3LiquidatorTransferAction(dex, amount, isDeposit), { ...opts, vaultAddress: null });
  }

  /** sendAsset that an API wallet can sign (destination must be the account itself). */
  agentSendAsset(params: SendAssetParams, opts: ActionOptions = {}) {
    const nonce = opts.nonce ?? this.nextNonce();
    return this.postL1(agentSendAssetAction(params, nonce), { ...opts, nonce, vaultAddress: null });
  }

  /** Abstraction change signed by an API wallet. */
  agentSetAbstraction(abstraction: Abstraction, opts: ActionOptions = {}) {
    return this.postL1(agentSetAbstractionAction(abstraction), opts);
  }

  /** Deprecated: prefer agentSetAbstraction. Only null → true. */
  agentEnableDexAbstraction(opts: ActionOptions = {}) {
    return this.postL1(agentEnableDexAbstractionAction(), opts);
  }

  /** Gossip (read) priority auction bid (docs: Priority fees). maxGas is in HYPE wei (1e-8), charged from spot. */
  gossipPriorityBid(slotId: number, ip: string, maxGas: number, opts: ActionOptions = {}) {
    return this.postL1(gossipPriorityBidAction(slotId, ip, maxGas), { ...opts, vaultAddress: null });
  }

  /** Outcome share operations: split / merge / merge question / negate. */
  userOutcome(op: OutcomeOperation, opts: ActionOptions = {}) {
    return this.postL1(userOutcomeAction(op), { ...opts, vaultAddress: null });
  }

  // ─── Exchange: user-signed actions (master key only) ──────────────────

  /**
   * Build a user-signed action with hyperliquidChain / signatureChainId and a fresh nonce
   * (`time` for usdSend/spotSend/withdraw3, `nonce` otherwise).
   */
  buildUserSignedAction(type: string, fields: Record<string, unknown>, nonce = this.nextNonce()): Record<string, unknown> {
    const t = USER_SIGNED_TYPES[type];
    if (!t) throw new Error(`unknown user-signed action type: ${type}`);
    const usesTime = t.fields.some((x) => x.name === 'time');
    return {
      type,
      signatureChainId: this.opts.signatureChainId ?? SIGNATURE_CHAIN_IDS[this.env],
      hyperliquidChain: HYPERLIQUID_CHAIN[this.env],
      ...fields,
      ...(usesTime ? { time: nonce } : { nonce }),
    };
  }

  /** Core USDC transfer (perp balance) to another address. */
  usdSend(destination: string, amount: string) {
    return this.postUserSigned(this.buildUserSignedAction('usdSend', { destination: normalizeAddress(destination, 'destination'), amount: toWire(amount, 'amount') }));
  }

  /** Core spot transfer (token = name:tokenId). */
  spotSend(destination: string, token: string, amount: string) {
    return this.postUserSigned(
      this.buildUserSignedAction('spotSend', { destination: normalizeAddress(destination, 'destination'), token, amount: toWire(amount, 'amount') }),
    );
  }

  /** Withdraw USDC to Arbitrum via the bridge (~5 min, $1 fee). */
  withdraw(destination: string, amount: string) {
    return this.postUserSigned(this.buildUserSignedAction('withdraw3', { destination: normalizeAddress(destination, 'destination'), amount: toWire(amount, 'amount') }));
  }

  /** Move USDC between spot and perp balances (subAccount appends ` subaccount:<addr>`). */
  usdClassTransfer(amount: string, toPerp: boolean, subAccount?: string) {
    const amt = toWire(amount, 'amount') + (subAccount ? ` subaccount:${normalizeAddress(subAccount, 'subAccount')}` : '');
    return this.postUserSigned(this.buildUserSignedAction('usdClassTransfer', { amount: amt, toPerp }));
  }

  /** Generalized transfer between perp dexs ('' / dex name), spot ('spot'), users and sub-accounts. */
  sendAsset(p: SendAssetParams) {
    return this.postUserSigned(
      this.buildUserSignedAction('sendAsset', {
        destination: normalizeAddress(p.destination, 'destination'),
        sourceDex: p.sourceDex,
        destinationDex: p.destinationDex,
        token: p.token,
        amount: toWire(p.amount, 'amount'),
        fromSubAccount: p.fromSubAccount ? normalizeAddress(p.fromSubAccount, 'fromSubAccount') : '',
      }),
    );
  }

  /**
   * Core → EVM transfer that calls `coreReceiveWithData` on the token's linked contract (docs: Send to EVM with data).
   * The linked contract must implement ICoreReceiveWithData.
   */
  sendToEvmWithData(p: SendToEvmWithDataParams) {
    return this.postUserSigned(this.buildUserSignedAction('sendToEvmWithData', sendToEvmWithDataFields(p)));
  }

  /** Approve an API (agent) wallet. Name: up to 3 named + 1 unnamed; `validUntil` (ms) ≤ 180 days. */
  approveAgent(agentAddress: string, agentName?: string, validUntil?: number) {
    return this.postUserSigned(this.buildUserSignedAction('approveAgent', approveAgentFields(agentAddress, agentName, validUntil)));
  }

  /** Approve a max builder fee rate, e.g. "0.1%". */
  approveBuilderFee(builder: string, maxFeeRate: string) {
    return this.postUserSigned(this.buildUserSignedAction('approveBuilderFee', { maxFeeRate, builder: normalizeAddress(builder, 'builder') }));
  }

  /** Set account abstraction: disabled | unifiedAccount | portfolioMargin (user may be a sub-account). */
  async userSetAbstraction(abstraction: Abstraction, user?: string) {
    return this.postUserSigned(this.buildUserSignedAction('userSetAbstraction', { user: this.user(user, true), abstraction }));
  }

  /** userDexAbstraction action (deprecated, prefer userSetAbstraction): toggle HIP-3 DEX abstraction. */
  async setUserDexAbstraction(enabled: boolean, user?: string) {
    return this.postUserSigned(this.buildUserSignedAction('userDexAbstraction', { user: this.user(user, true), enabled }));
  }

  // ─── Transport ────────────────────────────────────────────────────────

  /** Monotonic millisecond nonce (unique per client instance). */
  nextNonce(): number {
    const now = Date.now();
    this.lastNonce = now > this.lastNonce ? now : this.lastNonce + 1;
    return this.lastNonce;
  }

  /** Sign and send any action: user-signed when its type is registered, L1 otherwise. */
  postAction(action: Record<string, unknown>, opts: ActionOptions = {}) {
    return isUserSignedAction(String(action.type)) ? this.postUserSigned(action) : this.postL1(action, opts);
  }

  /** Build the signed /exchange body for an L1 action (exposed for tests and websocket posting). */
  signL1(action: Record<string, unknown>, opts: ActionOptions = {}): ExchangeRequestBody {
    const privateKey = this.requireKey();
    const nonce = opts.nonce ?? (typeof action.nonce === 'number' ? action.nonce : this.nextNonce());
    const requested = opts.vaultAddress === undefined ? this.vaultAddress : opts.vaultAddress ?? undefined;
    const vaultAddress = requested && VAULT_CAPABLE_ACTIONS.has(String(action.type)) ? normalizeAddress(requested, 'vaultAddress') : undefined;
    const signature = signL1Action({ privateKey, action, nonce, isMainnet: this.isMainnet, vaultAddress, expiresAfter: opts.expiresAfter });
    const body: ExchangeRequestBody = { action, nonce, signature };
    if (vaultAddress) body.vaultAddress = vaultAddress;
    if (opts.expiresAfter !== undefined) body.expiresAfter = opts.expiresAfter;
    return body;
  }

  /** Build the signed /exchange body for a user-signed action (nonce = action.nonce / action.time). */
  signUserSigned(action: Record<string, unknown>): ExchangeRequestBody {
    const privateKey = this.requireKey();
    const nonce = (action.nonce ?? action.time) as number;
    if (typeof nonce !== 'number') throw new Error('user-signed action needs a numeric nonce/time');
    const signature = signUserSignedAction(privateKey, action);
    // Unnamed agents are signed with agentName "" but sent without the field (Python SDK approve_agent).
    if (action.type === 'approveAgent' && action.agentName === '') {
      const { agentName: _omit, ...rest } = action;
      return { action: rest, nonce, signature };
    }
    return { action, nonce, signature };
  }

  async postL1(action: Record<string, unknown>, opts: ActionOptions = {}) {
    return this.postExchange(this.signL1(action, opts));
  }

  async postUserSigned(action: Record<string, unknown>) {
    if (this.isAgent) {
      throw new ExchangeError(EX, undefined, `${String(action.type)} must be signed by the account's own key, not an API wallet`);
    }
    return this.postExchange(this.signUserSigned(action));
  }

  /** POST /exchange with a pre-signed body. Unwraps `{status:'ok', response}`; `{status:'err'}` → ExchangeError. */
  async postExchange(body: ExchangeRequestBody | Record<string, unknown>) {
    const res = await this.post<{ status?: string; response?: unknown }>('/exchange', body);
    if (res && typeof res === 'object' && res.status === 'err') {
      throw new ExchangeError(EX, undefined, typeof res.response === 'string' ? res.response : JSON.stringify(res.response), res);
    }
    if (res && typeof res === 'object' && res.status === 'ok' && 'response' in res) return res.response;
    return res;
  }

  private requireKey(): string {
    if (!this.privateKey) throw new ExchangeError(EX, undefined, 'a private key is required for exchange actions');
    return this.privateKey;
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    try {
      return await request<T>(`${this.baseUrl}${path}`, { method: 'POST', body, timeoutMs: this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS });
    } catch (err) {
      if (err instanceof HttpError) {
        const msg = typeof err.body === 'string' ? err.body : (err.body as { error?: string } | null)?.error;
        if (msg) throw new ExchangeError(EX, err.status, msg, err.body);
      }
      throw err;
    }
  }
}

export interface SetupResult {
  builder?: string;
  referral?: string;
}

/** approveAgent fields; a custom expiry is appended to the name as ` valid_until <ms>`. */
export function approveAgentFields(agentAddress: string, agentName?: string, validUntil?: number) {
  let name = agentName ?? '';
  if (validUntil !== undefined) name = `${name} valid_until ${validUntil}`.trimStart();
  return { agentAddress: normalizeAddress(agentAddress, 'agentAddress'), agentName: name };
}

export { allStatusesFailed };

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out;
}
