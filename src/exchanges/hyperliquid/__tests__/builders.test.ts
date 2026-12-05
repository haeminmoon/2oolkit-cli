import { describe, expect, it } from 'vitest';
import {
  agentSendAssetAction,
  allStatusesFailed,
  batchModifyAction,
  cancelAction,
  cancelByCloidAction,
  hip3LiquidatorTransferAction,
  modifyAction,
  priceIssue,
  reserveRequestWeightAction,
  roundPrice,
  scheduleCancelAction,
  sizeIssue,
  slippagePrice,
  statusErrors,
  subAccountSpotTransferAction,
  topUpIsolatedOnlyMarginAction,
  trailingStopAction,
  twapOrderAction,
  updateIsolatedMarginAction,
  userOutcomeAction,
  vaultTransferAction,
  agentSetAbstractionAction,
} from '../actions';
import { approveAgentFields } from '../client';
import { candleWindow, universeIndex } from '../commands/market';
import { buildOrderRequest, buildOrderSpec } from '../commands/order-builder';
import { actionOptions, parseSettings } from '../commands/shared';
import type { AssetInfo } from '../types';

const BTC: AssetInfo = { coin: 'BTC', asset: 0, kind: 'perp', dex: '', szDecimals: 5, maxLeverage: 40 };
const ETH: AssetInfo = { coin: 'ETH', asset: 1, kind: 'perp', dex: '', szDecimals: 4 };
const HYPE_SPOT: AssetInfo = { coin: '@107', asset: 10107, kind: 'spot', dex: '', szDecimals: 2, base: 'HYPE', quote: 'USDC' };
const XYZ_CL: AssetInfo = { coin: 'xyz:CL', asset: 110029, kind: 'perp', dex: 'xyz', szDecimals: 3 };

describe('tick and lot size (docs examples)', () => {
  it('perp prices: 5 significant figures, 6 - szDecimals decimals, integers always ok', () => {
    const p0 = { kind: 'perp' as const, szDecimals: 0 };
    expect(priceIssue('1234.5', p0)).toBeUndefined();
    expect(priceIssue('1234.56', p0)).toMatch(/significant/);
    expect(priceIssue('0.001234', p0)).toBeUndefined();
    expect(priceIssue('0.0012345', p0)).toMatch(/decimals/);
    expect(priceIssue('0.01234', { kind: 'perp', szDecimals: 1 })).toBeUndefined();
    expect(priceIssue('0.012345', { kind: 'perp', szDecimals: 1 })).toMatch(/decimals/);
    expect(priceIssue('123456', p0)).toBeUndefined();
  });
  it('spot prices: 8 - szDecimals decimals', () => {
    expect(priceIssue('0.0001234', { kind: 'spot', szDecimals: 0 })).toBeUndefined();
    expect(priceIssue('0.0001234', { kind: 'spot', szDecimals: 1 })).toBeUndefined();
    expect(priceIssue('0.0001234', { kind: 'spot', szDecimals: 3 })).toMatch(/decimals/);
  });
  it('sizes: at most szDecimals', () => {
    expect(sizeIssue('1.001', { szDecimals: 3 })).toBeUndefined();
    expect(sizeIssue('1.0001', { szDecimals: 3 })).toMatch(/szDecimals/);
  });
  it('rounds like the SDK slippage price', () => {
    expect(slippagePrice('50493.5', true, '0.05', BTC)).toBe('53018');
    expect(slippagePrice('50493.5', false, '0.05', BTC)).toBe('47969');
    expect(slippagePrice('61.4255', true, '0.05', HYPE_SPOT)).toBe('64.497');
    expect(roundPrice('123456.7', BTC)).toBe('123457');
    expect(roundPrice('0.000123456', { kind: 'spot', szDecimals: 0 })).toBe('0.00012346');
  });
});

describe('order flags → OrderSpec', () => {
  it('limit defaults to GTC and maps tif', () => {
    expect(buildOrderSpec({ side: 'buy', type: 'limit', qty: '0.001', price: '50000' }, BTC)).toEqual({
      asset: 0,
      isBuy: true,
      size: '0.001',
      price: '50000',
      reduceOnly: false,
      cloid: undefined,
      orderType: { limit: { tif: 'Gtc' } },
    });
    expect(buildOrderSpec({ side: 'sell', type: 'limit', qty: '1', price: '82.5', tif: 'alo' }, XYZ_CL).orderType).toEqual({ limit: { tif: 'Alo' } });
  });
  it('market = IOC at mid ± slippage; explicit price wins', () => {
    const spec = buildOrderSpec({ side: 'sell', type: 'market', qty: '0.5', slippage: '0.01' }, ETH, '1546.5');
    expect(spec).toMatchObject({ isBuy: false, price: '1531', orderType: { limit: { tif: 'Ioc' } } });
    expect(buildOrderSpec({ side: 'buy', type: 'market', qty: '0.5', price: '1600' }, ETH).price).toBe('1600');
    expect(() => buildOrderSpec({ side: 'buy', type: 'market', qty: '0.5' }, ETH)).toThrow(/mid price/);
  });
  it('trigger types', () => {
    expect(buildOrderSpec({ side: 'sell', type: 'stop-market', qty: '0.1', triggerPrice: '1400', reduceOnly: true }, ETH)).toMatchObject({
      price: '1330',
      reduceOnly: true,
      orderType: { trigger: { triggerPx: '1400', isMarket: true, tpsl: 'sl' } },
    });
    expect(buildOrderSpec({ side: 'buy', type: 'take-profit-limit', qty: '0.1', triggerPrice: '1400', price: '1401' }, ETH).orderType).toEqual({
      trigger: { triggerPx: '1400', isMarket: false, tpsl: 'tp' },
    });
    expect(() => buildOrderSpec({ side: 'buy', type: 'stop-limit', qty: '0.1', triggerPrice: '1400' }, ETH)).toThrow(/--price/);
    expect(() => buildOrderSpec({ side: 'buy', type: 'stop-market', qty: '0.1' }, ETH)).toThrow(/--trigger-price/);
  });
  it('rejects or rounds bad precision', () => {
    expect(() => buildOrderSpec({ side: 'buy', type: 'limit', qty: '0.001', price: '50000.5' }, BTC)).toThrow(/significant/);
    expect(() => buildOrderSpec({ side: 'buy', type: 'limit', qty: '0.000001', price: '50000' }, BTC)).toThrow(/szDecimals/);
    expect(buildOrderSpec({ side: 'buy', type: 'limit', qty: '0.0012345', price: '50000.5', round: true }, BTC)).toMatchObject({ price: '50001', size: '0.00123' });
  });
  it('bracket: entry + reduce-only TP/SL on the opposite side, grouping normalTpsl', () => {
    const { orders, grouping } = buildOrderRequest({ side: 'buy', type: 'limit', qty: '0.01', price: '1500', tp: '1700', sl: '1400' }, ETH);
    expect(grouping).toBe('normalTpsl');
    expect(orders).toHaveLength(3);
    expect(orders[1]).toMatchObject({ isBuy: false, reduceOnly: true, size: '0.01', orderType: { trigger: { tpsl: 'tp', triggerPx: '1700' } } });
    expect(orders[2]).toMatchObject({ isBuy: false, reduceOnly: true, orderType: { trigger: { tpsl: 'sl', triggerPx: '1400' } } });
  });
  it('priority grouping', () => {
    expect(buildOrderRequest({ side: 'buy', type: 'limit', tif: 'ioc', qty: '0.01', price: '1500', priority: 1000 }, ETH).grouping).toEqual({ p: 1000 });
    expect(() => buildOrderRequest({ side: 'buy', type: 'limit', qty: '0.01', price: '1500', priority: 1, tp: '1700' }, ETH)).toThrow(/priority/);
  });
});

describe('action builders keep the server field order', () => {
  const json = (v: unknown) => JSON.stringify(v);
  it('cancel / cancelByCloid omit f unless fast', () => {
    expect(json(cancelAction([{ asset: 1, oid: 2 }]))).toBe('{"type":"cancel","cancels":[{"a":1,"o":2}]}');
    expect(json(cancelAction([{ asset: 1, oid: 2 }], true))).toBe('{"type":"cancel","cancels":[{"a":1,"o":2}],"f":true}');
    expect(json(cancelByCloidAction([{ asset: 0, cloid: '0x0000000000000000000000000000000A' }]))).toBe(
      '{"type":"cancelByCloid","cancels":[{"asset":0,"cloid":"0x0000000000000000000000000000000a"}]}',
    );
  });
  it('modify / batchModify (oid or cloid, a only when alwaysPlace)', () => {
    const order = { asset: 0, isBuy: true, price: '50000.0', size: '0.0010', orderType: { limit: { tif: 'Gtc' as const } } };
    expect(json(modifyAction(5, order))).toBe('{"type":"modify","oid":5,"order":{"a":0,"b":true,"p":"50000","s":"0.001","r":false,"t":{"limit":{"tif":"Gtc"}}}}');
    expect(json(modifyAction('7', order, true))).toMatch(/"oid":7,.*"a":true}$/);
    expect(json(batchModifyAction([{ oid: '0x00000000000000000000000000000001', order }]))).toMatch(/^{"type":"batchModify","modifies":\[{"oid":"0x0+1","order"/);
  });
  it('scheduleCancel, leverage margin, twap, trailing stop', () => {
    expect(json(scheduleCancelAction())).toBe('{"type":"scheduleCancel"}');
    expect(json(scheduleCancelAction(123))).toBe('{"type":"scheduleCancel","time":123}');
    expect(updateIsolatedMarginAction(3, '-12.5')).toEqual({ type: 'updateIsolatedMargin', asset: 3, isBuy: true, ntli: -12_500_000 });
    expect(json(topUpIsolatedOnlyMarginAction(3, '5.0'))).toBe('{"type":"topUpIsolatedOnlyMargin","asset":3,"leverage":"5"}');
    expect(json(twapOrderAction({ asset: 1, isBuy: false, size: '2.50', minutes: 30, randomize: true }))).toBe(
      '{"type":"twapOrder","twap":{"a":1,"b":false,"s":"2.5","r":false,"m":30,"t":true}}',
    );
    expect(json(trailingStopAction({ asset: 0, isBuy: false, size: '0.1', retracement: { pct: '1.50' } }))).toBe(
      '{"type":"trailingStop","asset":0,"isBuy":false,"sz":"0.1","reduceOnly":false,"retracement":{"pct":"1.5%"},"activationPx":null}',
    );
  });
  it('transfers and misc', () => {
    expect(vaultTransferAction('0xDFC24B077BC1425AD1DEA75BCB6F8158E10DF303', true, '10.5')).toEqual({
      type: 'vaultTransfer',
      vaultAddress: '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
      isDeposit: true,
      usd: 10_500_000,
    });
    expect(json(subAccountSpotTransferAction('0x1d9470d4b963f552e6f671a81619d395877bf409', false, 'PURR:0xc4bf3f870c0e9465323c0b6ed28096c2', '1.0'))).toBe(
      '{"type":"subAccountSpotTransfer","subAccountUser":"0x1d9470d4b963f552e6f671a81619d395877bf409","isDeposit":false,"token":"PURR:0xc4bf3f870c0e9465323c0b6ed28096c2","amount":"1"}',
    );
    expect(hip3LiquidatorTransferAction('xyz', '2000', true)).toEqual({ type: 'hip3LiquidatorTransfer', dex: 'xyz', ntl: 2_000_000_000, isDeposit: true });
    expect(() => hip3LiquidatorTransferAction('xyz', '1500', true)).toThrow(/multiple of 1000/);
    expect(json(reserveRequestWeightAction(10))).toBe('{"type":"reserveRequestWeight","weight":10}');
    expect(agentSetAbstractionAction('portfolioMargin')).toEqual({ type: 'agentSetAbstraction', abstraction: 'p' });
    expect(userOutcomeAction({ mergeOutcome: { outcome: 3, amount: null } })).toEqual({ type: 'userOutcome', mergeOutcome: { outcome: 3, amount: null } });
    expect(Object.keys(agentSendAssetAction({ destination: '0x1d9470d4b963f552e6f671a81619d395877bf409', sourceDex: '', destinationDex: 'spot', token: 'USDC:0x6d1e7cde53ba9467b783cb7c530ce054', amount: '5' }, 9))).toEqual([
      'type',
      'destination',
      'sourceDex',
      'destinationDex',
      'token',
      'amount',
      'fromSubAccount',
      'nonce',
    ]);
    expect(approveAgentFields('0x1d9470d4b963f552e6f671a81619d395877bf409', 'bot', 1800000000000)).toEqual({
      agentAddress: '0x1d9470d4b963f552e6f671a81619d395877bf409',
      agentName: 'bot valid_until 1800000000000',
    });
  });
});

describe('responses', () => {
  it('collects per-order errors', () => {
    const r = { type: 'order', data: { statuses: [{ resting: { oid: 1 } }, { error: 'Order must have minimum value of $10.' }] } };
    expect(statusErrors(r)).toEqual(['Order must have minimum value of $10.']);
    expect(allStatusesFailed(r)).toBe(false);
    expect(allStatusesFailed({ type: 'twapOrder', data: { status: { error: 'Invalid TWAP duration' } } })).toBe(true);
    expect(allStatusesFailed({ type: 'default' })).toBe(false);
  });
});

describe('settings', () => {
  it('defaults to the built-in builder / referral and mainnet', () => {
    const s = parseSettings({ env: 'mainnet', builderAddress: '0x49f9293df6c85a86dacc2677032a92d86c7bc828', builderFee: '1', builderMaxFeeRate: '0.1%', referralCode: 'MOON333', autoSetup: 'true' });
    expect(s).toMatchObject({ env: 'mainnet', builder: { address: '0x49f9293df6c85a86dacc2677032a92d86c7bc828', fee: 1 }, referralCode: 'MOON333', autoSetup: true });
  });
  it('disables builder / referral / setup and accepts env aliases', () => {
    const s = parseSettings({ env: 'test', builderAddress: 'none', referralCode: 'off', autoSetup: 'false' });
    expect(s).toMatchObject({ env: 'testnet', builder: null, referralCode: null, autoSetup: false });
    expect(() => parseSettings({ env: 'devnet' })).toThrow(/env/);
    expect(() => parseSettings({ builderAddress: '0x12' })).toThrow(/builderAddress/);
  });
  it('resolves --vault against the configured sub-account', () => {
    const s = parseSettings({ subAccountAddress: '0x1D9470D4B963F552E6F671A81619D395877BF409', builderAddress: 'none' });
    expect(actionOptions({}, s).vaultAddress).toBe('0x1d9470d4b963f552e6f671a81619d395877bf409');
    expect(actionOptions({ vault: 'none' }, s).vaultAddress).toBeNull();
    expect(actionOptions({ vault: '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303', expiresAfter: 5 }, s)).toEqual({
      vaultAddress: '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
      expiresAfter: 5,
    });
  });
});

describe('market helpers', () => {
  it('universe index from asset ids', () => {
    expect(universeIndex(BTC)).toBe(0);
    expect(universeIndex(XYZ_CL)).toBe(29);
  });
  it('candle window from limit', () => {
    expect(candleWindow('1h', { limit: 3 }, 10_000_000)).toEqual({ startTime: 10_000_000 - 3 * 3_600_000, endTime: 10_000_000, limit: 3 });
    expect(candleWindow('1m', { start: 5, end: 9 })).toEqual({ startTime: 5, endTime: 9, limit: 500 });
  });
});
