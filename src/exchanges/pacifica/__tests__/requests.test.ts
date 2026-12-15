import { describe, expect, it } from 'vitest';
import { normalizeApiPath, OPERATION_TYPES, operationTypeForPath } from '../constants';
import * as R from '../requests';

const CLOID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

describe('pacifica order builders', () => {
  it('limit order: native fields, GTC default, TP/SL legs, builder fields', () => {
    const s = R.limitOrderRequest({
      symbol: 'BTC',
      side: 'bid',
      price: '50000',
      amount: '0.1',
      tif: 'alo' as never,
      clientOrderId: CLOID.toUpperCase(),
      orderExpiry: 1716203600000,
      takeProfit: { stopPrice: '55000', limitPrice: '54950', triggerPriceType: 'mark_price' },
      stopLoss: { stopPrice: '48000', amount: '0.05' },
      builderCode: 'MYCODE',
      feeRate: '0.0002',
    });
    expect(s.path).toBe('/orders/create');
    expect(s.type).toBe('create_order');
    expect(s.data).toEqual({
      symbol: 'BTC',
      price: '50000',
      amount: '0.1',
      side: 'bid',
      tif: 'ALO',
      reduce_only: false,
      client_order_id: CLOID,
      order_expiry: 1716203600000,
      take_profit: { stop_price: '55000', limit_price: '54950', trigger_price_type: 'mark_price' },
      stop_loss: { stop_price: '48000', amount: '0.05' },
      builder_code: 'MYCODE',
      fee_rate: '0.0002',
    });
    expect(R.limitOrderRequest({ symbol: 'BTC', side: 'ask', price: '1', amount: '1' }).data.tif).toBe('GTC');
  });

  it('market order defaults slippage to 0.5 and omits null builder', () => {
    expect(R.marketOrderRequest({ symbol: 'ETH', side: 'ask', amount: '1', builderCode: null }).data).toEqual({
      symbol: 'ETH',
      amount: '1',
      side: 'ask',
      slippage_percent: '0.5',
      reduce_only: false,
    });
  });

  it('a word that means none is no builder code on any order payload, whoever passed it', () => {
    const order = { symbol: 'BTC', side: 'bid' as const, amount: '1' };
    for (const word of ['none', 'NONE', ' none ', 'off', 'false', '0', '-', '']) {
      expect(R.marketOrderRequest({ ...order, builderCode: word }).data, word).not.toHaveProperty('builder_code');
      expect(R.limitOrderRequest({ ...order, price: '1', builderCode: word }).data, word).not.toHaveProperty('builder_code');
      // a rate has nothing to go with then: refused rather than sent alone
      expect(() => R.marketOrderRequest({ ...order, builderCode: word, feeRate: '0.0001' }), word).toThrow(/fee_rate requires a builder_code/);
    }
    // a code that is named goes out as it is, without the spaces around it
    expect(R.marketOrderRequest({ ...order, builderCode: ' MYCODE ', feeRate: '0.0001' }).data).toMatchObject({ builder_code: 'MYCODE', fee_rate: '0.0001' });
  });

  it('validates inputs', () => {
    expect(() => R.marketOrderRequest({ symbol: 'ETH', side: 'buy' as never, amount: '1' })).toThrow(/bid or ask/);
    expect(() => R.marketOrderRequest({ symbol: 'ETH', side: 'bid', amount: '1', feeRate: '0.1' })).toThrow(/builder_code/);
    expect(() => R.limitOrderRequest({ symbol: 'BTC', side: 'bid', price: '1', amount: '1', builderCode: 'a-b' })).toThrow(/alphanumeric/);
    expect(() => R.limitOrderRequest({ symbol: 'BTC', side: 'bid', price: '1', amount: '1', clientOrderId: '123' })).toThrow(/UUID/);
    expect(() => R.cancelOrderRequest({ symbol: 'BTC' })).toThrow(/order_id or client_order_id/);
    expect(() => R.positionTpslRequest({ symbol: 'BTC', side: 'ask' })).toThrow(/take_profit or stop_loss/);
  });

  it('stop order nests stop_order', () => {
    expect(R.stopOrderRequest({ symbol: 'BTC', side: 'ask', reduceOnly: true, stopOrder: { stopPrice: '48000', limitPrice: '47950' } })).toEqual({
      path: '/orders/stop/create',
      type: 'create_stop_order',
      data: { symbol: 'BTC', side: 'ask', reduce_only: true, stop_order: { stop_price: '48000', limit_price: '47950' } },
    });
  });

  it('edit order signs order_expiry null and rejects both ids', () => {
    expect(R.editOrderRequest({ symbol: 'BTC', price: '90000', orderId: 1, orderExpiry: null }).data).toEqual({
      symbol: 'BTC',
      order_id: 1,
      price: '90000',
      order_expiry: null,
    });
    expect(() => R.editOrderRequest({ symbol: 'BTC', price: '1', orderId: 1, clientOrderId: CLOID })).toThrow(/not both/);
  });

  it('cancel all: all_symbols iff no symbol', () => {
    expect(R.cancelAllOrdersRequest().data).toEqual({ all_symbols: true, exclude_reduce_only: false });
    expect(R.cancelAllOrdersRequest({ symbol: 'SOL', excludeReduceOnly: true }).data).toEqual({
      all_symbols: false,
      exclude_reduce_only: true,
      symbol: 'SOL',
    });
  });

  it('batch actions carry their signing operation type', () => {
    const specs = R.batchSpecs([
      { type: 'Create', params: { symbol: 'BTC', side: 'bid', price: '1', amount: '1', tif: 'ALO' } },
      { type: 'CreateMarket', params: { symbol: 'ETH', side: 'ask', amount: '1' } },
      { type: 'Cancel', params: { symbol: 'BTC', orderId: 42069 } },
      { type: 'Edit', params: { symbol: 'BTC', price: '2', clientOrderId: CLOID } },
      { type: 'SetPositionTpsl', params: { symbol: 'BTC', side: 'ask', stopLoss: { stopPrice: '1' } } },
      { type: 'CancelStopOrder', data: { symbol: 'BTC', order_id: 7 } },
    ]);
    expect(specs.map((s) => s.operationType)).toEqual([
      'create_order',
      'create_market_order',
      'cancel_order',
      'edit_order',
      'set_position_tpsl',
      'cancel_stop_order',
    ]);
    expect(specs[2].data).toEqual({ symbol: 'BTC', order_id: 42069 });
    expect(() => R.batchSpecs(Array.from({ length: 11 }, () => ({ type: 'Cancel', data: {} }) as R.PacificaBatchActionInput))).toThrow(/at most 10/);
  });
});

describe('pacifica other builders', () => {
  it('margin mode uses /account/margin + is_isolated (not margin_mode/isolated)', () => {
    expect(R.updateMarginModeRequest({ symbol: 'BTC', isIsolated: true })).toEqual({
      path: '/account/margin',
      type: 'update_margin_mode',
      data: { symbol: 'BTC', is_isolated: true },
    });
  });

  it('withdraw keeps the 2FA proof unsigned', () => {
    const s = R.withdrawRequest({ amount: '100.5', idempotencyKey: CLOID, twoFactor: R.totpProof('123456') });
    expect(s.data).toEqual({ amount: '100.5', idempotency_key: CLOID });
    expect(s.unsigned).toEqual({ two_factor: { type: 'totp', code: '123456' } });
    expect(R.withdrawRequest({ amount: '1' }).unsigned).toBeUndefined();
  });

  it('2FA finish keeps the code unsigned', () => {
    const s = R.finishTotpEnrollmentRequest({ enrollmentId: '8f14e45f-ceea-467a-9575-0b3a8d6c3f1e', code: '123456' });
    expect(s.data).toEqual({ enrollment_id: '8f14e45f-ceea-467a-9575-0b3a8d6c3f1e' });
    expect(s.unsigned).toEqual({ code: '123456' });
  });

  it('auto-lend null resets, deposit cap null removes', () => {
    expect(R.setAutoLendDisabledRequest(null).data).toEqual({ disabled: null });
    expect(R.updateVaultDepositCapRequest({ lake: 'L', depositCap: null }).data).toEqual({ lake: 'L', deposit_cap: null });
  });

  it('strategy create puts schedule fields into data', () => {
    expect(
      R.createOrderStrategyRequest({ strategyType: 'twap', params: { symbol: 'BTC' }, expiresAt: 5, scheduledStartAt: 1 }).data,
    ).toEqual({ strategy_type: 'twap', params: { symbol: 'BTC' }, scheduled_start_at: 1, expires_at: 5 });
    expect(R.editOrderStrategyRequest({ strategyId: 'x', expectedRevision: 2, strategyType: 'oco', params: {} }).data).toMatchObject({
      strategy_id: 'x',
      expected_revision: 2,
    });
  });

  it('twap order validates the 30 s minimum and 2-decimal slippage', () => {
    expect(() => R.twapOrderRequest({ symbol: 'BTC', side: 'bid', amount: '1', slippagePercent: '0.5', durationInSeconds: 10 })).toThrow(/≥ 30/);
    expect(() => R.twapOrderRequest({ symbol: 'BTC', side: 'bid', amount: '1', slippagePercent: '0.125', durationInSeconds: 60 })).toThrow(/2 decimals/);
    expect(R.twapOrderRequest({ symbol: 'BTC', side: 'bid', amount: '0.121', slippagePercent: '0.5', durationInSeconds: 3600 }).data).toEqual({
      symbol: 'BTC',
      amount: '0.121',
      side: 'bid',
      reduce_only: false,
      slippage_percent: '0.5',
      duration_in_seconds: 3600,
    });
  });

  it('every builder path maps to the documented operation type', () => {
    const lake = { lake: 'L', symbols: ['BTC'] };
    const specs: R.PacificaRequestSpec[] = [
      R.limitOrderRequest({ symbol: 'B', side: 'bid', price: '1', amount: '1' }),
      R.marketOrderRequest({ symbol: 'B', side: 'bid', amount: '1' }),
      R.stopOrderRequest({ symbol: 'B', side: 'bid', stopOrder: { stopPrice: '1' } }),
      R.positionTpslRequest({ symbol: 'B', side: 'bid', takeProfit: { stopPrice: '1' } }),
      R.cancelOrderRequest({ symbol: 'B', orderId: 1 }),
      R.cancelStopOrderRequest({ symbol: 'B', orderId: 1 }),
      R.cancelAllOrdersRequest(),
      R.editOrderRequest({ symbol: 'B', price: '1', orderId: 1 }),
      R.twapOrderRequest({ symbol: 'B', side: 'bid', amount: '1', slippagePercent: '1', durationInSeconds: 60 }),
      R.cancelTwapOrderRequest({ symbol: 'B', orderId: 1 }),
      R.createOrderStrategyRequest({ strategyType: 'oco', params: {} }),
      R.editOrderStrategyRequest({ strategyId: 's', expectedRevision: 1, strategyType: 'oco', params: {} }),
      R.cancelOrderStrategyRequest('s'),
      R.updateLeverageRequest({ symbol: 'B', leverage: 5 }),
      R.updateMarginModeRequest({ symbol: 'B', isIsolated: false }),
      R.addIsolatedMarginRequest({ symbol: 'B', amount: '1' }),
      R.updateAccountSettingsRequest({ privacyMode: 'hidden' }),
      R.updateSpotSettingsRequest({ symbol: 'SOL', unifiedMarginExcluded: true }),
      R.setAutoLendDisabledRequest(true),
      R.withdrawRequest({ amount: '1' }),
      R.withdrawSpotAssetRequest({ symbol: 'SOL', amount: '1' }),
      R.transferFundsRequest({ toAccount: 'A', amount: '1' }),
      R.transferSpotAssetRequest({ toAccount: 'A', symbol: 'SOL', amount: '1' }),
      R.listSubaccountsRequest(),
      R.approveBuilderCodeRequest({ builderCode: 'X', maxFeeRate: '0.001' }),
      R.revokeBuilderCodeRequest('X'),
      R.bindAgentWalletRequest('A'),
      R.listAgentWalletsRequest(),
      R.revokeAgentWalletRequest('A'),
      R.revokeAllAgentWalletsRequest(),
      R.listAgentIpWhitelistRequest('A'),
      R.addAgentWhitelistedIpRequest('A', '1.1.1.1'),
      R.removeAgentWhitelistedIpRequest('A', '1.1.1.1'),
      R.setAgentIpWhitelistEnabledRequest('A', true),
      R.createApiKeyRequest(),
      R.revokeApiKeyRequest('k'),
      R.listApiKeysRequest(),
      R.createVaultRequest({ nickname: 'n' }),
      R.depositToVaultRequest({ lake: 'L', amount: '1' }),
      R.withdrawFromVaultRequest({ lake: 'L', shares: '1' }),
      R.claimVaultManagerRequest({ lake: 'L', depositAmount: '1' }),
      R.claimVaultReferralCodeRequest({ lake: 'L', code: 'c' }),
      R.updateVaultDepositCapRequest({ lake: 'L', depositCap: '1' }),
      R.vaultSymbolListRequest('whitelist', 'add', lake),
      R.vaultSymbolListRequest('whitelist', 'remove', lake),
      R.vaultSymbolListRequest('blacklist', 'add', lake),
      R.vaultSymbolListRequest('blacklist', 'remove', lake),
      R.addVaultMaxLeverageRequest({ ...lake, maxLeverage: '5' }),
      R.removeVaultMaxLeverageRequest(lake),
      R.twoFactorStatusRequest(),
      R.beginTotpEnrollmentRequest({ label: 'x' }),
      R.finishTotpEnrollmentRequest({ enrollmentId: CLOID, code: '000000' }),
      R.disableTwoFactorRequest({ type: 'totp', code: '000000' }),
      R.removeTwoFactorFactorRequest({ factorId: CLOID, proof: {} }),
      R.renameTwoFactorFactorRequest({ factorId: CLOID, label: 'x' }),
      R.regenerateRecoveryKeysRequest({}),
      R.printOrderRequest({ game: 'BTC_24H', depositAmount: '10', direction: 'long', strikePrice: '1', leverage: '1' }),
      R.updateBuilderFeeRateRequest({ builderCode: 'MYCODE', feeRate: '0.05' }),
      R.claimReferralCodeRequest('MYCODE'),
    ];
    for (const s of specs) expect([s.path, OPERATION_TYPES[s.path]]).toEqual([s.path, s.type]);
  });

  it('print order (POST /game/deposit, deposit_to_game): direction 0/1, segments 1-1000, builder fields', () => {
    expect(
      R.printOrderRequest({
        game: 'BTC_24H',
        depositAmount: '1000.00',
        direction: 'short',
        strikePrice: '95000.00',
        leverage: '2.0',
        totalSegments: 7,
        idempotencyKey: '550E8400-E29B-41D4-A716-446655440000',
        builderCode: 'MYCODE',
        feeRate: '0.0002',
      }),
    ).toEqual({
      path: '/game/deposit',
      type: 'deposit_to_game',
      // docs "Create Print Order" request example, field for field
      data: {
        game: 'BTC_24H',
        deposit_amount: '1000.00',
        direction: 1,
        strike_price: '95000.00',
        leverage: '2.0',
        total_segments: 7,
        idempotency_key: '550e8400-e29b-41d4-a716-446655440000',
        builder_code: 'MYCODE',
        fee_rate: '0.0002',
      },
    });
    const long = R.printOrderRequest({ game: 'ETH_7D', depositAmount: '10', direction: 'long', strikePrice: '2000', leverage: '1' });
    expect(long.data).toEqual({ game: 'ETH_7D', deposit_amount: '10', direction: 0, strike_price: '2000', leverage: '1' });
    expect(() => R.printOrderRequest({ game: 'BTC_24H', depositAmount: '10', direction: 'long', strikePrice: '1', leverage: '1', totalSegments: 1001 })).toThrow(
      /1-1000/,
    );
    expect(() => R.printOrderRequest({ game: 'BTC_24H', depositAmount: '10', direction: 'up' as 'long', strikePrice: '1', leverage: '1' })).toThrow(/long or short/);
  });

  it('builder program owner/referral payloads match the docs "Data to be Signed" examples', () => {
    expect(R.updateBuilderFeeRateRequest({ builderCode: 'MYCODE', feeRate: '0.05' }).data).toEqual({ builder_code: 'MYCODE', fee_rate: '0.05' });
    expect(R.claimReferralCodeRequest('MYCODE').data).toEqual({ code: 'MYCODE' });
    expect(R.approveBuilderCodeRequest({ builderCode: 'MYCODE', maxFeeRate: '0.001' }).data).toEqual({ builder_code: 'MYCODE', max_fee_rate: '0.001' });
    expect(R.revokeBuilderCodeRequest('MYCODE').data).toEqual({ builder_code: 'MYCODE' });
  });

  it('agent revoke / IP whitelist / 2FA management and agent binding are account-key operations', () => {
    for (const s of [
      R.bindAgentWalletRequest('A'),
      R.revokeAgentWalletRequest('A'),
      R.addAgentWhitelistedIpRequest('A', '1.1.1.1'),
      R.removeAgentWhitelistedIpRequest('A', '1.1.1.1'),
      R.setAgentIpWhitelistEnabledRequest('A', false),
      R.beginTotpEnrollmentRequest({ label: 'x' }),
      R.renameTwoFactorFactorRequest({ factorId: CLOID, label: 'x' }),
      R.disableTwoFactorRequest({}),
    ]) {
      expect(R.MAIN_KEY_OPERATIONS.has(s.type)).toBe(true);
    }
    // docs "Who can sign": status may be signed by an agent; trading ops obviously too
    expect(R.MAIN_KEY_OPERATIONS.has('two_factor_status')).toBe(false);
    expect(R.MAIN_KEY_OPERATIONS.has('create_order')).toBe(false);
    // list uses `api_agent_key`, so no body collision with the signer's agent_wallet
    expect(R.listAgentIpWhitelistRequest('A').data).toEqual({ api_agent_key: 'A' });
  });

  it('normalises raw paths', () => {
    expect(normalizeApiPath('https://api.pacifica.fi/api/v1/orders/create?x=1')).toBe('/orders/create');
    expect(normalizeApiPath('orders/create')).toBe('/orders/create');
    expect(operationTypeForPath('/api/v1/account/margin')).toBe('update_margin_mode');
    expect(operationTypeForPath('/nope')).toBeUndefined();
  });
});
