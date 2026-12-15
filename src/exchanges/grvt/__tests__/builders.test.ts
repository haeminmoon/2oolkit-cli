import { describe, expect, it } from 'vitest';
import {
  accountSelector,
  buildBracketOrders,
  buildGrvtOrder,
  buildTpslOrders,
  buildTransferRequest,
  buildVaultBurnRequest,
  buildVaultInvestRequest,
  buildVaultRedeemRequest,
  buildWithdrawalRequest,
  candleSelector,
  formatScaled,
  inferGateway,
  isPlainPath,
  isReadRoute,
  kindParams,
  marketSelector,
  normalizePath,
  rangeParams,
  resolveCandleInterval,
  resolveKind,
  resolveTimeInForce,
  toList,
  toNanos,
  unwrapResult,
  validateBulkCreate,
} from '../builders';
import { resolveGrvtEnv } from '../constants';
import { builderPermissions } from '../commands/account';
import { chaseOrderFromFlags } from '../commands/order';
import { orderInputFromFlags } from '../commands/shared';
import { assertBridgeQuoteWithinRequest, bridgeQuoteFromFlags, transferInputFromFlags } from '../commands/wallet';
import { subscribeParams } from '../ws';

const SUB = '8289849667772468';
// a tag an account chose (one of the documented BrokerTags); without one no tag is sent, see the client tests
const ctx = { subAccountId: SUB, broker: 'ORIGAMI', nowMs: 1_700_000_000_000 };

describe('grvt order builder', () => {
  it('metadata.broker: the order’s own tag wins over the client’s, and a word that means none is no tag', () => {
    const order = { instrument: 'BTC_USDT_Perp', side: 'buy' as const, size: '0.01', price: '60000' };
    const tagOf = (input: { broker?: string }, clientBroker?: string) => buildGrvtOrder({ ...order, ...input }, { ...ctx, broker: clientBroker }).metadata.broker;
    expect(tagOf({}, 'ORIGAMI')).toBe('ORIGAMI');
    expect(tagOf({ broker: 'COIN_ROUTES' }, 'ORIGAMI')).toBe('COIN_ROUTES');
    expect(tagOf({}, undefined)).toBeUndefined();
    for (const word of ['none', 'NONE', ' off ', 'false', '0', '-', '']) {
      expect(tagOf({ broker: word }, 'ORIGAMI'), `order says ${JSON.stringify(word)}`).toBeUndefined();
      expect(tagOf({}, word), `client says ${JSON.stringify(word)}`).toBeUndefined();
    }
  });

  it('limit order → wire order with broker tag, 28-day expiry and API-range client id', () => {
    const o = buildGrvtOrder({ instrument: 'BTC_USDT_Perp', side: 'buy', size: '0.01', price: '60000', postOnly: true }, ctx);
    expect(o).toMatchObject({
      sub_account_id: SUB,
      is_market: false,
      time_in_force: 'GOOD_TILL_TIME',
      post_only: true,
      reduce_only: false,
      legs: [{ instrument: 'BTC_USDT_Perp', size: '0.01', limit_price: '60000', is_buying_asset: true }],
      metadata: { broker: 'ORIGAMI' },
    });
    expect(BigInt(o.signature!.expiration!)).toBe(BigInt(1_700_000_000_000 + 28 * 24 * 3600 * 1000) * 1_000_000n);
    expect(BigInt(o.metadata.client_order_id) >= 1n << 63n).toBe(true);
    // an order that cannot rest (market, IOC, FOK) is signed for ten minutes, not for 28 days
    const tenMinutes = BigInt(1_700_000_000_000 + 10 * 60 * 1000) * 1_000_000n;
    const base = { instrument: 'BTC_USDT_Perp', side: 'buy' as const, size: '0.01' };
    const market = buildGrvtOrder({ ...base, type: 'market' }, ctx);
    const ioc = buildGrvtOrder({ ...base, price: '60000', timeInForce: 'IMMEDIATE_OR_CANCEL' }, ctx);
    const fok = buildGrvtOrder({ ...base, price: '60000', timeInForce: 'FILL_OR_KILL' }, ctx);
    expect([market.is_market, ioc.time_in_force, fok.time_in_force]).toEqual([true, 'IMMEDIATE_OR_CANCEL', 'FILL_OR_KILL']);
    for (const order of [market, ioc, fok]) expect(BigInt(order.signature!.expiration!)).toBe(tenMinutes);
    // a caller cannot stretch it either; an expiration given outright is the caller's own
    const stretched = buildGrvtOrder({ ...base, price: '60000', timeInForce: 'IMMEDIATE_OR_CANCEL' }, { ...ctx, orderTtlMs: 20 * 24 * 3600 * 1000 });
    expect(BigInt(stretched.signature!.expiration!)).toBe(tenMinutes);
    expect(buildGrvtOrder({ ...base, type: 'market', expiration: '1700000001000000000' }, ctx).signature!.expiration).toBe('1700000001000000000');
    expect(o.builder).toBeUndefined();
  });

  it('market order has no limit price; market + price is rejected; stable-funding perps need the price bound', () => {
    const m = buildGrvtOrder({ instrument: 'ETH_USDT_Perp', side: 'sell', size: '0.25', type: 'market', reduceOnly: true }, ctx);
    expect(m.is_market).toBe(true);
    expect(m.legs[0]).toEqual({ instrument: 'ETH_USDT_Perp', size: '0.25', is_buying_asset: false });
    expect(m.reduce_only).toBe(true);
    expect(() => buildGrvtOrder({ instrument: 'ETH_USDT_Perp', side: 'sell', size: '1', type: 'market', price: '1' }, ctx)).toThrow(/2020/);
    // create_order: "On STABLE_PERP a slippage bound is mandatory: limit_price must carry the signed bound"; 7711 without it.
    expect(buildGrvtOrder({ instrument: 'XAU_USDC_SFP', side: 'buy', size: '1', type: 'market', price: '4000' }, ctx).legs[0].limit_price).toBe('4000');
    expect(() => buildGrvtOrder({ instrument: 'XAU_USDC_SFP', side: 'buy', size: '1', type: 'market' }, ctx)).toThrow(/7711/);
  });

  it('rpi alias and RFQ acceptance metadata', () => {
    expect(resolveTimeInForce('rpi')).toBe('RETAIL_PRICE_IMPROVEMENT');
    const o = buildGrvtOrder(orderInputFromFlags({ symbol: 'XAU_USDC_SFP', side: 'buy', qty: '1', price: '4000', tif: 'ioc', rfqId: '77' }), ctx);
    expect(o.metadata.rfq_id).toBe('77');
    expect(o.time_in_force).toBe('IMMEDIATE_OR_CANCEL');
  });

  it('TP/SL trigger metadata, slippage protection and builder fields', () => {
    const o = buildGrvtOrder(
      {
        instrument: 'BTC_USDT_Perp',
        side: 'sell',
        size: '0.01',
        price: '70000',
        timeInForce: 'IMMEDIATE_OR_CANCEL',
        slippageBps: 50,
        trigger: { type: 'TAKE_PROFIT', triggerPrice: '69000', triggerBy: 'MARK', closePosition: true },
        builder: '0x2222222222222222222222222222222222222222',
        builderFee: '0.001',
        broker: '',
      },
      ctx,
    );
    expect(o.metadata.trigger).toEqual({
      trigger_type: 'TAKE_PROFIT',
      tpsl: { trigger_by: 'MARK', trigger_price: '69000', close_position: true, is_split_position: false },
    });
    expect(o.metadata.slippage_bps).toBe(50);
    expect(o.metadata.broker).toBeUndefined();
    expect(o.builder).toBe('0x2222222222222222222222222222222222222222');
    expect(o.builder_fee).toBe('0.001');
  });

  it('validates documented constraints before anything is signed', () => {
    const base = { instrument: 'BTC_USDT_Perp', side: 'buy' as const, size: '0.01', price: '60000' };
    expect(() => buildGrvtOrder({ ...base, postOnly: true, timeInForce: 'IMMEDIATE_OR_CANCEL' }, ctx)).toThrow(/2032/);
    expect(() => buildGrvtOrder({ ...base, slippageBps: 10 }, ctx)).toThrow(/7601/);
    expect(() => buildGrvtOrder({ ...base, type: 'limit', price: undefined }, ctx)).toThrow(/price/);
    expect(() => buildGrvtOrder({ ...base, size: '0' }, ctx)).toThrow(/size/);
    expect(() => buildGrvtOrder(base, { broker: '' })).toThrow(/sub account/);
    expect(() => buildGrvtOrder({ ...base, clientOrderId: '-1' }, ctx)).toThrow(/uint64/);
    expect(() => buildGrvtOrder({ ...base, clientOrderId: '0' }, ctx)).toThrow(/2011/);
    expect(buildGrvtOrder({ ...base, postOnly: true, timeInForce: 'RETAIL_PRICE_IMPROVEMENT' }, ctx).post_only).toBe(true);
    expect(() => buildGrvtOrder({ ...base, metadata: { rfq_id: '5' } }, ctx)).toThrow(/IOC or FOK/);
    expect(() => buildGrvtOrder({ ...base, trigger: { type: 'STOP_LOSS', triggerPrice: '0' } }, ctx)).toThrow(/2113/);
  });

  it('bracket → parent + TP + SL (OTOCO): same size, opposite exit side', () => {
    const orders = buildBracketOrders(
      { instrument: 'BTC_USDT_Perp', side: 'buy', size: '0.02', price: '60000', takeProfit: { triggerPrice: '65000' }, stopLoss: { triggerPrice: '58000', limitPrice: '57900' } },
      ctx,
    );
    expect(orders).toHaveLength(3);
    expect(orders[0].metadata.trigger).toBeUndefined();
    expect(orders[1]).toMatchObject({ is_market: true, legs: [{ size: '0.02', is_buying_asset: false }], metadata: { trigger: { trigger_type: 'TAKE_PROFIT' } } });
    expect(orders[2]).toMatchObject({ is_market: false, legs: [{ limit_price: '57900', is_buying_asset: false }], metadata: { trigger: { trigger_type: 'STOP_LOSS' } } });
    expect(new Set(orders.map((o) => o.metadata.client_order_id)).size).toBe(3);
  });

  it('tpsl → OCO pair, reduce-only by default, close-position flag', () => {
    const orders = buildTpslOrders({ instrument: 'BTC_USDT_Perp', side: 'sell', size: '0.01', takeProfit: { triggerPrice: '65000' }, stopLoss: { triggerPrice: '55000' }, closePosition: true }, ctx);
    expect(orders.map((o) => o.metadata.trigger?.trigger_type)).toEqual(['TAKE_PROFIT', 'STOP_LOSS']);
    expect(orders.every((o) => o.reduce_only && o.metadata.trigger?.tpsl.close_position)).toBe(true);
    expect(() => buildTpslOrders({ instrument: 'X', side: 'sell', size: '1' }, ctx)).toThrow();
  });
});

describe('grvt bulk create shapes (docs: Bulk orders)', () => {
  const lim = (side: 'buy' | 'sell', size = '0.01', extra = {}) => buildGrvtOrder({ instrument: 'BTC_USDT_Perp', side, size, price: '60000', ...extra }, ctx);
  const trig = (side: 'buy' | 'sell', type: 'TAKE_PROFIT' | 'STOP_LOSS', size = '0.01') =>
    buildGrvtOrder({ instrument: 'BTC_USDT_Perp', side, size, type: 'market', trigger: { type, triggerPrice: '61000' } }, ctx);

  it('accepts the documented shapes', () => {
    expect(validateBulkCreate([lim('buy'), lim('sell', '0.02')])).toBe('ordinary');
    expect(validateBulkCreate([trig('sell', 'TAKE_PROFIT')])).toBe('standalone TP');
    expect(validateBulkCreate([trig('sell', 'STOP_LOSS')])).toBe('standalone SL');
    expect(validateBulkCreate([trig('sell', 'TAKE_PROFIT'), trig('sell', 'STOP_LOSS')])).toBe('OCO');
    expect(validateBulkCreate([lim('buy'), trig('sell', 'STOP_LOSS')])).toBe('OTO');
    expect(validateBulkCreate([lim('buy'), trig('sell', 'TAKE_PROFIT'), trig('sell', 'STOP_LOSS')])).toBe('OTOCO');
  });

  it('rejects mixes, mismatched sizes/sides, several instruments and duplicate client ids', () => {
    expect(() => validateBulkCreate([lim('buy'), lim('buy'), trig('sell', 'STOP_LOSS')])).toThrow(/mix/);
    expect(() => validateBulkCreate([trig('sell', 'TAKE_PROFIT'), trig('buy', 'STOP_LOSS')])).toThrow(/OCO/);
    expect(() => validateBulkCreate([lim('buy'), trig('buy', 'STOP_LOSS')])).toThrow(/opposite/);
    expect(() => validateBulkCreate([lim('buy'), trig('sell', 'STOP_LOSS', '0.02')])).toThrow(/same size/);
    expect(() => validateBulkCreate([lim('buy'), buildGrvtOrder({ instrument: 'ETH_USDT_Perp', side: 'buy', size: '1', price: '3000' }, ctx)])).toThrow(/same instrument/);
    expect(() => validateBulkCreate([lim('buy', '0.01', { clientOrderId: '9' }), lim('sell', '0.01', { clientOrderId: '9' })])).toThrow(/distinct/);
    expect(() => validateBulkCreate(Array.from({ length: 101 }, () => lim('buy')))).toThrow(/100/);
  });

  it('bracket and tpsl builders produce valid shapes', () => {
    const b = buildBracketOrders({ instrument: 'BTC_USDT_Perp', side: 'sell', size: '0.01', takeProfit: { triggerPrice: '50000' } }, ctx);
    expect(validateBulkCreate(b)).toBe('OTO');
    expect(b[0].is_market).toBe(true);
    const t = buildTpslOrders({ instrument: 'BTC_USDT_Perp', side: 'sell', size: '0.01', stopLoss: { triggerPrice: '50000' } }, ctx);
    expect(validateBulkCreate(t)).toBe('standalone SL');
  });
});

describe('grvt vault builders (docs: vault_invest / vault_redeem / vault_burn_tokens)', () => {
  const c = { ttlMs: 1000, nowMs: 1_700_000_000_000 };
  it('invest from the funding account: FUNDING wallet, rate 1 without conversion', () => {
    const r = buildVaultInvestRequest({ vaultId: '4211543862', amount: '1000.5', currency: 'usdt', nonce: 1 }, c);
    expect(r).toEqual({
      vault_id: '4211543862',
      from_sub_account_id: '0',
      from_wallet_type: 'FUNDING',
      from_currency: 'USDT',
      from_num_tokens: '1000.5',
      to_currency: 'USDT',
      exchange_rate: '1',
      signature: { expiration: '1700000001000000000', nonce: 1 },
    });
  });

  it('invest with conversion / from a sub account', () => {
    const r = buildVaultInvestRequest({ vaultId: '1', amount: '10', currency: 'USDT', toCurrency: 'USDC', exchangeRate: '0.9998', fromSubAccountId: SUB, fromWalletType: 'FUTURES' }, c);
    expect(r).toMatchObject({ from_sub_account_id: SUB, from_wallet_type: 'FUTURES', to_currency: 'USDC', exchange_rate: '0.9998' });
    expect(() => buildVaultInvestRequest({ vaultId: '1', amount: '10', currency: 'USDT', toCurrency: 'USDC' }, c)).toThrow(/exchange rate/);
    expect(() => buildVaultInvestRequest({ vaultId: '1', amount: '10', currency: 'USDT', exchangeRate: '0.9' }, c)).toThrow(/must be 1/);
    expect(() => buildVaultInvestRequest({ vaultId: '1', amount: '10', currency: 'USDT', fromSubAccountId: SUB }, c)).toThrow(/SPOT or FUTURES/);
    expect(() => buildVaultInvestRequest({ vaultId: '1', amount: '10', currency: 'USDT', fromWalletType: 'SPOT' }, c)).toThrow(/FUNDING/);
    expect(() => buildVaultInvestRequest({ vaultId: 'x', amount: '10', currency: 'USDT' }, c)).toThrow(/uint64/);
    expect(() => buildVaultInvestRequest({ vaultId: '1', amount: '0', currency: 'USDT' }, c)).toThrow(/positive/);
    expect(() => buildVaultInvestRequest({ vaultId: '1', amount: '1', currency: 'USDT', toCurrency: 'USDC', exchangeRate: '0.1234567891' }, c)).toThrow(/fractional/);
  });

  it('redeem and burn: shares ≤ 6 decimals', () => {
    const r = buildVaultRedeemRequest({ vaultId: '4211543862', shares: '12.345678', currency: 'USDC', toCurrency: 'USDT', exchangeRate: '1.0001', nonce: 2 }, c);
    expect(r).toMatchObject({ vault_id: '4211543862', from_currency: 'USDC', to_currency: 'USDT', num_tokens: '12.345678', exchange_rate: '1.0001' });
    expect(() => buildVaultRedeemRequest({ vaultId: '1', shares: '1.1234567', currency: 'USDC' }, c)).toThrow(/fractional/);
    expect(buildVaultBurnRequest({ vaultId: '7', shares: '100.5', currency: 'usdt', nonce: 3 }, c)).toEqual({
      vault_id: '7',
      currency: 'USDT',
      num_tokens: '100.5',
      signature: { expiration: '1700000001000000000', nonce: 3 },
    });
  });
});

describe('grvt CLI flag mapping', () => {
  it('algo chase flags → create_algo_order (chase only with max distance; builder only when configured)', () => {
    const o = chaseOrderFromFlags({ symbol: 'BTC_USDT_Perp', side: 'buy', qty: '0.5', clientId: '42', maxDistance: '25', maxDistanceBps: 5, reduceOnly: true }, { subAccountId: SUB, broker: 'ORIGAMI' });
    expect(o).toEqual({
      sub_account_id: SUB,
      type: 'CHASE',
      post_only: true,
      reduce_only: true,
      leg: { instrument: 'BTC_USDT_Perp', size: '0.5', is_buying_asset: true },
      metadata: { client_order_id: '42', expiry: undefined, broker: 'ORIGAMI', chase: { chase_price_mode: 'BEST_BID_ASK', max_distance: '25', max_distance_bps: 5 }, trigger: undefined },
    });
    const plain = chaseOrderFromFlags({ symbol: 'BTC_USDT_Perp', side: 'sell', qty: '1', triggerType: 'sl', triggerPrice: '50000' }, { subAccountId: SUB, builder: '0xAB00000000000000000000000000000000000001', builderFee: '0.01' });
    expect(plain.metadata.chase).toBeUndefined();
    expect(plain.metadata.broker).toBeUndefined(); // no tag unless the account names one
    expect(JSON.stringify(plain)).not.toContain('broker');
    // a word that means none is neither a tag nor a builder; a builder that is no address is refused, as on an order
    const flags = { symbol: 'BTC_USDT_Perp', side: 'sell', qty: '1' };
    for (const word of ['none', 'OFF', ' none ', '']) {
      const quiet = chaseOrderFromFlags(flags, { subAccountId: SUB, broker: word, builder: word, builderFee: '0.01' });
      expect(quiet.metadata.broker, word).toBeUndefined();
      expect(quiet, word).not.toHaveProperty('builder');
      expect(quiet, word).not.toHaveProperty('builder_fee');
    }
    expect(() => chaseOrderFromFlags(flags, { subAccountId: SUB, builder: 'my-builder' })).toThrow(/builder must be an address, got "my-builder"/);
    expect(plain.metadata.trigger).toEqual({ trigger_type: 'STOP_LOSS', tpsl: { trigger_by: 'LAST', trigger_price: '50000', close_position: false, is_split_position: false } });
    expect(plain).toMatchObject({ builder: '0xab00000000000000000000000000000000000001', builder_fee: '0.01' });
    expect(() => chaseOrderFromFlags({ symbol: 'X', side: 'buy', qty: '1', maxDistanceBps: 5 }, { subAccountId: SUB })).toThrow(/max-distance/);
    expect(() => chaseOrderFromFlags({ symbol: 'X', side: 'buy', qty: '1', clientId: '0' }, { subAccountId: SUB })).toThrow(/non-zero/);
  });

  it('builder API-key permissions are joined in the documented order', () => {
    expect(builderPermissions(['trade'])).toBe('Trade');
    expect(builderPermissions(['Trade', 'internal-transfer'])).toBe('InternalTransfer&Trade');
    expect(builderPermissions(['vault_investor', 'admin', 'withdraw'])).toBe('Admin&Withdraw&VaultInvestor');
    expect(() => builderPermissions(['root'])).toThrow(/unknown permission/);
  });

  it('bridge quote flags → withdrawal-quote body', () => {
    expect(bridgeQuoteFromFlags({ to: '0xabc', chain: 'BASE_SEPOLIA', amount: '100' })).toEqual({
      to_address: '0xabc',
      chain: 'BASE_SEPOLIA',
      token_in: 'USDT',
      token_out: 'USDT',
      amount: '100',
    });
    expect(bridgeQuoteFromFlags({ to: 'x', chain: 'BASE', amount: '5', tokenIn: 'usdt', tokenOut: 'usdc' })).toMatchObject({ token_in: 'USDT', token_out: 'USDC' });
    expect(() => bridgeQuoteFromFlags({ to: 'x', chain: 'BASE', amount: '0' })).toThrow(/positive/);
  });

  it('a bridge quote may not ask for more than was asked of it: the signed transfer pays what the quote says', () => {
    const asked = { amount: '100', token_in: 'USDT' };
    // pays the amount (fee taken from it), or the amount plus the fee: both are within the request
    expect(() => assertBridgeQuoteWithinRequest({ pay_amount: '100', fee: '1.5' }, asked)).not.toThrow();
    expect(() => assertBridgeQuoteWithinRequest({ pay_amount: '101.5', fee: '1.5' }, asked)).not.toThrow();
    expect(() => assertBridgeQuoteWithinRequest({ pay_amount: '99.9', fee: '0' }, asked)).not.toThrow();
    // more than amount + fee, a fee above the amount, or numbers that are none
    expect(() => assertBridgeQuoteWithinRequest({ pay_amount: '1000000', fee: '1.5' }, asked)).toThrow(/asks to pay 1000000 USDT, more than the 100 asked for plus its fee 1\.5; nothing was signed/);
    expect(() => assertBridgeQuoteWithinRequest({ pay_amount: '101.51', fee: '1.5' }, asked)).toThrow(/more than the 100 asked for/);
    expect(() => assertBridgeQuoteWithinRequest({ pay_amount: '250', fee: '150' }, asked)).toThrow(/fee 150 USDT is more than the amount 100 itself/);
    for (const bad of [{ pay_amount: 'NaN', fee: '1' }, { pay_amount: '', fee: '1' }, { pay_amount: '100', fee: '-1' }, { pay_amount: '0', fee: '0' }, { pay_amount: 'Infinity', fee: '0' }]) {
      expect(() => assertBridgeQuoteWithinRequest(bad, asked), JSON.stringify(bad)).toThrow(/nothing was signed/);
    }
  });

  it('subscribe params carry use_global_sequence_number (docs recommendation) unless disabled', () => {
    expect(subscribeParams('v1.book.d', ['BTC_USDT_Perp@500'])).toEqual({ stream: 'v1.book.d', selectors: ['BTC_USDT_Perp@500'], use_global_sequence_number: true });
    expect(subscribeParams('v1.trade', ['X@50'], { useGlobalSequenceNumber: false }).use_global_sequence_number).toBe(false);
  });

  it('order flags → order input', () => {
    const input = orderInputFromFlags({
      symbol: 'BTC_USDT_Perp',
      side: 'SELL',
      qty: '0.5',
      price: '70000',
      tif: 'ioc',
      reduceOnly: true,
      clientId: '123',
      triggerType: 'sl',
      triggerPrice: '68000',
      triggerBy: 'mark',
      broker: 'none',
      expiration: 1_700_000_000_000,
    });
    expect(input).toMatchObject({
      instrument: 'BTC_USDT_Perp',
      side: 'sell',
      size: '0.5',
      price: '70000',
      timeInForce: 'IMMEDIATE_OR_CANCEL',
      reduceOnly: true,
      clientOrderId: '123',
      trigger: { type: 'STOP_LOSS', triggerPrice: '68000', triggerBy: 'MARK', closePosition: false },
      broker: '',
      expiration: '1700000000000000000',
    });
    expect(() => orderInputFromFlags({ symbol: 'X', side: 'long', qty: '1' })).toThrow(/side/);
    expect(() => orderInputFromFlags({ symbol: 'X', side: 'buy', qty: '1', triggerType: 'tp' })).toThrow(/trigger/);
  });

  it('transfer flags → wire transfer (funding → trading, wallet types)', () => {
    const input = transferInputFromFlags({ currency: 'usdt', amount: '100', fromSub: '0', toSub: SUB, fromWallet: 'FUNDING', toWallet: 'FUTURES' });
    const req = buildTransferRequest({ ...input, nonce: 1, expiration: '5' }, { mainAccountId: '0xABCDEF0000000000000000000000000000000001', ttlMs: 1000 });
    expect(req).toEqual({
      from_account_id: '0xabcdef0000000000000000000000000000000001',
      from_sub_account_id: '0',
      to_account_id: '0xabcdef0000000000000000000000000000000001',
      to_sub_account_id: SUB,
      currency: 'USDT',
      num_tokens: '100',
      signature: { expiration: '5', nonce: 1 },
      transfer_type: 'STANDARD',
      transfer_metadata: '',
      from_wallet_type: 'FUNDING',
      to_wallet_type: 'FUTURES',
    });
    expect(() => buildTransferRequest({ ...input, toWalletType: undefined }, { mainAccountId: '0x1', ttlMs: 1 })).toThrow(/wallet/);
    expect(() => buildTransferRequest({ ...input, fromSubAccountId: 'abc' }, { mainAccountId: '0x1', ttlMs: 1 })).toThrow(/uint64/);
  });

  it('withdrawal builder', () => {
    const req = buildWithdrawalRequest(
      { currency: 'usdt', amount: '25', toEthAddress: '0x1111111111111111111111111111111111111111', nonce: 9, expiration: '1' },
      { mainAccountId: '0x0C3E7B0A6C8A1B2D3E4F5A6B7C8D9E0F1A2B3C4D', ttlMs: 1 },
    );
    expect(req).toEqual({
      from_account_id: '0x0c3e7b0a6c8a1b2d3e4f5a6b7c8d9e0f1a2b3c4d',
      to_eth_address: '0x1111111111111111111111111111111111111111',
      currency: 'USDT',
      num_tokens: '25',
      signature: { expiration: '1', nonce: 9 },
    });
    expect(() => buildWithdrawalRequest({ currency: 'USDT', amount: '1', toEthAddress: 'nope' }, { mainAccountId: '0x1', ttlMs: 1 })).toThrow(/address/);
  });
});

describe('grvt scalars and routing', () => {
  it('enums and intervals', () => {
    expect(resolveTimeInForce('fok')).toBe('FILL_OR_KILL');
    expect(resolveTimeInForce('GOOD_TILL_TIME')).toBe('GOOD_TILL_TIME');
    expect(() => resolveTimeInForce('day')).toThrow();
    expect(resolveKind('perp')).toBe('PERPETUAL');
    expect(resolveKind('spot')).toBe('SPOT_SWAP');
    expect(resolveKind('STABLE_PERP')).toBe('STABLE_PERP');
    expect(resolveCandleInterval('1h')).toBe('CI_1_H');
    expect(resolveCandleInterval('CI_4_W')).toBe('CI_4_W');
    expect(() => resolveCandleInterval('7m')).toThrow();
    expect(resolveGrvtEnv('mainnet')).toBe('prod');
    expect(resolveGrvtEnv('TESTNET')).toBe('testnet');
    expect(() => resolveGrvtEnv('dev')).toThrow();
  });

  it('timestamps and filters → GRVT fields (ns strings)', () => {
    expect(toNanos(1_700_000_000_123)).toBe('1700000000123000000');
    expect(toNanos('1700000000123000000')).toBe('1700000000123000000');
    expect(() => toNanos('2024-01-01')).toThrow();
    expect(rangeParams({ startTime: 1000, limit: 5, cursor: 'c' })).toEqual({ start_time: '1000000000', end_time: undefined, limit: 5, cursor: 'c' });
    expect(kindParams({ kind: ['perp'], base: ['BTC'] })).toEqual({ kind: ['PERPETUAL'], base: ['BTC'], quote: undefined });
    // Array-typed filters must go out as lists: a scalar where the contract has string[] fails with 1003 (live probe).
    expect(toList('USDT')).toEqual(['USDT']);
    expect(toList(['A', 'B'])).toEqual(['A', 'B']);
    expect(toList([])).toBeUndefined();
    expect(toList(undefined)).toBeUndefined();
  });

  it('formats exact scaled integers', () => {
    expect(formatScaled(60000100000000n, 9)).toBe('60000.1');
    expect(formatScaled(2000000n, 9)).toBe('0.002');
    expect(formatScaled(100n * 10n ** 18n, 18)).toBe('100');
    expect(formatScaled(-5n, 2)).toBe('-0.05');
  });

  it('unwraps { result } only', () => {
    expect(unwrapResult({ result: { a: 1 } })).toEqual({ a: 1 });
    expect(unwrapResult({ result: [1], next: 'x' })).toEqual({ result: [1], next: 'x' });
    expect(unwrapResult({ ack: true })).toEqual({ ack: true });
  });

  it('raw routing: gateway, read/write classification, path normalization', () => {
    expect(normalizePath('ticker')).toBe('/full/v1/ticker');
    expect(normalizePath('/full/v2/bulk_orders')).toBe('/full/v2/bulk_orders');
    expect(normalizePath('/auth/api_key/login')).toBe('/auth/api_key/login');
    expect(inferGateway('/full/v1/kline')).toBe('md');
    expect(inferGateway('/full/v1/open_orders')).toBe('td');
    expect(inferGateway('/auth/builder/authorize')).toBe('edge');
    expect(isReadRoute('/full/v1/ticker')).toBe(true);
    expect(isReadRoute('/full/v1/positions')).toBe(true);
    expect(isReadRoute('/full/v1/create_order')).toBe(false);
    expect(isReadRoute('/full/v2/bulk_orders')).toBe(false);
    expect(isReadRoute('/full/v1/transfer')).toBe(false);
    expect(isReadRoute('/full/v1/transfer_history')).toBe(true);
    expect(isReadRoute('/full/v2/vault_invest')).toBe(false);
    expect(isReadRoute('/full/v1/vault_conversion_rate')).toBe(true);
    expect(isReadRoute('/time', 'GET')).toBe(true);
    expect(inferGateway('/time')).toBe('md');
    // edge: GETs read; POSTs write except the bridge quote and referral daily data
    expect(normalizePath('/api/v1/referral/epochs')).toBe('/api/v1/referral/epochs');
    expect(inferGateway('/api/v1/bridge/withdraw')).toBe('edge');
    expect(isReadRoute('/api/v1/referral/epochs', 'GET')).toBe(true);
    expect(isReadRoute('/api/v1/bridge/withdrawal-quote', 'POST')).toBe(true);
    expect(isReadRoute('/api/v1/bridge/withdraw', 'POST')).toBe(false);
    expect(isReadRoute('/api/v1/deposit/generate-address', 'POST')).toBe(false);
    expect(isReadRoute('/auth/builder/authorize', 'POST')).toBe(false);
  });

  it('a path that would be rewritten on its way out is never a read: what is classified is what is sent', () => {
    // each of these ends in the name of a read route, and is sent (if at all) as something else
    for (const path of [
      'cancel_all_orders#/order', // the fragment is dropped: POST /full/v1/cancel_all_orders
      '/full/v1/cancel_all_orders#/open_orders',
      '/full/v1/cancel_all_orders?x=/positions#',
      '/full/v1/cancel_all_orders;/order',
      '/full/v1/cancel_all_orders\\order',
      '/full/v1/order/../cancel_all_orders/../open_orders',
      '/full/v1/cancel_all_orders/order', // two names after the version: not a route
      '/full/v1//open_orders',
      '/full/v1/open_orders/',
      '/full/v1/open%5Forders',
      '/full/v1/open_orders ',
      '/full/v1/cancel_all\torders',
      'https://example.org/full/v1/open_orders',
      '',
    ]) {
      expect(isReadRoute(path), JSON.stringify(path)).toBe(false);
    }
    for (const path of ['open_orders', '/full/v1/open_orders', '/lite/v1/positions', 'ticker', '/full/v1/order', '/time']) expect(isReadRoute(path, path === '/time' ? 'GET' : 'POST'), path).toBe(true);
    expect([isPlainPath('open_orders'), isPlainPath('/api/v1/referral/epochs?limit=10'), isPlainPath('a#b'), isPlainPath('a/../b'), isPlainPath('a b')]).toEqual([true, true, false, false, false]);
  });

  it('stream selectors (docs examples)', () => {
    expect(marketSelector('BTC_USDT_Perp', 500)).toBe('BTC_USDT_Perp@500');
    expect(marketSelector('BTC_USDT_Perp', 500, 50)).toBe('BTC_USDT_Perp@500-50');
    expect(candleSelector('BTC_USDT_Perp', '1m', 'trade')).toBe('BTC_USDT_Perp@CI_1_M-TRADE');
    expect(accountSelector(SUB, 'BTC_USDT_Perp')).toBe(`${SUB}-BTC_USDT_Perp`);
    expect(accountSelector(SUB)).toBe(SUB);
  });
});
