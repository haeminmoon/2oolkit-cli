import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HyperliquidClient } from '../client';

/**
 * Every info request body against the parameter tables of the docs (Info endpoint, Perpetuals, Spot pages; Priority fees;
 * HIP-3 → User star state) and, for SDK-only requests, the Python/TS SDK bodies. Optional params are omitted when unset.
 */

const U = '0x1d9470d4b963f552e6f671a81619d395877bf409';
const V = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';
const B = '0x49f9293df6c85a86dacc2677032a92d86c7bc828';
let bodies: Array<Record<string, unknown>>;

beforeEach(() => {
  bodies = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return new Response('[]', { status: 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('info request bodies match the documented parameters', () => {
  const c = new HyperliquidClient({ walletAddress: U });
  const r = { startTime: 1, endTime: 2 };
  const cases: Array<[string, () => Promise<unknown>, Record<string, unknown>]> = [
    // Info endpoint page
    ['allMids', () => c.allMids(), { type: 'allMids' }],
    ['allMids dex', () => c.allMids('xyz'), { type: 'allMids', dex: 'xyz' }],
    ['openOrders', () => c.openOrders(undefined, 'xyz'), { type: 'openOrders', user: U, dex: 'xyz' }],
    ['frontendOpenOrders', () => c.frontendOpenOrders(), { type: 'frontendOpenOrders', user: U }],
    ['userFills', () => c.userFills({ aggregateByTime: true }), { type: 'userFills', user: U, aggregateByTime: true }],
    ['userFillsByTime', () => c.userFillsByTime({ startTime: 1 }), { type: 'userFillsByTime', user: U, startTime: 1 }],
    ['userRateLimit', () => c.userRateLimit(), { type: 'userRateLimit', user: U }],
    ['orderStatus oid', () => c.orderStatus(77), { type: 'orderStatus', user: U, oid: 77 }],
    ['l2Book', () => c.l2Book('ETH', { nSigFigs: 5, mantissa: 2 }), { type: 'l2Book', coin: 'ETH', nSigFigs: 5, mantissa: 2 }],
    ['candleSnapshot', () => c.candleSnapshot({ coin: 'xyz:XYZ100', interval: '15m', ...r }), { type: 'candleSnapshot', req: { coin: 'xyz:XYZ100', interval: '15m', startTime: 1, endTime: 2 } }],
    ['maxBuilderFee', () => c.maxBuilderFee(B), { type: 'maxBuilderFee', user: U, builder: B }],
    ['historicalOrders', () => c.historicalOrders(), { type: 'historicalOrders', user: U }],
    ['userTwapSliceFills', () => c.userTwapSliceFills(), { type: 'userTwapSliceFills', user: U }],
    ['subAccounts', () => c.subAccounts(), { type: 'subAccounts', user: U }],
    ['vaultDetails', () => c.vaultDetails(V, U), { type: 'vaultDetails', vaultAddress: V, user: U }],
    ['vaultDetails no user', () => c.vaultDetails(V), { type: 'vaultDetails', vaultAddress: V }],
    ['userVaultEquities', () => c.userVaultEquities(), { type: 'userVaultEquities', user: U }],
    ['userRole', () => c.userRole(), { type: 'userRole', user: U }],
    ['portfolio', () => c.portfolio(), { type: 'portfolio', user: U }],
    ['referral', () => c.referral(), { type: 'referral', user: U }],
    ['userFees', () => c.userFees(), { type: 'userFees', user: U }],
    ['delegations', () => c.delegations(), { type: 'delegations', user: U }],
    ['delegatorSummary', () => c.delegatorSummary(), { type: 'delegatorSummary', user: U }],
    ['delegatorHistory', () => c.delegatorHistory(), { type: 'delegatorHistory', user: U }],
    ['delegatorRewards', () => c.delegatorRewards(), { type: 'delegatorRewards', user: U }],
    ['userDexAbstraction', () => c.userDexAbstraction(), { type: 'userDexAbstraction', user: U }],
    ['userAbstraction', () => c.userAbstraction(), { type: 'userAbstraction', user: U }],
    ['borrowLendUserState', () => c.borrowLendUserState(), { type: 'borrowLendUserState', user: U }],
    ['borrowLendReserveState', () => c.borrowLendReserveState(0), { type: 'borrowLendReserveState', token: 0 }],
    ['allBorrowLendReserveStates', () => c.allBorrowLendReserveStates(), { type: 'allBorrowLendReserveStates' }],
    ['approvedBuilders', () => c.approvedBuilders(), { type: 'approvedBuilders', user: U }],
    // Perpetuals page
    ['perpDexs', () => c.perpDexs(), { type: 'perpDexs' }],
    ['meta', () => c.meta('xyz'), { type: 'meta', dex: 'xyz' }],
    ['metaAndAssetCtxs', () => c.metaAndAssetCtxs(), { type: 'metaAndAssetCtxs' }],
    ['clearinghouseState', () => c.clearinghouseState(V), { type: 'clearinghouseState', user: V }],
    ['userFunding', () => c.userFunding(r), { type: 'userFunding', user: U, startTime: 1, endTime: 2 }],
    ['userNonFundingLedgerUpdates', () => c.userNonFundingLedgerUpdates({ startTime: 1 }), { type: 'userNonFundingLedgerUpdates', user: U, startTime: 1 }],
    ['fundingHistory', () => c.fundingHistory({ coin: 'ETH', ...r }), { type: 'fundingHistory', coin: 'ETH', startTime: 1, endTime: 2 }],
    ['predictedFundings', () => c.predictedFundings(), { type: 'predictedFundings' }],
    ['perpsAtOpenInterestCap', () => c.perpsAtOpenInterestCap('xyz'), { type: 'perpsAtOpenInterestCap', dex: 'xyz' }],
    ['perpDeployAuctionStatus', () => c.perpDeployAuctionStatus(), { type: 'perpDeployAuctionStatus' }],
    ['activeAssetData', () => c.activeAssetData('ETH'), { type: 'activeAssetData', user: U, coin: 'ETH' }],
    ['perpDexLimits', () => c.perpDexLimits('xyz'), { type: 'perpDexLimits', dex: 'xyz' }],
    ['perpDexStatus first dex', () => c.perpDexStatus(''), { type: 'perpDexStatus', dex: '' }],
    ['allPerpMetas', () => c.allPerpMetas(), { type: 'allPerpMetas' }],
    ['perpAnnotation', () => c.perpAnnotation('BTC'), { type: 'perpAnnotation', coin: 'BTC' }],
    ['perpCategories', () => c.perpCategories(), { type: 'perpCategories' }],
    ['perpConciseAnnotations', () => c.perpConciseAnnotations(), { type: 'perpConciseAnnotations' }],
    // Spot page
    ['spotMeta', () => c.spotMeta(), { type: 'spotMeta' }],
    ['spotMetaAndAssetCtxs', () => c.spotMetaAndAssetCtxs(), { type: 'spotMetaAndAssetCtxs' }],
    ['spotClearinghouseState', () => c.spotClearinghouseState(), { type: 'spotClearinghouseState', user: U }],
    ['spotDeployState', () => c.spotDeployState(), { type: 'spotDeployState', user: U }],
    ['spotPairDeployAuctionStatus', () => c.spotPairDeployAuctionStatus(), { type: 'spotPairDeployAuctionStatus' }],
    ['tokenDetails', () => c.tokenDetails('0x00000000000000000000000000000000'), { type: 'tokenDetails', tokenId: '0x00000000000000000000000000000000' }],
    ['outcomeMeta', () => c.outcomeMeta(), { type: 'outcomeMeta' }],
    ['outcomeTemplates', () => c.outcomeTemplates(), { type: 'outcomeTemplates' }],
    ['settledOutcome', () => c.settledOutcome(5), { type: 'settledOutcome', outcome: 5 }],
    ['outcomeDeployerLimits', () => c.outcomeDeployerLimits('v'), { type: 'outcomeDeployerLimits', venue: 'v' }],
    // Other pages and SDK-only requests
    ['gossipPriorityAuctionStatus', () => c.gossipPriorityAuctionStatus(), { type: 'gossipPriorityAuctionStatus' }],
    ['userStarState', () => c.userStarState(), { type: 'userStarState', user: U }],
    ['recentTrades', () => c.recentTrades('BTC'), { type: 'recentTrades', coin: 'BTC' }],
    ['twapHistory', () => c.twapHistory(), { type: 'twapHistory', user: U }],
    ['userTwapSliceFillsByTime', () => c.userTwapSliceFillsByTime(r), { type: 'userTwapSliceFillsByTime', user: U, startTime: 1, endTime: 2 }],
    ['exchangeStatus', () => c.exchangeStatus(), { type: 'exchangeStatus' }],
    ['extraAgents', () => c.extraAgents(), { type: 'extraAgents', user: U }],
    ['userToMultiSigSigners', () => c.userToMultiSigSigners(), { type: 'userToMultiSigSigners', user: U }],
    ['leadingVaults', () => c.leadingVaults(), { type: 'leadingVaults', user: U }],
  ];
  for (const [name, call, body] of cases) {
    it(name, async () => {
      await call();
      expect(bodies).toEqual([body]);
    });
  }

  it('addresses are lowercased; an address is required for user reads', async () => {
    await c.clearinghouseState(V.toUpperCase().replace('0X', '0x'));
    expect(bodies[0].user).toBe(V);
    await expect(new HyperliquidClient().userFees()).rejects.toThrow(/user address is required/);
  });
});
