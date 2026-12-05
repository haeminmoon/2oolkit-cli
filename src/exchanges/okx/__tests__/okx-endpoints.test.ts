import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OkxClient } from '../client';
import { okxPrehash, okxSign } from '../signing';
import { OKX_DOC_ENDPOINTS } from './docs-inventory';

/**
 * Request building for every endpoint added in the 2026-12-05 audit (and the docs inventory check):
 * method + path from the docs, query/body exactly as signed, auth headers only on private endpoints.
 */

interface Captured {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  authed: boolean;
  headers: Record<string, string>;
  rawBody?: string;
  /** pathname + raw query string exactly as sent. */
  requestPath: string;
}

function capture(): Captured[] {
  const calls: Captured[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const u = new URL(url);
      const headers = (init.headers ?? {}) as Record<string, string>;
      calls.push({
        method: String(init.method),
        path: u.pathname,
        query: Object.fromEntries(u.searchParams.entries()),
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
        rawBody: typeof init.body === 'string' ? init.body : undefined,
        authed: 'OK-ACCESS-SIGN' in headers,
        headers,
        requestPath: u.pathname + u.search,
      });
      return new Response(JSON.stringify({ code: '0', msg: '', data: [{ ok: true }] }), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const c = new OkxClient({ apiKey: 'k', secretKey: 's', passphrase: 'p' });

type Case = [name: string, call: () => Promise<unknown>, method: 'GET' | 'POST', path: string, sent: Record<string, unknown> | unknown[] | null, authed?: boolean];

const TRIGGER = [{ triggerAction: 'start', triggerStrategy: 'instant' }] as const;
const cases: Case[] = [
  // ── account ──
  ['activateOption', () => c.activateOption(), 'POST', '/api/v5/account/activate-option', {}],
  ['resetMmp', () => c.resetMmp({ instType: 'OPTION', instFamily: 'BTC-USD' }), 'POST', '/api/v5/account/mmp-reset', { instType: 'OPTION', instFamily: 'BTC-USD' }],
  [
    'setMmpConfig',
    () => c.setMmpConfig({ instFamily: 'BTC-USD', timeInterval: '5000', frozenInterval: '2000', qtyLimit: '100' }),
    'POST',
    '/api/v5/account/mmp-config',
    { instFamily: 'BTC-USD', timeInterval: '5000', frozenInterval: '2000', qtyLimit: '100' },
  ],
  ['getMmpConfig', () => c.getMmpConfig({ instFamily: 'BTC-USD' }), 'GET', '/api/v5/account/mmp-config', { instFamily: 'BTC-USD' }],
  [
    'movePositions',
    () => c.movePositions({ fromAcct: '0', toAcct: 'sub1', legs: [{ from: { posId: '1', sz: '2', side: 'sell' }, to: { posSide: 'net' } }], clientId: 'm1' }),
    'POST',
    '/api/v5/account/move-positions',
    { fromAcct: '0', toAcct: 'sub1', legs: [{ from: { posId: '1', sz: '2', side: 'sell' }, to: { posSide: 'net' } }], clientId: 'm1' },
  ],
  ['getMovePositionsHistory', () => c.getMovePositionsHistory({ state: 'filled', beginTs: '1', limit: 10 }), 'GET', '/api/v5/account/move-positions-history', { state: 'filled', beginTs: '1', limit: '10' }],
  ['setAutoEarn', () => c.setAutoEarn({ ccy: 'USDT', action: 'turn_on', earnType: '0' }), 'POST', '/api/v5/account/set-auto-earn', { ccy: 'USDT', action: 'turn_on', earnType: '0' }],
  ['getAutoEarnInfo', () => c.getAutoEarnInfo({ ccy: 'USDT' }), 'GET', '/api/v5/account/auto-earn-info', { ccy: 'USDT' }],
  // ── trade ──
  ['massCancel', () => c.massCancel({ instType: 'OPTION', instFamily: 'BTC-USD', lockInterval: '100' }), 'POST', '/api/v5/trade/mass-cancel', { instType: 'OPTION', instFamily: 'BTC-USD', lockInterval: '100' }],
  ['getOneClickRepayCurrencyList', () => c.getOneClickRepayCurrencyList({ debtType: 'cross' }), 'GET', '/api/v5/trade/one-click-repay-currency-list', { debtType: 'cross' }],
  ['oneClickRepay', () => c.oneClickRepay({ debtCcy: ['ETH', 'BTC'], repayCcy: 'USDT' }), 'POST', '/api/v5/trade/one-click-repay', { debtCcy: ['ETH', 'BTC'], repayCcy: 'USDT' }],
  ['getOneClickRepayHistory', () => c.getOneClickRepayHistory({ limit: 5 }), 'GET', '/api/v5/trade/one-click-repay-history', { limit: '5' }],
  ['getOneClickRepayCurrencyListV2', () => c.getOneClickRepayCurrencyListV2(), 'GET', '/api/v5/trade/one-click-repay-currency-list-v2', {}],
  ['oneClickRepayV2', () => c.oneClickRepayV2({ debtCcy: 'USDT', repayCcyList: ['USDC', 'BTC'] }), 'POST', '/api/v5/trade/one-click-repay-v2', { debtCcy: 'USDT', repayCcyList: ['USDC', 'BTC'] }],
  ['getOneClickRepayHistoryV2', () => c.getOneClickRepayHistoryV2({ after: '1' }), 'GET', '/api/v5/trade/one-click-repay-history-v2', { after: '1' }],
  // ── event contracts (public) ──
  ['getEventContractSeries', () => c.getEventContractSeries({ seriesId: 'BTC-ABOVE-DAILY' }), 'GET', '/api/v5/public/event-contract/series', { seriesId: 'BTC-ABOVE-DAILY' }, false],
  ['getEventContractEvents', () => c.getEventContractEvents({ seriesId: 'BTC-ABOVE-DAILY', state: 'live' }), 'GET', '/api/v5/public/event-contract/events', { seriesId: 'BTC-ABOVE-DAILY', state: 'live' }, false],
  ['getEventContractMarkets', () => c.getEventContractMarkets({ seriesId: 'BTC-ABOVE-DAILY', limit: 2 }), 'GET', '/api/v5/public/event-contract/markets', { seriesId: 'BTC-ABOVE-DAILY', limit: '2' }, false],
  // ── grid ──
  [
    'placeGridOrder',
    () => c.placeGridOrder({ instId: 'BTC-USDT', algoOrdType: 'grid', maxPx: '100', minPx: '50', gridNum: '10', quoteSz: '25', triggerParams: [...TRIGGER] }),
    'POST',
    '/api/v5/tradingBot/grid/order-algo',
    { instId: 'BTC-USDT', algoOrdType: 'grid', maxPx: '100', minPx: '50', gridNum: '10', quoteSz: '25', triggerParams: TRIGGER },
  ],
  ['amendGridBasicParam', () => c.amendGridBasicParam({ algoId: '1', minPx: '1', maxPx: '2', gridNum: '5' }), 'POST', '/api/v5/tradingBot/grid/amend-algo-basic-param', { algoId: '1', minPx: '1', maxPx: '2', gridNum: '5' }],
  ['amendGridOrder (empty string cancels TP)', () => c.amendGridOrder({ algoId: '1', instId: 'BTC-USDT', tpTriggerPx: '' }), 'POST', '/api/v5/tradingBot/grid/amend-order-algo', { algoId: '1', instId: 'BTC-USDT', tpTriggerPx: '' }],
  [
    'stopGridOrders (array body)',
    () => c.stopGridOrders([{ algoId: '1', instId: 'BTC-USDT', algoOrdType: 'grid', stopType: '1' }]),
    'POST',
    '/api/v5/tradingBot/grid/stop-order-algo',
    [{ algoId: '1', instId: 'BTC-USDT', algoOrdType: 'grid', stopType: '1' }],
  ],
  ['closeGridPosition', () => c.closeGridPosition({ algoId: '1', mktClose: true }), 'POST', '/api/v5/tradingBot/grid/close-position', { algoId: '1', mktClose: true }],
  ['cancelGridCloseOrder', () => c.cancelGridCloseOrder({ algoId: '1', ordId: '2' }), 'POST', '/api/v5/tradingBot/grid/cancel-close-order', { algoId: '1', ordId: '2' }],
  ['triggerGridOrder', () => c.triggerGridOrder({ algoId: '1' }), 'POST', '/api/v5/tradingBot/grid/order-instant-trigger', { algoId: '1' }],
  ['getGridOrdersPending', () => c.getGridOrdersPending({ algoOrdType: 'grid', limit: 5 }), 'GET', '/api/v5/tradingBot/grid/orders-algo-pending', { algoOrdType: 'grid', limit: '5' }],
  ['getGridOrdersHistory', () => c.getGridOrdersHistory({ algoOrdType: 'contract_grid' }), 'GET', '/api/v5/tradingBot/grid/orders-algo-history', { algoOrdType: 'contract_grid' }],
  ['getGridOrderDetails', () => c.getGridOrderDetails({ algoOrdType: 'grid', algoId: '1' }), 'GET', '/api/v5/tradingBot/grid/orders-algo-details', { algoOrdType: 'grid', algoId: '1' }],
  ['getGridSubOrders', () => c.getGridSubOrders({ algoOrdType: 'grid', algoId: '1', type: 'live' }), 'GET', '/api/v5/tradingBot/grid/sub-orders', { algoOrdType: 'grid', algoId: '1', type: 'live' }],
  ['getGridPositions', () => c.getGridPositions({ algoOrdType: 'contract_grid', algoId: '1' }), 'GET', '/api/v5/tradingBot/grid/positions', { algoOrdType: 'contract_grid', algoId: '1' }],
  ['withdrawGridIncome', () => c.withdrawGridIncome({ algoId: '1' }), 'POST', '/api/v5/tradingBot/grid/withdraw-income', { algoId: '1' }],
  ['computeGridMarginBalance', () => c.computeGridMarginBalance({ algoId: '1', type: 'add', amt: '5' }), 'POST', '/api/v5/tradingBot/grid/compute-margin-balance', { algoId: '1', type: 'add', amt: '5' }],
  ['adjustGridMarginBalance', () => c.adjustGridMarginBalance({ algoId: '1', type: 'reduce', percent: '10' }), 'POST', '/api/v5/tradingBot/grid/margin-balance', { algoId: '1', type: 'reduce', percent: '10' }],
  ['addGridInvestment', () => c.addGridInvestment({ algoId: '1', amt: '10', allowReinvestProfit: 'false' }), 'POST', '/api/v5/tradingBot/grid/adjust-investment', { algoId: '1', amt: '10', allowReinvestProfit: 'false' }],
  ['getGridAiParam', () => c.getGridAiParam({ algoOrdType: 'grid', instId: 'BTC-USDT' }), 'GET', '/api/v5/tradingBot/grid/ai-param', { algoOrdType: 'grid', instId: 'BTC-USDT' }, false],
  [
    'computeGridMinInvestment (public POST)',
    () => c.computeGridMinInvestment({ instId: 'BTC-USDT', algoOrdType: 'grid', maxPx: '100', minPx: '50', gridNum: '10', runType: '1' }),
    'POST',
    '/api/v5/tradingBot/grid/min-investment',
    { instId: 'BTC-USDT', algoOrdType: 'grid', maxPx: '100', minPx: '50', gridNum: '10', runType: '1' },
    false,
  ],
  ['getRsiBackTesting', () => c.getRsiBackTesting({ instId: 'BTC-USDT', timeframe: '15m', thold: '30', timePeriod: '14' }), 'GET', '/api/v5/tradingBot/public/rsi-back-testing', { instId: 'BTC-USDT', timeframe: '15m', thold: '30', timePeriod: '14' }, false],
  ['getGridMaxQuantity', () => c.getGridMaxQuantity({ instId: 'BTC-USDT', runType: '1', algoOrdType: 'grid', maxPx: '100', minPx: '50' }), 'GET', '/api/v5/tradingBot/grid/grid-quantity', { instId: 'BTC-USDT', runType: '1', algoOrdType: 'grid', maxPx: '100', minPx: '50' }, false],
  ['copyGridOrder', () => c.copyGridOrder({ instId: 'BTC-USDT', algoOrdType: 'grid', sourceAlgoId: '9', quoteSz: '50' }), 'POST', '/api/v5/tradingBot/grid/copy-order-algo', { instId: 'BTC-USDT', algoOrdType: 'grid', sourceAlgoId: '9', quoteSz: '50' }],
  // ── DCA ──
  [
    'placeDcaOrder',
    () => c.placeDcaOrder({ instId: 'BTC-USDT', algoOrdType: 'spot_dca', initOrdAmt: '10', maxSafetyOrds: '0', tpPct: '0.05', lever: '1', triggerParams: [...TRIGGER] }),
    'POST',
    '/api/v5/tradingBot/dca/create',
    { instId: 'BTC-USDT', algoOrdType: 'spot_dca', initOrdAmt: '10', maxSafetyOrds: '0', tpPct: '0.05', lever: '1', triggerParams: TRIGGER },
  ],
  [
    'amendDcaOrder',
    () =>
      c.amendDcaOrder({ algoId: '1', pxSteps: '0.01', pxStepsMult: '1', volMult: '1', tpPct: '0.05', slPct: '0.1', initOrdAmt: '10', safetyOrdAmt: '10', maxSafetyOrds: '3', reserveFunds: false, triggerParams: [...TRIGGER] }),
    'POST',
    '/api/v5/tradingBot/dca/amend-order-algo',
    { algoId: '1', pxSteps: '0.01', pxStepsMult: '1', volMult: '1', tpPct: '0.05', slPct: '0.1', initOrdAmt: '10', safetyOrdAmt: '10', maxSafetyOrds: '3', reserveFunds: false, triggerParams: TRIGGER },
  ],
  ['stopDcaOrder', () => c.stopDcaOrder({ algoId: '1', algoOrdType: 'spot_dca', stopType: '2' }), 'POST', '/api/v5/tradingBot/dca/stop', { algoId: '1', algoOrdType: 'spot_dca', stopType: '2' }],
  ['getDcaOrdersPending', () => c.getDcaOrdersPending({ algoOrdType: 'spot_dca' }), 'GET', '/api/v5/tradingBot/dca/ongoing-list', { algoOrdType: 'spot_dca' }],
  ['getDcaOrdersHistory', () => c.getDcaOrdersHistory({ algoOrdType: 'contract_dca' }), 'GET', '/api/v5/tradingBot/dca/history-list', { algoOrdType: 'contract_dca' }],
  ['getDcaSubOrders', () => c.getDcaSubOrders({ algoId: '1', algoOrdType: 'spot_dca', cycleId: '2' }), 'GET', '/api/v5/tradingBot/dca/orders', { algoId: '1', algoOrdType: 'spot_dca', cycleId: '2' }],
  ['addDcaInvestment', () => c.addDcaInvestment({ algoId: '1', algoOrdType: 'spot_dca', price: '100', amt: '5' }), 'POST', '/api/v5/tradingBot/dca/orders/manual-buy', { algoId: '1', algoOrdType: 'spot_dca', price: '100', amt: '5' }],
  ['setDcaReinvestment', () => c.setDcaReinvestment({ algoId: '1', algoOrdType: 'contract_dca', allowReinvest: true }), 'POST', '/api/v5/tradingBot/dca/settings/reinvestment', { algoId: '1', algoOrdType: 'contract_dca', allowReinvest: true }],
  ['setDcaTakeProfit', () => c.setDcaTakeProfit({ algoId: '1', algoOrdType: 'contract_dca', tpPrice: '120' }), 'POST', '/api/v5/tradingBot/dca/settings/take-profit', { algoId: '1', algoOrdType: 'contract_dca', tpPrice: '120' }],
  ['getDcaPositionDetails', () => c.getDcaPositionDetails({ algoId: '1', algoOrdType: 'contract_dca' }), 'GET', '/api/v5/tradingBot/dca/position-details', { algoId: '1', algoOrdType: 'contract_dca' }],
  ['getDcaCycles', () => c.getDcaCycles({ algoId: '1', algoOrdType: 'spot_dca' }), 'GET', '/api/v5/tradingBot/dca/cycle-list', { algoId: '1', algoOrdType: 'spot_dca' }],
  ['addDcaMargin', () => c.addDcaMargin({ algoId: '1', amt: '5' }), 'POST', '/api/v5/tradingBot/dca/margin/add', { algoId: '1', amt: '5' }],
  ['reduceDcaMargin', () => c.reduceDcaMargin({ algoId: '1', amt: '5' }), 'POST', '/api/v5/tradingBot/dca/margin/reduce', { algoId: '1', amt: '5' }],
  // ── signal ──
  ['createSignal', () => c.createSignal({ signalChanName: 'n' }), 'POST', '/api/v5/tradingBot/signal/create-signal', { signalChanName: 'n' }],
  ['getSignals', () => c.getSignals({ signalSourceType: '1' }), 'GET', '/api/v5/tradingBot/signal/signals', { signalSourceType: '1' }],
  [
    'placeSignalBot',
    () => c.placeSignalBot({ signalChanId: '1', lever: '10', investAmt: '100', subOrdType: '9', instIds: ['BTC-USDT-SWAP'] }),
    'POST',
    '/api/v5/tradingBot/signal/order-algo',
    { signalChanId: '1', lever: '10', investAmt: '100', subOrdType: '9', instIds: ['BTC-USDT-SWAP'] },
  ],
  ['stopSignalBots (array body)', () => c.stopSignalBots([{ algoId: '1' }]), 'POST', '/api/v5/tradingBot/signal/stop-order-algo', [{ algoId: '1' }]],
  ['adjustSignalMarginBalance', () => c.adjustSignalMarginBalance({ algoId: '1', type: 'add', amt: '5' }), 'POST', '/api/v5/tradingBot/signal/margin-balance', { algoId: '1', type: 'add', amt: '5' }],
  ['amendSignalTpSl', () => c.amendSignalTpSl({ algoId: '1', exitSettingParam: { tpSlType: 'pnl', tpPct: '0.1' } }), 'POST', '/api/v5/tradingBot/signal/amendTPSL', { algoId: '1', exitSettingParam: { tpSlType: 'pnl', tpPct: '0.1' } }],
  ['setSignalInstruments', () => c.setSignalInstruments({ algoId: '1', instIds: ['A'], includeAll: false }), 'POST', '/api/v5/tradingBot/signal/set-instruments', { algoId: '1', instIds: ['A'], includeAll: false }],
  ['getSignalBotDetails', () => c.getSignalBotDetails({ algoOrdType: 'contract', algoId: '1' }), 'GET', '/api/v5/tradingBot/signal/orders-algo-details', { algoOrdType: 'contract', algoId: '1' }],
  ['getSignalBotsPending', () => c.getSignalBotsPending({ algoOrdType: 'contract' }), 'GET', '/api/v5/tradingBot/signal/orders-algo-pending', { algoOrdType: 'contract' }],
  ['getSignalBotsHistory', () => c.getSignalBotsHistory({ algoOrdType: 'contract', algoId: '1' }), 'GET', '/api/v5/tradingBot/signal/orders-algo-history', { algoOrdType: 'contract', algoId: '1' }],
  ['getSignalBotPositions', () => c.getSignalBotPositions({ algoOrdType: 'contract', algoId: '1' }), 'GET', '/api/v5/tradingBot/signal/positions', { algoOrdType: 'contract', algoId: '1' }],
  ['getSignalBotPositionsHistory', () => c.getSignalBotPositionsHistory({ algoId: '1' }), 'GET', '/api/v5/tradingBot/signal/positions-history', { algoId: '1' }],
  ['closeSignalBotPosition', () => c.closeSignalBotPosition({ algoId: '1', instId: 'BTC-USDT-SWAP' }), 'POST', '/api/v5/tradingBot/signal/close-position', { algoId: '1', instId: 'BTC-USDT-SWAP' }],
  [
    'placeSignalSubOrder',
    () => c.placeSignalSubOrder({ instId: 'BTC-USDT-SWAP', algoId: '1', side: 'buy', ordType: 'limit', sz: '2', px: '100' }),
    'POST',
    '/api/v5/tradingBot/signal/sub-order',
    { instId: 'BTC-USDT-SWAP', algoId: '1', side: 'buy', ordType: 'limit', sz: '2', px: '100' },
  ],
  ['cancelSignalSubOrder', () => c.cancelSignalSubOrder({ algoId: '1', instId: 'X', signalOrdId: '2' }), 'POST', '/api/v5/tradingBot/signal/cancel-sub-order', { algoId: '1', instId: 'X', signalOrdId: '2' }],
  ['getSignalSubOrders', () => c.getSignalSubOrders({ algoId: '1', algoOrdType: 'contract', state: 'live' }), 'GET', '/api/v5/tradingBot/signal/sub-orders', { algoId: '1', algoOrdType: 'contract', state: 'live' }],
  ['getSignalEventHistory', () => c.getSignalEventHistory({ algoId: '1' }), 'GET', '/api/v5/tradingBot/signal/event-history', { algoId: '1' }],
  // ── recurring buy ──
  [
    'placeRecurringBuy',
    () =>
      c.placeRecurringBuy({
        stgyName: 'x',
        recurringList: [{ ccy: 'BTC', ratio: '1' }],
        period: 'daily',
        recurringTime: '9',
        timeZone: '8',
        amt: '10',
        investmentCcy: 'USDT',
        tdMode: 'cash',
      }),
    'POST',
    '/api/v5/tradingBot/recurring/order-algo',
    { stgyName: 'x', recurringList: [{ ccy: 'BTC', ratio: '1' }], period: 'daily', recurringTime: '9', timeZone: '8', amt: '10', investmentCcy: 'USDT', tdMode: 'cash' },
  ],
  ['amendRecurringBuy', () => c.amendRecurringBuy({ algoId: '1', stgyName: 'y' }), 'POST', '/api/v5/tradingBot/recurring/amend-order-algo', { algoId: '1', stgyName: 'y' }],
  ['stopRecurringBuys (array body)', () => c.stopRecurringBuys([{ algoId: '1' }]), 'POST', '/api/v5/tradingBot/recurring/stop-order-algo', [{ algoId: '1' }]],
  ['getRecurringBuysPending', () => c.getRecurringBuysPending(), 'GET', '/api/v5/tradingBot/recurring/orders-algo-pending', {}],
  ['getRecurringBuysHistory', () => c.getRecurringBuysHistory({ limit: 1 }), 'GET', '/api/v5/tradingBot/recurring/orders-algo-history', { limit: '1' }],
  ['getRecurringBuyDetails', () => c.getRecurringBuyDetails({ algoId: '1' }), 'GET', '/api/v5/tradingBot/recurring/orders-algo-details', { algoId: '1' }],
  ['getRecurringBuySubOrders', () => c.getRecurringBuySubOrders({ algoId: '1' }), 'GET', '/api/v5/tradingBot/recurring/sub-orders', { algoId: '1' }],
  [
    'amendRecurringBuyTime',
    () => c.amendRecurringBuyTime({ algoId: '1', recurringTimeType: '1', timeZone: '8', period: 'weekly', recurringDay: '1', recurringTime: '0' }),
    'POST',
    '/api/v5/tradingBot/recurring/amend-recurring-time',
    { algoId: '1', recurringTimeType: '1', timeZone: '8', period: 'weekly', recurringDay: '1', recurringTime: '0' },
  ],
  ['amendRecurringBuyAmount', () => c.amendRecurringBuyAmount({ algoId: '1', amount: '20' }), 'POST', '/api/v5/tradingBot/recurring/amend-recurring-amount', { algoId: '1', amount: '20' }],
  ['addRecurringBuyInvestment', () => c.addRecurringBuyInvestment({ algoId: '1', amount: '20' }), 'POST', '/api/v5/tradingBot/recurring/add-investment', { algoId: '1', amount: '20' }],
  ['pauseRecurringBuy', () => c.pauseRecurringBuy({ algoId: '1' }), 'POST', '/api/v5/tradingBot/recurring/pause', { algoId: '1' }],
  ['restartRecurringBuy', () => c.restartRecurringBuy({ algoId: '1' }), 'POST', '/api/v5/tradingBot/recurring/restart', { algoId: '1' }],
  [
    'amendRecurringBuyPriceRange',
    () => c.amendRecurringBuyPriceRange({ algoId: '1', recurringList: [{ ccy: 'BTC', minPx: '', maxPx: '100000' }] }),
    'POST',
    '/api/v5/tradingBot/recurring/amend-price-range',
    { algoId: '1', recurringList: [{ ccy: 'BTC', minPx: '', maxPx: '100000' }] },
  ],
  // ── block trading ──
  ['getRfqCounterparties', () => c.getRfqCounterparties(), 'GET', '/api/v5/rfq/counterparties', {}],
  [
    'createRfq',
    () => c.createRfq({ counterparties: ['DSK2'], legs: [{ instId: 'BTC-USDT-SWAP', sz: '25', side: 'buy' }], anonymous: true }),
    'POST',
    '/api/v5/rfq/create-rfq',
    { counterparties: ['DSK2'], legs: [{ instId: 'BTC-USDT-SWAP', sz: '25', side: 'buy' }], anonymous: true },
  ],
  ['cancelRfq', () => c.cancelRfq({ rfqId: '1' }), 'POST', '/api/v5/rfq/cancel-rfq', { rfqId: '1' }],
  ['cancelBatchRfqs', () => c.cancelBatchRfqs({ rfqIds: ['1', '2'] }), 'POST', '/api/v5/rfq/cancel-batch-rfqs', { rfqIds: ['1', '2'] }],
  ['cancelAllRfqs', () => c.cancelAllRfqs(), 'POST', '/api/v5/rfq/cancel-all-rfqs', {}],
  ['executeQuote', () => c.executeQuote({ rfqId: '1', quoteId: '2' }), 'POST', '/api/v5/rfq/execute-quote', { rfqId: '1', quoteId: '2' }],
  ['getQuoteProducts', () => c.getQuoteProducts(), 'GET', '/api/v5/rfq/maker-instrument-settings', {}],
  [
    'setQuoteProducts (array body)',
    () => c.setQuoteProducts([{ instType: 'OPTION', data: [{ instFamily: 'BTC-USD', maxBlockSz: '10000', makerPxBand: '5' }] }]),
    'POST',
    '/api/v5/rfq/maker-instrument-settings',
    [{ instType: 'OPTION', data: [{ instFamily: 'BTC-USD', maxBlockSz: '10000', makerPxBand: '5' }] }],
  ],
  ['resetRfqMmp', () => c.resetRfqMmp(), 'POST', '/api/v5/rfq/mmp-reset', {}],
  ['setRfqMmpConfig', () => c.setRfqMmpConfig({ timeInterval: '5000', frozenInterval: '2000', countLimit: '100' }), 'POST', '/api/v5/rfq/mmp-config', { timeInterval: '5000', frozenInterval: '2000', countLimit: '100' }],
  ['getRfqMmpConfig', () => c.getRfqMmpConfig(), 'GET', '/api/v5/rfq/mmp-config', {}],
  [
    'createQuote',
    () => c.createQuote({ rfqId: '1', quoteSide: 'sell', legs: [{ instId: 'BTC-USDT-SWAP', sz: '25', px: '90000', side: 'buy' }], expiresIn: '60' }),
    'POST',
    '/api/v5/rfq/create-quote',
    { rfqId: '1', quoteSide: 'sell', legs: [{ instId: 'BTC-USDT-SWAP', sz: '25', px: '90000', side: 'buy' }], expiresIn: '60' },
  ],
  ['cancelQuote', () => c.cancelQuote({ clQuoteId: 'q1' }), 'POST', '/api/v5/rfq/cancel-quote', { clQuoteId: 'q1' }],
  ['cancelBatchQuotes', () => c.cancelBatchQuotes({ quoteIds: ['1'] }), 'POST', '/api/v5/rfq/cancel-batch-quotes', { quoteIds: ['1'] }],
  ['cancelAllQuotes', () => c.cancelAllQuotes(), 'POST', '/api/v5/rfq/cancel-all-quotes', {}],
  ['rfqCancelAllAfter', () => c.rfqCancelAllAfter({ timeOut: '60' }), 'POST', '/api/v5/rfq/cancel-all-after', { timeOut: '60' }],
  ['getRfqs', () => c.getRfqs({ state: 'active' }), 'GET', '/api/v5/rfq/rfqs', { state: 'active' }],
  ['getQuotes', () => c.getQuotes({ rfqId: '1' }), 'GET', '/api/v5/rfq/quotes', { rfqId: '1' }],
  ['getRfqTrades', () => c.getRfqTrades({ beginTs: '1', isSuccessful: false }), 'GET', '/api/v5/rfq/trades', { beginTs: '1', isSuccessful: 'false' }],
  ['getRfqPublicTrades', () => c.getRfqPublicTrades({ limit: 2 }), 'GET', '/api/v5/rfq/public-trades', { limit: '2' }, false],
  ['getBlockTickers', () => c.getBlockTickers({ instType: 'SWAP' }), 'GET', '/api/v5/market/block-tickers', { instType: 'SWAP' }, false],
  ['getBlockTicker', () => c.getBlockTicker({ instId: 'BTC-USDT-SWAP' }), 'GET', '/api/v5/market/block-ticker', { instId: 'BTC-USDT-SWAP' }, false],
  ['getPublicBlockTrades', () => c.getPublicBlockTrades({ instId: 'BTC-USDT-SWAP' }), 'GET', '/api/v5/public/block-trades', { instId: 'BTC-USDT-SWAP' }, false],
  // ── spread ──
  [
    'placeSpreadOrder',
    () => c.placeSpreadOrder({ sprdId: 'BTC-USDT_BTC-USDT-SWAP', side: 'buy', ordType: 'limit', sz: '0.1', px: '-25', clOrdId: 'a1' }),
    'POST',
    '/api/v5/sprd/order',
    { sprdId: 'BTC-USDT_BTC-USDT-SWAP', side: 'buy', ordType: 'limit', sz: '0.1', px: '-25', clOrdId: 'a1' },
  ],
  ['cancelSpreadOrder', () => c.cancelSpreadOrder({ ordId: '1' }), 'POST', '/api/v5/sprd/cancel-order', { ordId: '1' }],
  ['massCancelSpreadOrders', () => c.massCancelSpreadOrders({ sprdId: 'S' }), 'POST', '/api/v5/sprd/mass-cancel', { sprdId: 'S' }],
  ['amendSpreadOrder', () => c.amendSpreadOrder({ ordId: '1', newSz: '2' }), 'POST', '/api/v5/sprd/amend-order', { ordId: '1', newSz: '2' }],
  ['getSpreadOrder', () => c.getSpreadOrder({ clOrdId: 'a1' }), 'GET', '/api/v5/sprd/order', { clOrdId: 'a1' }],
  ['getSpreadOrdersPending', () => c.getSpreadOrdersPending({ sprdId: 'S' }), 'GET', '/api/v5/sprd/orders-pending', { sprdId: 'S' }],
  ['getSpreadOrdersHistory', () => c.getSpreadOrdersHistory({ state: 'filled' }), 'GET', '/api/v5/sprd/orders-history', { state: 'filled' }],
  ['getSpreadOrdersHistoryArchive', () => c.getSpreadOrdersHistoryArchive({ instType: 'SWAP' }), 'GET', '/api/v5/sprd/orders-history-archive', { instType: 'SWAP' }],
  ['getSpreadTrades', () => c.getSpreadTrades({ ordId: '1' }), 'GET', '/api/v5/sprd/trades', { ordId: '1' }],
  ['getSpreads', () => c.getSpreads({ baseCcy: 'BTC' }), 'GET', '/api/v5/sprd/spreads', { baseCcy: 'BTC' }, false],
  ['getSpreadOrderBook', () => c.getSpreadOrderBook({ sprdId: 'S', sz: 5 }), 'GET', '/api/v5/sprd/books', { sprdId: 'S', sz: '5' }, false],
  ['getSpreadTicker', () => c.getSpreadTicker({ sprdId: 'S' }), 'GET', '/api/v5/market/sprd-ticker', { sprdId: 'S' }, false],
  ['getSpreadPublicTrades', () => c.getSpreadPublicTrades({ sprdId: 'S' }), 'GET', '/api/v5/sprd/public-trades', { sprdId: 'S' }, false],
  ['getSpreadCandles', () => c.getSpreadCandles({ sprdId: 'S', bar: '1H', limit: 3 }), 'GET', '/api/v5/market/sprd-candles', { sprdId: 'S', bar: '1H', limit: '3' }, false],
  ['getSpreadHistoryCandles', () => c.getSpreadHistoryCandles({ sprdId: 'S' }), 'GET', '/api/v5/market/sprd-history-candles', { sprdId: 'S' }, false],
  ['spreadCancelAllAfter', () => c.spreadCancelAllAfter({ timeOut: '0' }), 'POST', '/api/v5/sprd/cancel-all-after', { timeOut: '0' }],
  // ── changed in the audit ──
  ['getAssetBills thirdPartyType', () => c.getAssetBills({ thirdPartyType: '2' }), 'GET', '/api/v5/asset/bills', { thirdPartyType: '2' }],
];

describe('okx endpoints: method, path, params and auth per the docs', () => {
  it.each(cases)('%s', async (_name, call, method, p, sent, authed = true) => {
    const calls = capture();
    await call();
    expect(calls).toHaveLength(1);
    const req = calls[0];
    expect(req.method).toBe(method);
    expect(req.path).toBe(p);
    expect(req.authed).toBe(authed);
    if (method === 'GET') {
      expect(req.query).toEqual(sent);
      expect(req.body).toBeUndefined();
    } else expect(req.body).toEqual(sent);
    // every documented path is in the docs inventory with this method
    expect(OKX_DOC_ENDPOINTS.some((e) => e.method === method && e.path === p)).toBe(true);
  });

  it('signs the exact array body it sends (stop-order-algo)', async () => {
    const calls = capture();
    await c.stopSignalBots([{ algoId: '448965992920907776' }]);
    const { headers, rawBody } = calls[0];
    expect(rawBody).toBe('[{"algoId":"448965992920907776"}]');
    expect(headers['OK-ACCESS-SIGN']).toBe(okxSign(okxPrehash(headers['OK-ACCESS-TIMESTAMP'], 'POST', '/api/v5/tradingBot/signal/stop-order-algo', rawBody), 's'));
  });

  it('client-side guards reject what OKX would reject, before sending', async () => {
    const calls = capture();
    await expect(c.stopGridOrders([])).rejects.toThrow('1-10');
    await expect(c.stopSignalBots(Array.from({ length: 11 }, (_, i) => ({ algoId: String(i) })))).rejects.toThrow('1-10');
    await expect(c.closeGridPosition({ algoId: '1', mktClose: false })).rejects.toThrow('sz and px');
    await expect(c.adjustGridMarginBalance({ algoId: '1', type: 'add' })).rejects.toThrow('amt or percent');
    await expect(c.createRfq({ counterparties: ['A'], legs: [] })).rejects.toThrow('1-15 legs');
    await expect(c.createRfq({ counterparties: [], legs: [{ instId: 'X', sz: '1', side: 'buy' }] })).rejects.toThrow('counterparties');
    await expect(c.cancelRfq({})).rejects.toThrow('rfqId or clRfqId');
    await expect(c.cancelBatchQuotes({ quoteIds: Array.from({ length: 101 }, (_, i) => String(i)) })).rejects.toThrow('100');
    await expect(c.placeSpreadOrder({ sprdId: 'S', side: 'buy', ordType: 'limit', sz: '1' })).rejects.toThrow('px is required');
    await expect(c.amendSpreadOrder({ ordId: '1' })).rejects.toThrow('newSz or newPx');
    await expect(c.placeSignalSubOrder({ instId: 'X', algoId: '1', side: 'buy', ordType: 'limit', sz: '1' })).rejects.toThrow('px is required');
    expect(calls).toHaveLength(0);
  });
});

/** Every pre-existing signed endpoint (public ones are exercised live): method, path, params and signing headers. */
const privateCases: Case[] = [
  ['getEconomicCalendar', () => (c as any).getEconomicCalendar({"importance": "3"}), 'GET', '/api/v5/public/economic-calendar', {"importance": "3"}],
  ['getAccountInstruments', () => (c as any).getAccountInstruments({"instType": "SWAP"}), 'GET', '/api/v5/account/instruments', {"instType": "SWAP"}],
  ['getBalance', () => (c as any).getBalance({"ccy": "BTC,USDT"}), 'GET', '/api/v5/account/balance', {"ccy": "BTC,USDT"}],
  ['getPositions', () => (c as any).getPositions({"instType": "SWAP"}), 'GET', '/api/v5/account/positions', {"instType": "SWAP"}],
  ['getPositionsHistory', () => (c as any).getPositionsHistory({"instType": "SWAP", "limit": 10}), 'GET', '/api/v5/account/positions-history', {"instType": "SWAP", "limit": "10"}],
  ['getAccountPositionRisk', () => (c as any).getAccountPositionRisk({"instType": "SWAP"}), 'GET', '/api/v5/account/account-position-risk', {"instType": "SWAP"}],
  ['getBills', () => (c as any).getBills({"ccy": "USDT", "begin": "1", "end": "2"}), 'GET', '/api/v5/account/bills', {"ccy": "USDT", "begin": "1", "end": "2"}],
  ['getBillsArchive', () => (c as any).getBillsArchive({"type": "2"}), 'GET', '/api/v5/account/bills-archive', {"type": "2"}],
  ['applyBillsHistoryArchive', () => (c as any).applyBillsHistoryArchive({"year": "2025", "quarter": "Q1"}), 'POST', '/api/v5/account/bills-history-archive', {"year": "2025", "quarter": "Q1"}],
  ['getBillsHistoryArchive', () => (c as any).getBillsHistoryArchive({"year": "2025", "quarter": "Q1"}), 'GET', '/api/v5/account/bills-history-archive', {"year": "2025", "quarter": "Q1"}],
  ['getBillTypes', () => (c as any).getBillTypes({"type": "1,2"}), 'GET', '/api/v5/account/subtypes', {"type": "1,2"}],
  ['getAccountConfig', () => (c as any).getAccountConfig(), 'GET', '/api/v5/account/config', {}],
  ['setPositionMode', () => (c as any).setPositionMode({"posMode": "net_mode"}), 'POST', '/api/v5/account/set-position-mode', {"posMode": "net_mode"}],
  ['setLeverage', () => (c as any).setLeverage({"lever": "5", "mgnMode": "cross", "instId": "BTC-USDT-SWAP"}), 'POST', '/api/v5/account/set-leverage', {"lever": "5", "mgnMode": "cross", "instId": "BTC-USDT-SWAP"}],
  ['getMaxSize', () => (c as any).getMaxSize({"instId": "BTC-USDT-SWAP", "tdMode": "cross"}), 'GET', '/api/v5/account/max-size', {"instId": "BTC-USDT-SWAP", "tdMode": "cross"}],
  ['getMaxAvailSize', () => (c as any).getMaxAvailSize({"instId": "BTC-USDT", "tdMode": "cross", "reduceOnly": true}), 'GET', '/api/v5/account/max-avail-size', {"instId": "BTC-USDT", "tdMode": "cross", "reduceOnly": "true"}],
  ['adjustPositionMargin', () => (c as any).adjustPositionMargin({"instId": "BTC-USDT-SWAP", "posSide": "net", "type": "add", "amt": "10"}), 'POST', '/api/v5/account/position/margin-balance', {"instId": "BTC-USDT-SWAP", "posSide": "net", "type": "add", "amt": "10"}],
  ['getLeverage', () => (c as any).getLeverage({"mgnMode": "cross", "instId": "BTC-USDT-SWAP"}), 'GET', '/api/v5/account/leverage-info', {"mgnMode": "cross", "instId": "BTC-USDT-SWAP"}],
  ['getAdjustLeverageInfo', () => (c as any).getAdjustLeverageInfo({"instType": "SWAP", "mgnMode": "cross", "lever": "3", "instId": "BTC-USDT-SWAP"}), 'GET', '/api/v5/account/adjust-leverage-info', {"instType": "SWAP", "mgnMode": "cross", "lever": "3", "instId": "BTC-USDT-SWAP"}],
  ['getMaxLoan', () => (c as any).getMaxLoan({"mgnMode": "cross", "instId": "BTC-USDT"}), 'GET', '/api/v5/account/max-loan', {"mgnMode": "cross", "instId": "BTC-USDT"}],
  ['getTradeFee', () => (c as any).getTradeFee({"instType": "SPOT", "instId": "BTC-USDT"}), 'GET', '/api/v5/account/trade-fee', {"instType": "SPOT", "instId": "BTC-USDT"}],
  ['getInterestAccrued', () => (c as any).getInterestAccrued({"ccy": "USDT"}), 'GET', '/api/v5/account/interest-accrued', {"ccy": "USDT"}],
  ['getInterestRate', () => (c as any).getInterestRate({"ccy": "USDT"}), 'GET', '/api/v5/account/interest-rate', {"ccy": "USDT"}],
  ['setFeeType', () => (c as any).setFeeType({"feeType": "1"}), 'POST', '/api/v5/account/set-fee-type', {"feeType": "1"}],
  ['setGreeks', () => (c as any).setGreeks({"greeksType": "PA"}), 'POST', '/api/v5/account/set-greeks', {"greeksType": "PA"}],
  ['setIsolatedMode', () => (c as any).setIsolatedMode({"isoMode": "automatic", "type": "MARGIN"}), 'POST', '/api/v5/account/set-isolated-mode', {"isoMode": "automatic", "type": "MARGIN"}],
  ['getMaxWithdrawal', () => (c as any).getMaxWithdrawal({"ccy": "USDT"}), 'GET', '/api/v5/account/max-withdrawal', {"ccy": "USDT"}],
  ['getRiskState', () => (c as any).getRiskState(), 'GET', '/api/v5/account/risk-state', {}],
  ['getInterestLimits', () => (c as any).getInterestLimits({"ccy": "USDT"}), 'GET', '/api/v5/account/interest-limits', {"ccy": "USDT"}],
  ['spotManualBorrowRepay', () => (c as any).spotManualBorrowRepay({"ccy": "USDT", "side": "borrow", "amt": "10"}), 'POST', '/api/v5/account/spot-manual-borrow-repay', {"ccy": "USDT", "side": "borrow", "amt": "10"}],
  ['setAutoRepay', () => (c as any).setAutoRepay({"autoRepay": true}), 'POST', '/api/v5/account/set-auto-repay', {"autoRepay": true}],
  ['getSpotBorrowRepayHistory', () => (c as any).getSpotBorrowRepayHistory({"type": "auto_borrow"}), 'GET', '/api/v5/account/spot-borrow-repay-history', {"type": "auto_borrow"}],
  ['positionBuilder', () => (c as any).positionBuilder({"acctLv": "4", "simPos": [{"instId": "BTC-USDT-SWAP", "pos": "10", "avgPx": "100000"}]}), 'POST', '/api/v5/account/position-builder', {"acctLv": "4", "simPos": [{"instId": "BTC-USDT-SWAP", "pos": "10", "avgPx": "100000"}]}],
  ['positionBuilderGraph', () => (c as any).positionBuilderGraph({"type": "mmr", "mmrConfig": {"acctLv": "3", "lever": "1"}}), 'POST', '/api/v5/account/position-builder-graph', {"type": "mmr", "mmrConfig": {"acctLv": "3", "lever": "1"}}],
  ['setRiskOffsetAmount', () => (c as any).setRiskOffsetAmount({"ccy": "BTC", "clSpotInUseAmt": "0.5"}), 'POST', '/api/v5/account/set-riskOffset-amt', {"ccy": "BTC", "clSpotInUseAmt": "0.5"}],
  ['getGreeks', () => (c as any).getGreeks({"ccy": "BTC"}), 'GET', '/api/v5/account/greeks', {"ccy": "BTC"}],
  ['getPmPositionLimitation', () => (c as any).getPmPositionLimitation({"instType": "SWAP", "instFamily": "BTC-USDT"}), 'GET', '/api/v5/account/position-tiers', {"instType": "SWAP", "instFamily": "BTC-USDT"}],
  ['activateFeature', () => (c as any).activateFeature({"feature": "1"}), 'POST', '/api/v5/account/activate-feature', {"feature": "1"}],
  ['setAutoLoan', () => (c as any).setAutoLoan({"autoLoan": false}), 'POST', '/api/v5/account/set-auto-loan', {"autoLoan": false}],
  ['presetAccountLevelSwitch', () => (c as any).presetAccountLevelSwitch({"acctLv": "2", "lever": "5"}), 'POST', '/api/v5/account/account-level-switch-preset', {"acctLv": "2", "lever": "5"}],
  ['precheckAccountLevelSwitch', () => (c as any).precheckAccountLevelSwitch({"acctLv": "3"}), 'GET', '/api/v5/account/set-account-switch-precheck', {"acctLv": "3"}],
  ['setAccountLevel', () => (c as any).setAccountLevel({"acctLv": "2"}), 'POST', '/api/v5/account/set-account-level', {"acctLv": "2"}],
  ['setCollateralAssets', () => (c as any).setCollateralAssets({"type": "custom", "collateralEnabled": true, "ccyList": ["BTC", "ETH"]}), 'POST', '/api/v5/account/set-collateral-assets', {"type": "custom", "collateralEnabled": true, "ccyList": ["BTC", "ETH"]}],
  ['getCollateralAssets', () => (c as any).getCollateralAssets({"collateralEnabled": true}), 'GET', '/api/v5/account/collateral-assets', {"collateralEnabled": "true"}],
  ['setSettleCurrency', () => (c as any).setSettleCurrency({"settleCcy": "USDC"}), 'POST', '/api/v5/account/set-settle-currency', {"settleCcy": "USDC"}],
  ['setTradingConfig', () => (c as any).setTradingConfig({"type": "stgyType", "stgyType": "1"}), 'POST', '/api/v5/account/set-trading-config', {"type": "stgyType", "stgyType": "1"}],
  ['precheckSetDeltaNeutral', () => (c as any).precheckSetDeltaNeutral({"stgyType": "1"}), 'GET', '/api/v5/account/precheck-set-delta-neutral', {"stgyType": "1"}],
  ['getLiquidityBoosterBudget', () => (c as any).getLiquidityBoosterBudget(), 'GET', '/api/v5/account/liquidity-booster-budget', {}],
  ['demoAdjustBalance', () => (c as any).demoAdjustBalance({"type": "increase", "adjustments": [{"ccy": "USDT", "amt": "1000"}]}), 'POST', '/api/v5/account/demo-adjust-balance', {"type": "increase", "adjustments": [{"ccy": "USDT", "amt": "1000"}]}],
  ['placeOrder', () => (c as any).placeOrder({"instId": "BTC-USDT", "tdMode": "cash", "side": "buy", "ordType": "limit", "sz": "0.01", "px": "50000"}), 'POST', '/api/v5/trade/order', {"instId": "BTC-USDT", "tdMode": "cash", "side": "buy", "ordType": "limit", "sz": "0.01", "px": "50000"}],
  ['placeBatchOrders', () => (c as any).placeBatchOrders([{"instId": "BTC-USDT", "tdMode": "cash", "side": "buy", "ordType": "limit", "sz": "0.01", "px": "50000"}]), 'POST', '/api/v5/trade/batch-orders', [{"instId": "BTC-USDT", "tdMode": "cash", "side": "buy", "ordType": "limit", "sz": "0.01", "px": "50000"}]],
  ['cancelOrder', () => (c as any).cancelOrder({"instId": "BTC-USDT", "ordId": "1"}), 'POST', '/api/v5/trade/cancel-order', {"instId": "BTC-USDT", "ordId": "1"}],
  ['cancelBatchOrders', () => (c as any).cancelBatchOrders([{"instId": "BTC-USDT", "ordId": "1"}, {"instId": "BTC-USDT", "clOrdId": "c2"}]), 'POST', '/api/v5/trade/cancel-batch-orders', [{"instId": "BTC-USDT", "ordId": "1"}, {"instId": "BTC-USDT", "clOrdId": "c2"}]],
  ['amendOrder', () => (c as any).amendOrder({"instId": "BTC-USDT", "ordId": "1", "newSz": "2"}), 'POST', '/api/v5/trade/amend-order', {"instId": "BTC-USDT", "ordId": "1", "newSz": "2"}],
  ['amendBatchOrders', () => (c as any).amendBatchOrders([{"instId": "BTC-USDT", "ordId": "1", "newPx": "2"}]), 'POST', '/api/v5/trade/amend-batch-orders', [{"instId": "BTC-USDT", "ordId": "1", "newPx": "2"}]],
  ['closePosition', () => (c as any).closePosition({"instId": "BTC-USDT-SWAP", "mgnMode": "cross", "autoCxl": true}), 'POST', '/api/v5/trade/close-position', {"instId": "BTC-USDT-SWAP", "mgnMode": "cross", "autoCxl": true}],
  ['getOrder', () => (c as any).getOrder({"instId": "BTC-USDT", "ordId": "1"}), 'GET', '/api/v5/trade/order', {"instId": "BTC-USDT", "ordId": "1"}],
  ['getOrdersPending', () => (c as any).getOrdersPending({"instType": "SPOT"}), 'GET', '/api/v5/trade/orders-pending', {"instType": "SPOT"}],
  ['getOrdersHistory', () => (c as any).getOrdersHistory({"instType": "SPOT", "state": "filled"}), 'GET', '/api/v5/trade/orders-history', {"instType": "SPOT", "state": "filled"}],
  ['getOrdersHistoryArchive', () => (c as any).getOrdersHistoryArchive({"instType": "SWAP"}), 'GET', '/api/v5/trade/orders-history-archive', {"instType": "SWAP"}],
  ['getFills', () => (c as any).getFills({"instId": "BTC-USDT"}), 'GET', '/api/v5/trade/fills', {"instId": "BTC-USDT"}],
  ['getFillsHistory', () => (c as any).getFillsHistory({"instType": "SPOT"}), 'GET', '/api/v5/trade/fills-history', {"instType": "SPOT"}],
  ['getEasyConvertCurrencyList', () => (c as any).getEasyConvertCurrencyList({"source": "2"}), 'GET', '/api/v5/trade/easy-convert-currency-list', {"source": "2"}],
  ['easyConvert', () => (c as any).easyConvert({"fromCcy": ["ADA", "DOGE"], "toCcy": "USDT"}), 'POST', '/api/v5/trade/easy-convert', {"fromCcy": ["ADA", "DOGE"], "toCcy": "USDT"}],
  ['getEasyConvertHistory', () => (c as any).getEasyConvertHistory({"limit": 5}), 'GET', '/api/v5/trade/easy-convert-history', {"limit": "5"}],
  ['cancelAllAfter', () => (c as any).cancelAllAfter({"timeOut": "60", "tag": "t1"}), 'POST', '/api/v5/trade/cancel-all-after', {"timeOut": "60", "tag": "t1"}],
  ['getAccountRateLimit', () => (c as any).getAccountRateLimit(), 'GET', '/api/v5/trade/account-rate-limit', {}],
  ['orderPrecheck', () => (c as any).orderPrecheck({"instId": "BTC-USDT-SWAP", "tdMode": "cross", "side": "buy", "ordType": "market", "sz": "1"}), 'POST', '/api/v5/trade/order-precheck', {"instId": "BTC-USDT-SWAP", "tdMode": "cross", "side": "buy", "ordType": "market", "sz": "1"}],
  ['placeAlgoOrder', () => (c as any).placeAlgoOrder({"instId": "BTC-USDT-SWAP", "tdMode": "cross", "side": "sell", "ordType": "conditional", "sz": "1", "slTriggerPx": "40000", "slOrdPx": "-1"}), 'POST', '/api/v5/trade/order-algo', {"instId": "BTC-USDT-SWAP", "tdMode": "cross", "side": "sell", "ordType": "conditional", "sz": "1", "slTriggerPx": "40000", "slOrdPx": "-1"}],
  ['cancelAlgoOrders', () => (c as any).cancelAlgoOrders([{"instId": "BTC-USDT-SWAP", "algoId": "1"}]), 'POST', '/api/v5/trade/cancel-algos', [{"instId": "BTC-USDT-SWAP", "algoId": "1"}]],
  ['amendAlgoOrder', () => (c as any).amendAlgoOrder({"instId": "BTC-USDT-SWAP", "algoId": "1", "newSlTriggerPx": "41000"}), 'POST', '/api/v5/trade/amend-algos', {"instId": "BTC-USDT-SWAP", "algoId": "1", "newSlTriggerPx": "41000"}],
  ['getAlgoOrder', () => (c as any).getAlgoOrder({"algoId": "1"}), 'GET', '/api/v5/trade/order-algo', {"algoId": "1"}],
  ['getAlgoOrdersPending', () => (c as any).getAlgoOrdersPending({"ordType": "conditional,oco"}), 'GET', '/api/v5/trade/orders-algo-pending', {"ordType": "conditional,oco"}],
  ['getAlgoOrdersHistory', () => (c as any).getAlgoOrdersHistory({"ordType": "trigger", "state": "effective"}), 'GET', '/api/v5/trade/orders-algo-history', {"ordType": "trigger", "state": "effective"}],
  ['getCurrencies', () => (c as any).getCurrencies({"ccy": "USDT"}), 'GET', '/api/v5/asset/currencies', {"ccy": "USDT"}],
  ['getAssetBalances', () => (c as any).getAssetBalances({"ccy": "USDT"}), 'GET', '/api/v5/asset/balances', {"ccy": "USDT"}],
  ['getNonTradableAssets', () => (c as any).getNonTradableAssets({"ccy": "BTC"}), 'GET', '/api/v5/asset/non-tradable-assets', {"ccy": "BTC"}],
  ['getAssetValuation', () => (c as any).getAssetValuation({"ccy": "USDT"}), 'GET', '/api/v5/asset/asset-valuation', {"ccy": "USDT"}],
  ['transfer', () => (c as any).transfer({"ccy": "USDT", "amt": "10", "from": "6", "to": "18"}), 'POST', '/api/v5/asset/transfer', {"ccy": "USDT", "amt": "10", "from": "6", "to": "18"}],
  ['getTransferState', () => (c as any).getTransferState({"transId": "1"}), 'GET', '/api/v5/asset/transfer-state', {"transId": "1"}],
  ['getAssetBillsHistory', () => (c as any).getAssetBillsHistory({"pagingType": "2"}), 'GET', '/api/v5/asset/bills-history', {"pagingType": "2"}],
  ['getDepositAddress', () => (c as any).getDepositAddress({"ccy": "USDT"}), 'GET', '/api/v5/asset/deposit-address', {"ccy": "USDT"}],
  ['getDepositHistory', () => (c as any).getDepositHistory({"ccy": "USDT", "type": "4"}), 'GET', '/api/v5/asset/deposit-history', {"ccy": "USDT", "type": "4"}],
  ['getLockedTravelRuleDeposits', () => (c as any).getLockedTravelRuleDeposits(), 'GET', '/api/v5/asset/travel-rule/get-locked', {}],
  ['unlockTravelRuleDeposit', () => (c as any).unlockTravelRuleDeposit({"depId": "1", "questionnaire": {"personType": "1", "walletType": "private"}}), 'POST', '/api/v5/asset/travel-rule/unlock', {"depId": "1", "questionnaire": {"personType": "1", "walletType": "private"}}],
  ['withdraw', () => (c as any).withdraw({"ccy": "USDT", "amt": "10", "dest": "4", "toAddr": "TXyz", "chain": "USDT-TRC20"}), 'POST', '/api/v5/asset/withdrawal', {"ccy": "USDT", "amt": "10", "dest": "4", "toAddr": "TXyz", "chain": "USDT-TRC20"}],
  ['cancelWithdrawal', () => (c as any).cancelWithdrawal({"wdId": "1"}), 'POST', '/api/v5/asset/cancel-withdrawal', {"wdId": "1"}],
  ['getWithdrawalHistory', () => (c as any).getWithdrawalHistory({"wdId": "1"}), 'GET', '/api/v5/asset/withdrawal-history', {"wdId": "1"}],
  ['getDepositWithdrawStatus', () => (c as any).getDepositWithdrawStatus({"wdId": "1"}), 'GET', '/api/v5/asset/deposit-withdraw-status', {"wdId": "1"}],
  ['applyMonthlyStatement', () => (c as any).applyMonthlyStatement({"month": "Jan"}), 'POST', '/api/v5/asset/monthly-statement', {"month": "Jan"}],
  ['getMonthlyStatement', () => (c as any).getMonthlyStatement({"month": "Jan"}), 'GET', '/api/v5/asset/monthly-statement', {"month": "Jan"}],
  ['getConvertCurrencies', () => (c as any).getConvertCurrencies(), 'GET', '/api/v5/asset/convert/currencies', {}],
  ['getConvertCurrencyPair', () => (c as any).getConvertCurrencyPair({"fromCcy": "USDT", "toCcy": "BTC"}), 'GET', '/api/v5/asset/convert/currency-pair', {"fromCcy": "USDT", "toCcy": "BTC"}],
  ['estimateConvertQuote', () => (c as any).estimateConvertQuote({"baseCcy": "BTC", "quoteCcy": "USDT", "side": "buy", "rfqSz": "10", "rfqSzCcy": "USDT"}), 'POST', '/api/v5/asset/convert/estimate-quote', {"baseCcy": "BTC", "quoteCcy": "USDT", "side": "buy", "rfqSz": "10", "rfqSzCcy": "USDT"}],
  ['convertTrade', () => (c as any).convertTrade({"quoteId": "q", "baseCcy": "BTC", "quoteCcy": "USDT", "side": "buy", "sz": "10", "szCcy": "USDT"}), 'POST', '/api/v5/asset/convert/trade', {"quoteId": "q", "baseCcy": "BTC", "quoteCcy": "USDT", "side": "buy", "sz": "10", "szCcy": "USDT"}],
  ['getConvertHistory', () => (c as any).getConvertHistory({"limit": 5}), 'GET', '/api/v5/asset/convert/history', {"limit": "5"}],
  ['getSubAccountList', () => (c as any).getSubAccountList({"enable": true}), 'GET', '/api/v5/users/subaccount/list', {"enable": "true"}],
  ['createSubAccount', () => (c as any).createSubAccount({"subAcct": "sub1", "type": "1"}), 'POST', '/api/v5/users/subaccount/create-subaccount', {"subAcct": "sub1", "type": "1"}],
  ['createSubAccountApiKey', () => (c as any).createSubAccountApiKey({"subAcct": "sub1", "label": "l", "passphrase": "Pass-word1", "perm": "read_only"}), 'POST', '/api/v5/users/subaccount/apikey', {"subAcct": "sub1", "label": "l", "passphrase": "Pass-word1", "perm": "read_only"}],
  ['getSubAccountApiKey', () => (c as any).getSubAccountApiKey({"subAcct": "sub1"}), 'GET', '/api/v5/users/subaccount/apikey', {"subAcct": "sub1"}],
  ['modifySubAccountApiKey', () => (c as any).modifySubAccountApiKey({"subAcct": "sub1", "apiKey": "k", "ip": ""}), 'POST', '/api/v5/users/subaccount/modify-apikey', {"subAcct": "sub1", "apiKey": "k", "ip": ""}],
  ['deleteSubAccountApiKey', () => (c as any).deleteSubAccountApiKey({"subAcct": "sub1", "apiKey": "k"}), 'POST', '/api/v5/users/subaccount/delete-apikey', {"subAcct": "sub1", "apiKey": "k"}],
  ['getSubAccountTradingBalance', () => (c as any).getSubAccountTradingBalance({"subAcct": "sub1"}), 'GET', '/api/v5/account/subaccount/balances', {"subAcct": "sub1"}],
  ['getSubAccountFundingBalance', () => (c as any).getSubAccountFundingBalance({"subAcct": "sub1", "ccy": "USDT"}), 'GET', '/api/v5/asset/subaccount/balances', {"subAcct": "sub1", "ccy": "USDT"}],
  ['getSubAccountMaxWithdrawal', () => (c as any).getSubAccountMaxWithdrawal({"subAcct": "sub1"}), 'GET', '/api/v5/account/subaccount/max-withdrawal', {"subAcct": "sub1"}],
  ['getSubAccountBills', () => (c as any).getSubAccountBills({"type": "0"}), 'GET', '/api/v5/asset/subaccount/bills', {"type": "0"}],
  ['getManagedSubAccountBills', () => (c as any).getManagedSubAccountBills({"subUid": "1"}), 'GET', '/api/v5/asset/subaccount/managed-subaccount-bills', {"subUid": "1"}],
  ['subAccountTransfer', () => (c as any).subAccountTransfer({"ccy": "USDT", "amt": "1", "from": "6", "to": "18", "fromSubAccount": "a", "toSubAccount": "b"}), 'POST', '/api/v5/asset/subaccount/transfer', {"ccy": "USDT", "amt": "1", "from": "6", "to": "18", "fromSubAccount": "a", "toSubAccount": "b"}],
  ['setSubAccountTransferOut', () => (c as any).setSubAccountTransferOut({"subAcct": "a,b", "canTransOut": false}), 'POST', '/api/v5/users/subaccount/set-transfer-out', {"subAcct": "a,b", "canTransOut": false}],
  ['getCustodySubAccountList', () => (c as any).getCustodySubAccountList({"subAcct": "a"}), 'GET', '/api/v5/users/entrust-subaccount-list', {"subAcct": "a"}],
];

describe('okx signed endpoints (pre-existing): method, path, params per the docs', () => {
  it.each(privateCases)('%s', async (_name, call, method, p, sent) => {
    const calls = capture();
    await call();
    expect(calls).toHaveLength(1);
    const req = calls[0];
    expect(req.method).toBe(method);
    expect(req.path).toBe(p);
    expect(req.authed).toBe(true);
    expect(req.headers['OK-ACCESS-KEY']).toBe('k');
    expect(req.headers['OK-ACCESS-PASSPHRASE']).toBe('p');
    // the signature covers exactly the path + query and body bytes that were sent
    expect(req.headers['OK-ACCESS-SIGN']).toBe(okxSign(okxPrehash(req.headers['OK-ACCESS-TIMESTAMP'], method, req.requestPath, req.rawBody ?? ''), 's'));
    if (method === 'GET') {
      expect(req.query).toEqual(sent);
      expect(req.rawBody).toBeUndefined();
    } else expect(req.body).toEqual(sent);
    expect(OKX_DOC_ENDPOINTS.some((e) => e.method === method && e.path === p && !e.excluded)).toBe(true);
  });
});

describe('okx docs inventory', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'client.ts'), 'utf-8');
  const implemented = new Set<string>();
  for (const m of src.matchAll(/this\.(pub|get|post)<[^()']*>\(\s*'(\/api\/v5\/[^']+)'/g)) implemented.add(`${m[1] === 'post' ? 'POST' : 'GET'} ${m[2]}`);
  for (const m of src.matchAll(/this\.request<[^()']*>\(\s*'(GET|POST)',\s*'(\/api\/v5\/[^']+)'/g)) implemented.add(`${m[1]} ${m[2]}`);

  it('every in-scope documented REST endpoint has a client method with the documented HTTP method', () => {
    const missing = OKX_DOC_ENDPOINTS.filter((e) => !e.excluded && !implemented.has(`${e.method} ${e.path}`)).map((e) => `${e.method} ${e.path}`);
    expect(missing).toEqual([]);
    expect(OKX_DOC_ENDPOINTS.filter((e) => !e.excluded).length).toBe(294);
  });

  it('the client calls no undocumented endpoint and none of the excluded product lines', () => {
    const documented = new Set(OKX_DOC_ENDPOINTS.map((e) => `${e.method} ${e.path}`));
    const excluded = new Set(OKX_DOC_ENDPOINTS.filter((e) => e.excluded).map((e) => `${e.method} ${e.path}`));
    expect([...implemented].filter((x) => !documented.has(x))).toEqual([]);
    expect([...implemented].filter((x) => excluded.has(x))).toEqual([]);
  });
});
