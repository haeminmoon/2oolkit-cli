import type { Command } from 'commander';
import { action, confirmWrite, oneOf, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { endpoint, ID, jsonArray, P, privateClient, writeEndpoint, type ParamDef } from './shared';

function boolArg(v: unknown, name: string): boolean {
  if (v === 'true') return true;
  if (v === 'false') return false;
  throw new ActionableError(`${name} must be true or false`);
}

const billParams = (): ParamDef[] => [
  P.instType(false),
  P.instId(),
  P.ccy(false, 'bill currency'),
  P.mgnMode(),
  { name: 'ctType', desc: 'contract type', choices: ['linear', 'inverse'] },
  { name: 'type', desc: 'bill type (see `account bill-types`)' },
  { name: 'subType', desc: 'bill subtype' },
  P.after('records earlier than this billId'),
  P.before('records newer than this billId'),
  P.begin(),
  P.end(),
  P.limit(),
];

export function registerAccountCommands(cmd: Command): void {
  const account = cmd.command('account').description('Trading account: balance, config, limits, fees, bills, settings (credentials required)');

  endpoint(account, {
    cmd: 'balance',
    desc: 'Trading account balance (totalEq, per-currency eq/availEq/upl …)',
    auth: true,
    params: [P.ccy(false, 'currencies, up to 20, comma separated')],
    run: (c, p) => c.getBalance(p),
  });

  endpoint(account, {
    cmd: 'config',
    desc: 'Account config: acctLv (account mode), posMode, key permissions (perm) and bound IPs',
    auth: true,
    run: (c) => c.getAccountConfig(),
  });

  endpoint(account, {
    cmd: 'instruments',
    desc: 'Instruments this account can trade',
    auth: true,
    params: [P.instType(true), P.instFamily(), P.instId(), { name: 'seriesId', desc: 'event contract series id (required for EVENTS), e.g. BTC-ABOVE-DAILY' }],
    run: (c, p) => c.getAccountInstruments(p as never),
  });

  endpoint(account, {
    cmd: 'risk',
    desc: 'Account and position risk snapshot',
    auth: true,
    params: [P.instType(false, ['MARGIN', 'SWAP', 'FUTURES', 'OPTION'])],
    run: (c, p) => c.getAccountPositionRisk(p as never),
  });

  endpoint(account, { cmd: 'risk-state', desc: 'Portfolio-margin risk state', auth: true, run: (c) => c.getRiskState() });

  endpoint(account, {
    cmd: 'bills',
    desc: 'Trading account bills (7 days; --archive: 3 months)',
    auth: true,
    params: [...billParams(), { name: 'archive', desc: 'use bills-archive (3 months)', kind: 'flag' }],
    run: (c, p) => {
      const { archive, ...rest } = p;
      return archive ? c.getBillsArchive(rest) : c.getBills(rest);
    },
  });

  endpoint(account, {
    cmd: 'bill-types',
    desc: 'Bill type / subtype catalogue',
    auth: true,
    params: [{ name: 'type', desc: 'bill types, comma separated' }],
    run: (c, p) => c.getBillTypes(p),
  });

  writeEndpoint(account, {
    cmd: 'bills-history-apply',
    desc: 'Request a quarterly bill file (since 2021; 12 requests/day)',
    action: 'account.bills-history-apply',
    params: [
      { name: 'year', desc: '4-digit year', required: true },
      { name: 'quarter', desc: 'quarter', required: true, choices: ['Q1', 'Q2', 'Q3', 'Q4'] },
      { name: 'type', desc: 'bill types, comma separated' },
    ],
    run: (c, p) => c.applyBillsHistoryArchive(p as never),
  });

  endpoint(account, {
    cmd: 'bills-history',
    desc: 'Download link of a requested quarterly bill file',
    auth: true,
    params: [
      { name: 'year', desc: '4-digit year', required: true },
      { name: 'quarter', desc: 'quarter', required: true, choices: ['Q1', 'Q2', 'Q3', 'Q4'] },
      { name: 'type', desc: 'bill types, comma separated' },
    ],
    run: (c, p) => c.getBillsHistoryArchive(p as never),
  });

  endpoint(account, {
    cmd: 'max-size',
    desc: 'Max buy/sell size (contracts for derivatives)',
    auth: true,
    params: [
      P.instId(true, 'instrument id(s), up to 5, comma separated'),
      { name: 'tdMode', desc: 'trade mode', required: true, choices: ['cross', 'isolated', 'cash', 'spot_isolated'] },
      P.ccy(false, 'margin currency (MARGIN in Futures mode)'),
      { name: 'px', desc: 'price (default: limit price / last)', kind: 'dec' },
      { name: 'leverage', desc: 'leverage (default current)', kind: 'dec' },
      { name: 'tradeQuoteCcy', desc: 'SPOT quote currency' },
      { name: 'outcome', desc: 'EVENTS: yes (default) | no', choices: ['yes', 'no'] },
    ],
    run: (c, p) => c.getMaxSize(p as never),
  });

  endpoint(account, {
    cmd: 'max-avail',
    desc: 'Max available balance/equity for opening',
    auth: true,
    params: [
      P.instId(true, 'instrument id(s), up to 5, comma separated'),
      { name: 'tdMode', desc: 'trade mode', required: true, choices: ['cross', 'isolated', 'cash', 'spot_isolated'] },
      P.ccy(false, 'margin currency'),
      { name: 'reduceOnly', desc: 'reduce-only (MARGIN)', kind: 'bool' },
      { name: 'px', desc: 'closing price (reduce-only MARGIN)', kind: 'dec' },
      { name: 'tradeQuoteCcy', desc: 'SPOT quote currency' },
    ],
    run: (c, p) => c.getMaxAvailSize(p as never),
  });

  endpoint(account, {
    cmd: 'max-loan',
    desc: 'Max borrowable amount',
    auth: true,
    params: [P.mgnMode(true), P.instId(false, 'instrument id(s), up to 5'), P.ccy(false, 'currency (manual borrow in Spot mode)'), { name: 'mgnCcy', desc: 'margin currency' }, { name: 'tradeQuoteCcy', desc: 'SPOT quote currency' }],
    run: (c, p) => c.getMaxLoan(p as never),
  });

  endpoint(account, {
    cmd: 'max-withdrawal',
    desc: 'Max transferable out of the trading account',
    auth: true,
    params: [P.ccy(false, 'currencies, up to 20')],
    run: (c, p) => c.getMaxWithdrawal(p),
  });

  endpoint(account, {
    cmd: 'fees',
    desc: 'Fee rates (fractions; NEGATIVE = fee charged). Match instrument groupId in feeGroup',
    auth: true,
    params: [P.instType(true), P.instId(false, 'SPOT/MARGIN instrument'), P.instFamily(), { name: 'groupId', desc: 'fee group id' }],
    run: (c, p) => c.getTradeFee(p as never),
  });

  endpoint(account, {
    cmd: 'interest-accrued',
    desc: 'Accrued margin interest',
    auth: true,
    params: [{ name: 'type', desc: '2 market loans' }, P.ccy(), P.instId(), P.mgnMode(), P.after(), P.before(), P.limit()],
    run: (c, p) => c.getInterestAccrued(p as never),
  });

  endpoint(account, { cmd: 'interest-rate', desc: 'Current borrow interest rate', auth: true, params: [P.ccy()], run: (c, p) => c.getInterestRate(p) });

  endpoint(account, {
    cmd: 'interest-limits',
    desc: 'Borrow interest and limits',
    auth: true,
    params: [{ name: 'type', desc: '2 market loans' }, P.ccy()],
    run: (c, p) => c.getInterestLimits(p),
  });

  endpoint(account, { cmd: 'liquidity-booster', desc: 'Liquidity Booster program budget', auth: true, run: (c) => c.getLiquidityBoosterBudget() });

  endpoint(account, { cmd: 'greeks', desc: 'Account greeks', auth: true, params: [P.ccy()], run: (c, p) => c.getGreeks(p) });

  endpoint(account, {
    cmd: 'collateral-assets',
    desc: 'Collateral asset settings',
    auth: true,
    params: [P.ccy(false, 'currencies, up to 20'), { name: 'collateralEnabled', desc: 'filter', kind: 'bool' }],
    run: (c, p) => c.getCollateralAssets(p),
  });

  endpoint(account, {
    cmd: 'borrow-repay-history',
    desc: 'Spot-mode borrow/repay history',
    auth: true,
    params: [P.ccy(), { name: 'type', desc: 'event', choices: ['auto_borrow', 'auto_repay', 'manual_borrow', 'manual_repay'] }, P.after(), P.before(), P.limit()],
    run: (c, p) => c.getSpotBorrowRepayHistory(p as never),
  });

  endpoint(account, {
    cmd: 'mode-precheck <acctLv>',
    desc: 'Precheck switching account mode (1 Spot, 2 Futures, 3 Multi-currency, 4 Portfolio margin)',
    auth: true,
    run: (c, p) => c.precheckAccountLevelSwitch(p as never),
  });

  endpoint(account, {
    cmd: 'delta-neutral-precheck <stgyType>',
    desc: 'Precheck switching the strategy type (0 general, 1 delta neutral)',
    auth: true,
    run: (c, p) => c.precheckSetDeltaNeutral(p as never),
  });

  // position-builder is a POST that only simulates
  endpoint(account, {
    cmd: 'position-builder',
    desc: 'Margin simulation for real and/or virtual positions (POST /account/position-builder; changes nothing)',
    auth: true,
    params: [{ name: 'body', flag: '--body', desc: 'request JSON (acctLv, inclRealPosAndEq, lever, simPos[], simAsset[], greeksType, idxVol) or @file', kind: 'json' }],
    run: (c, p) => c.positionBuilder((p.body as Record<string, unknown>) ?? {}),
  });

  // ── settings (state-changing) ──

  writeEndpoint(account, {
    cmd: 'set-mode <acctLv>',
    desc: 'Switch account mode: 1 Spot, 2 Futures, 3 Multi-currency margin, 4 Portfolio margin',
    action: 'account.set-mode',
    run: (c, p) => c.setAccountLevel(p as never),
  });

  writeEndpoint(account, {
    cmd: 'mode-preset <acctLv>',
    desc: 'Preset an account mode switch (lever / riskOffsetType when required)',
    action: 'account.mode-preset',
    params: [{ name: 'lever', desc: 'leverage (Portfolio margin → Futures/Multi-currency with cross positions)', kind: 'dec' }, { name: 'riskOffsetType', desc: '1-4 (Portfolio margin)' }],
    run: (c, p) => c.presetAccountLevelSwitch(p as never),
  });

  writeEndpoint(account, {
    cmd: 'set-fee-type <feeType>',
    desc: 'Spot fee currency: 0 = received currency (default), 1 = always quote',
    action: 'account.set-fee-type',
    run: (c, p) => c.setFeeType(p as never),
  });

  writeEndpoint(account, {
    cmd: 'set-greeks <greeksType>',
    desc: 'Greeks display: PA (coin) | BS (USD)',
    action: 'account.set-greeks',
    run: (c, p) => c.setGreeks(p as never),
  });

  writeEndpoint(account, {
    cmd: 'set-isolated-mode',
    desc: 'Isolated margin transfer mode',
    action: 'account.set-isolated-mode',
    params: [
      { name: 'isoMode', desc: 'auto_transfers_ccy | automatic', required: true, choices: ['auto_transfers_ccy', 'automatic'] },
      { name: 'type', desc: 'instrument family', required: true, choices: ['MARGIN', 'CONTRACTS'] },
    ],
    run: (c, p) => c.setIsolatedMode(p as never),
  });

  writeEndpoint(account, {
    cmd: 'set-auto-loan <autoLoan>',
    desc: 'Auto borrow in Multi-currency/Portfolio margin (true | false)',
    action: 'account.set-auto-loan',
    build: (p) => ({ autoLoan: boolArg(p.autoLoan, 'autoLoan') }),
    run: (c, p) => c.setAutoLoan(p as never),
  });

  writeEndpoint(account, {
    cmd: 'set-auto-repay <autoRepay>',
    desc: 'Auto repay in Spot mode (true | false)',
    action: 'account.set-auto-repay',
    build: (p) => ({ autoRepay: boolArg(p.autoRepay, 'autoRepay') }),
    run: (c, p) => c.setAutoRepay(p as never),
  });

  writeEndpoint(account, {
    cmd: 'borrow-repay',
    desc: 'Manual borrow / repay (Spot mode with borrowing enabled)',
    action: 'account.borrow-repay',
    params: [P.ccy(true, 'currency'), { name: 'side', desc: 'borrow | repay', required: true, choices: ['borrow', 'repay'] }, { name: 'amt', desc: 'amount', kind: 'dec', required: true }],
    run: (c, p) => c.spotManualBorrowRepay(p as never),
  });

  writeCommand(account, 'set-collateral', 'Set collateral assets (all, or a custom currency list)')
    .requiredOption('--type <type>', 'all | custom', oneOf(['all', 'custom'] as const, 'type'))
    .requiredOption('--enabled <bool>', 'true = collateral, false = not collateral', oneOf(['true', 'false'] as const, 'enabled'))
    .option('--ccy-list <list>', 'currencies (custom), comma separated')
    .action(
      action(async (opts) => {
        const body = {
          type: opts.type as 'all' | 'custom',
          collateralEnabled: opts.enabled === 'true',
          ccyList: opts.ccyList ? String(opts.ccyList).split(',').map((s: string) => s.trim()).filter(Boolean) : undefined,
        };
        if (!confirmWrite(opts, { exchange: ID, action: 'account.set-collateral', request: body })) return;
        return privateClient().setCollateralAssets(body);
      }),
    );

  writeEndpoint(account, {
    cmd: 'set-settle-currency <settleCcy>',
    desc: 'Settle currency for USD-margined contracts',
    action: 'account.set-settle-currency',
    run: (c, p) => c.setSettleCurrency(p as never),
  });

  writeEndpoint(account, {
    cmd: 'set-strategy-type <stgyType>',
    desc: 'Trading config stgyType: 0 general, 1 delta neutral',
    action: 'account.set-trading-config',
    build: (p) => ({ type: 'stgyType', stgyType: p.stgyType }),
    run: (c, p) => c.setTradingConfig(p as never),
  });

  writeEndpoint(account, {
    cmd: 'activate-feature <feature>',
    desc: 'Activate a feature (1 = USDC order book trading; only after error 54109)',
    action: 'account.activate-feature',
    run: (c, p) => c.activateFeature(p as never),
  });

  writeEndpoint(account, {
    cmd: 'activate-option',
    desc: 'Enable option trading for this account',
    action: 'account.activate-option',
    run: (c) => c.activateOption(),
  });

  // ── option Market Maker Protection ──
  endpoint(account, {
    cmd: 'mmp',
    desc: 'Option MMP config',
    auth: true,
    params: [P.instFamily(false)],
    run: (c, p) => c.getMmpConfig(p as never),
  });

  writeEndpoint(account, {
    cmd: 'mmp-config <instFamily>',
    desc: 'Set option MMP for an instrument family (--time-interval 0 disables)',
    action: 'account.mmp-config',
    params: [
      { name: 'timeInterval', desc: 'monitoring window in ms (0 = disable)', kind: 'int', required: true },
      { name: 'frozenInterval', desc: 'frozen period in ms (0 = until mmp-reset)', kind: 'int', required: true },
      { name: 'qtyLimit', desc: 'traded quantity limit in contracts (> 0)', kind: 'dec', required: true },
    ],
    build: (p) => {
      if (!(Number(p.qtyLimit) > 0)) throw new ActionableError('--qty-limit must be > 0');
      return { instFamily: p.instFamily, timeInterval: String(p.timeInterval), frozenInterval: String(p.frozenInterval), qtyLimit: p.qtyLimit };
    },
    run: (c, p) => c.setMmpConfig(p as never),
  });

  writeEndpoint(account, {
    cmd: 'mmp-reset <instFamily>',
    desc: 'Unfreeze option MMP for an instrument family',
    action: 'account.mmp-reset',
    build: (p) => ({ instType: 'OPTION', instFamily: p.instFamily }),
    run: (c, p) => c.resetMmp(p as never),
  });

  // ── move positions (master ↔ sub-accounts) ──
  writeEndpoint(account, {
    cmd: 'move-positions',
    desc: 'Move positions between accounts ("0" = master); legs: [{"from":{"posId","sz","side"},"to":{"tdMode?","posSide?","ccy?"}}]',
    action: 'account.move-positions',
    params: [
      { name: 'fromAcct', desc: 'source account name ("0" = master)', required: true },
      { name: 'toAcct', desc: 'destination account name ("0" = master)', required: true },
      { name: 'legs', desc: 'legs JSON array or @file', kind: 'json', required: true },
      { name: 'clientId', flag: '--client-id', desc: 'client id (1-32 alphanumerics, required)', required: true },
    ],
    build: (p) => {
      const legs = Array.isArray(p.legs) ? p.legs : [p.legs];
      if (!legs.length) throw new ActionableError('--legs is empty');
      legs.forEach((l: any, i: number) => {
        if (!l?.from?.posId || !l.from.sz || !['buy', 'sell'].includes(l.from.side)) throw new ActionableError(`--legs[${i}].from needs posId, sz and side (buy|sell)`);
      });
      if (!/^[A-Za-z0-9]{1,32}$/.test(String(p.clientId))) throw new ActionableError('--client-id must be 1-32 alphanumerics');
      return { fromAcct: p.fromAcct, toAcct: p.toAcct, legs, clientId: p.clientId };
    },
    run: (c, p) => c.movePositions(p as never),
  });

  endpoint(account, {
    cmd: 'move-positions-history',
    desc: 'Position moves',
    auth: true,
    params: [
      { name: 'blockTdId', desc: 'block trade id' },
      { name: 'clientId', flag: '--client-id', desc: 'client id' },
      { name: 'beginTs', flag: '--start', desc: 'from (inclusive)', kind: 'time' },
      { name: 'endTs', flag: '--end', desc: 'to (inclusive)', kind: 'time' },
      { name: 'state', desc: 'filled | pending', choices: ['filled', 'pending'] },
      P.limit(),
    ],
    run: (c, p) => c.getMovePositionsHistory(p as never),
  });

  // ── auto earn ──
  endpoint(account, {
    cmd: 'auto-earn',
    desc: 'Auto earn status per currency',
    auth: true,
    params: [P.ccy(false, 'currency'), { name: 'earnType', desc: '0 lend/staking (default) | 1 USDG earn', choices: ['0', '1'] }],
    run: (c, p) => c.getAutoEarnInfo(p as never),
  });

  writeEndpoint(account, {
    cmd: 'set-auto-earn <ccy> <action>',
    desc: 'Turn auto earn on or off for a currency (action = turn_on | turn_off)',
    action: 'account.set-auto-earn',
    params: [{ name: 'earnType', desc: '0 lend/staking (default) | 1 USDG earn', choices: ['0', '1'] }, { name: 'apr', desc: 'minimum lending APR (deprecated by OKX)', kind: 'dec' }],
    build: (p) => {
      if (!['turn_on', 'turn_off', 'amend'].includes(p.action)) throw new ActionableError('action must be turn_on or turn_off');
      return p;
    },
    run: (c, p) => c.setAutoEarn(p as never),
  });

  // ── portfolio-margin tools ──
  endpoint(account, {
    cmd: 'position-builder-graph',
    desc: 'MMR trend graph for real and/or virtual positions (POST /account/position-builder-graph; changes nothing)',
    auth: true,
    params: [{ name: 'body', flag: '--body', desc: 'request JSON (inclRealPosAndEq, simPos[], simAsset[], type "mmr", mmrConfig{acctLv, lever}) or @file', kind: 'json', required: true }],
    run: (c, p) => c.positionBuilderGraph(p.body as Record<string, unknown>),
  });

  writeEndpoint(account, {
    cmd: 'set-risk-offset-amt <ccy> <clSpotInUseAmt>',
    desc: 'Portfolio margin: user-defined spot risk offset amount',
    action: 'account.set-risk-offset-amt',
    run: (c, p) => c.setRiskOffsetAmount(p as never),
  });

  writeCommand(account, 'demo-adjust-balance', 'Adjust the DEMO trading balance (increase 3×/day: BTC ≤1, ETH ≤1, USDT ≤5000, OKB ≤100)')
    .requiredOption('--type <type>', 'increase | reduce', oneOf(['increase', 'reduce'] as const, 'type'))
    .requiredOption('--adjustments <json>', '[{"ccy":"USDT","amt":"1000"}] or @file', jsonArray('adjustments'))
    .action(
      action(async (opts) => {
        const body = { type: opts.type, adjustments: opts.adjustments as { ccy: string; amt: string }[] };
        if (!confirmWrite(opts, { exchange: ID, action: 'account.demo-adjust-balance', request: body })) return;
        const c = privateClient();
        if (c.env !== 'demo') throw new Error('demo-adjust-balance only works with env=demo (2oolkit config set okx env demo)');
        return c.demoAdjustBalance(body);
      }),
    );

}

export function registerPositionCommands(cmd: Command): void {
  const position = cmd.command('position').description('Positions, leverage, margin, position mode, close (credentials required)');

  endpoint(position, {
    cmd: 'list',
    desc: 'Open positions (pos in contracts for derivatives; filter pos "0" leftovers)',
    auth: true,
    params: [P.instType(false, ['MARGIN', 'SWAP', 'FUTURES', 'OPTION', 'EVENTS']), P.instId(false, 'instrument id(s), up to 10'), { name: 'posId', desc: 'position id(s), up to 20' }],
    run: (c, p) => c.getPositions(p as never),
  });

  endpoint(position, {
    cmd: 'history',
    desc: 'Closed positions (3 months)',
    auth: true,
    params: [
      P.instType(false, ['MARGIN', 'SWAP', 'FUTURES', 'OPTION', 'EVENTS']),
      P.instId(),
      P.mgnMode(),
      { name: 'type', desc: '1 partial close, 2 close all, 3 liquidation, 4 partial liquidation, 5/6 ADL' },
      { name: 'posId', desc: 'position id' },
      P.after('records earlier than this uTime'),
      P.before('records newer than this uTime'),
      P.limit(),
    ],
    run: (c, p) => c.getPositionsHistory(p as never),
  });

  endpoint(position, {
    cmd: 'leverage',
    desc: 'Current leverage (cross long_short returns long and short rows)',
    auth: true,
    params: [P.mgnMode(true), P.instId(false, 'instrument id(s), up to 20'), P.ccy(false, 'currency (cross MARGIN, currency level)')],
    run: (c, p) => c.getLeverage(p as never),
  });

  writeEndpoint(position, {
    cmd: 'set-leverage <lever>',
    desc: 'Set leverage (instrument level; currency level with --ccy for cross MARGIN). Fails with pending cross orders (59107)',
    action: 'position.set-leverage',
    params: [P.mgnMode(true), P.instId(), P.ccy(false, 'currency (cross MARGIN auto-borrow leverage)'), { name: 'posSide', desc: 'isolated + long_short_mode only', choices: ['long', 'short'] }],
    run: (c, p) => c.setLeverage(p as never),
  });

  endpoint(position, {
    cmd: 'leverage-estimate',
    desc: 'Estimated margin / liquidation price at a new leverage',
    auth: true,
    params: [
      P.instType(true, ['MARGIN', 'SWAP', 'FUTURES']),
      P.mgnMode(true),
      { name: 'lever', desc: 'leverage', kind: 'dec', required: true },
      P.instId(),
      P.ccy(false, 'margin currency'),
      { name: 'posSide', desc: 'net (default) | long | short', choices: ['net', 'long', 'short'] },
    ],
    run: (c, p) => c.getAdjustLeverageInfo(p as never),
  });

  writeEndpoint(position, {
    cmd: 'margin <type> <amt>',
    desc: 'Add or reduce isolated position margin (type = add | reduce)',
    action: 'position.margin',
    params: [P.instId(true), { name: 'posSide', desc: 'position side', required: true, choices: ['long', 'short', 'net'] }, P.ccy(false, 'currency (isolated MARGIN)')],
    run: (c, p) => {
      if (p.type !== 'add' && p.type !== 'reduce') throw new Error('type must be add or reduce');
      return c.adjustPositionMargin(p as never);
    },
  });

  writeEndpoint(position, {
    cmd: 'mode <posMode>',
    desc: 'Account-wide position mode: long_short_mode | net_mode (refused with any open position/order, 59000)',
    action: 'position.mode',
    run: (c, p) => {
      if (p.posMode !== 'long_short_mode' && p.posMode !== 'net_mode') throw new Error('posMode must be long_short_mode or net_mode');
      return c.setPositionMode(p as never);
    },
  });

  writeEndpoint(position, {
    cmd: 'close <instId>',
    desc: 'Market-close a whole position (posSide required in long_short_mode)',
    action: 'position.close',
    params: [
      P.mgnMode(true),
      { name: 'posSide', desc: 'long | short (long_short_mode) or net', choices: ['long', 'short', 'net'] },
      P.ccy(false, 'margin currency (cross MARGIN in Futures mode)'),
      { name: 'autoCxl', flag: '--auto-cancel', desc: 'cancel pending close orders first', kind: 'flag' },
      { name: 'clOrdId', flag: '--client-id', desc: 'client id (1-32 alphanumerics)' },
      { name: 'tag', desc: 'order tag (1-16 alphanumerics)' },
    ],
    run: (c, p) => c.closePosition(p as never),
  });

  endpoint(position, {
    cmd: 'pm-limits',
    desc: 'Portfolio-margin position limitation',
    auth: true,
    params: [P.instType(true, ['SWAP', 'FUTURES', 'OPTION']), P.instFamily(true)],
    run: (c, p) => c.getPmPositionLimitation(p as never),
  });
}
