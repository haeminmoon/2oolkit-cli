import type { Command } from 'commander';
import { action, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { AccountMarginMode } from '../types';
import {
  CAT_ALL,
  CAT_SLI,
  categoryOpt,
  choiceArg,
  dec,
  int,
  json,
  oneOfLower,
  pageOpts,
  parseBit,
  parseOnOff,
  privateClient,
  send,
  timeOpts,
  view,
  withExtra,
} from './shared';

const MARGIN_MODE: Record<string, AccountMarginMode> = { cross: 'REGULAR_MARGIN', isolated: 'ISOLATED_MARGIN', portfolio: 'PORTFOLIO_MARGIN' };

/** `--on BTC,ETH --off SOL` → batch collateral request. */
export function buildCollateralBatch(on: string[] = [], off: string[] = []): { request: { coin: string; collateralSwitch: 'ON' | 'OFF' }[] } {
  const request = [
    ...on.map((coin) => ({ coin: coin.toUpperCase(), collateralSwitch: 'ON' as const })),
    ...off.map((coin) => ({ coin: coin.toUpperCase(), collateralSwitch: 'OFF' as const })),
  ];
  if (!request.length) throw new ActionableError('pass --on and/or --off coin lists');
  return { request };
}

/** `USDT:1000,BTC:1` → utaDemoApplyMoney */
export function parseDemoFunds(value: string): { coin: string; amountStr: string }[] {
  return parseList(value).map((pair) => {
    const [coin, amount] = pair.split(':');
    if (!coin || !amount || !/^\d+(\.\d+)?$/.test(amount)) throw new ActionableError(`--funds entries must be COIN:AMOUNT, got "${pair}"`);
    return { coin: coin.toUpperCase(), amountStr: amount };
  });
}

export function registerAccount(cmd: Command): void {
  const account = cmd.command('account').description('Unified account: balances, fees, margin, collateral, borrowing (credentials required)');

  readCommand(account, 'balance', 'Unified wallet balance (equity, margin, per-coin)')
    .option('--coin <coins>', 'coins, comma separated')
    .option('--account-type <type>', 'UNIFIED', 'UNIFIED')
    .action(action(async (opts) => privateClient().getWalletBalance({ accountType: opts.accountType, coin: opts.coin?.toUpperCase() })));

  readCommand(account, 'info', 'Margin mode, UTA status, spot hedging').action(action(async () => privateClient().getAccountInfo()));

  categoryOpt(readCommand(account, 'fee-rate', 'Maker/taker fee rates (fractions; linear and inverse return the same set)'), CAT_ALL, undefined)
    .option('-s, --symbol <symbol>', 'symbol (spot / linear / inverse)')
    .option('--base-coin <coin>', 'base coin (option: SOL, BTC, ETH)')
    .action(
      action(async (opts) =>
        view(opts, await privateClient().getFeeRate({ category: opts.category, symbol: opts.symbol?.toUpperCase(), baseCoin: opts.baseCoin?.toUpperCase() })),
      ),
    );

  pageOpts(timeOpts(readCommand(account, 'transaction-log', 'Balance changes: trades, funding, transfers… (default 24h, max 7d)')), 50)
    .option('-c, --category <category>', 'spot | linear | inverse | option | event', oneOfLower(['spot', 'linear', 'inverse', 'option', 'event'] as const, 'category'))
    .option('--currency <coin>', 'currency')
    .option('--base-coin <coin>', 'base coin')
    .option('--type <type>', 'TRADE | SETTLEMENT | TRANSFER_IN | TRANSFER_OUT | INTEREST | …')
    .option('--trans-sub-type <type>', 'movePosition')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getTransactionLog({
            category: opts.category,
            currency: opts.currency?.toUpperCase(),
            baseCoin: opts.baseCoin?.toUpperCase(),
            type: opts.type,
            transSubType: opts.transSubType,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  pageOpts(timeOpts(readCommand(account, 'borrow-history', 'Interest / borrow records (default 30 days)')), 50)
    .option('--currency <coin>', 'currency')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getBorrowHistory({ currency: opts.currency?.toUpperCase(), startTime: opts.start, endTime: opts.end, limit: opts.limit, cursor: opts.cursor }),
        ),
      ),
    );

  readCommand(account, 'collateral-info [currency]', 'Collateral coins, borrow rates, limits').action(
    action(async (currency: string | undefined, opts) => view(opts, await privateClient().getCollateralInfo({ currency: currency?.toUpperCase() }))),
  );

  writeCommand(account, 'set-collateral <coin>', 'Use a coin as collateral (USDT/USDC cannot be switched)')
    .addArgument(choiceArg('<state>', 'on | off', ['on', 'off']))
    .action(
      action(async (coin: string, state: string, opts) => {
        const req = { coin: coin.toUpperCase(), collateralSwitch: parseOnOff(state) };
        return send(opts, 'account.set-collateral', req, () => privateClient().setCollateralCoin(req));
      }),
    );

  writeCommand(account, 'set-collateral-batch', 'Switch several collateral coins at once')
    .option('--on <coins>', 'coins to enable, comma separated', parseList)
    .option('--off <coins>', 'coins to disable, comma separated', parseList)
    .action(
      action(async (opts) => {
        const req = buildCollateralBatch(opts.on, opts.off);
        return send(opts, 'account.set-collateral-batch', req, () => privateClient().batchSetCollateralCoin(req));
      }),
    );

  writeCommand(account, 'margin-mode', 'Account margin mode: cross | isolated | portfolio')
    .addArgument(choiceArg('<mode>', 'cross | isolated | portfolio', ['cross', 'isolated', 'portfolio']))
    .action(
      action(async (mode: string, opts) => {
        const m = MARGIN_MODE[mode];
        const req = { setMarginMode: m };
        return send(opts, 'account.margin-mode', req, () => privateClient().setMarginMode(req));
      }),
    );

  writeCommand(account, 'spot-hedging', 'Spot hedging (portfolio margin)')
    .addArgument(choiceArg('<state>', 'on | off', ['on', 'off']))
    .action(
      action(async (state: string, opts) => {
        const req = { setHedgingMode: parseOnOff(state) };
        return send(opts, 'account.spot-hedging', req, () => privateClient().setSpotHedging(req));
      }),
    );

  readCommand(account, 'settings', 'Trade behaviour config (price-limit action, delta neutral …)').action(action(async () => privateClient().getUserSettingConfig()));

  categoryOpt(writeCommand(account, 'price-limit-action', 'When a limit price breaches the price limit: adjust it or reject the order'), CAT_SLI)
    .addArgument(choiceArg('<behaviour>', 'adjust | reject', ['adjust', 'reject']))
    .action(
      action(async (behaviour: string, opts) => {
        const req = { category: opts.category, modifyEnable: behaviour === 'adjust' };
        return send(opts, 'account.price-limit-action', req, () => privateClient().setLimitPriceAction(req));
      }),
    );

  writeCommand(account, 'delta-mode', 'Delta neutral mode (lower ADL ranking for delta-neutral positions)')
    .addArgument(choiceArg('<state>', 'on | off', ['on', 'off']))
    .action(
      action(async (state: string, opts) => {
        const req = { deltaEnable: parseBit(state) };
        return send(opts, 'account.delta-mode', req, () => privateClient().setDeltaNeutralMode(req));
      }),
    );

  readCommand(account, 'dcp-info', 'Disconnect-cancel-all (DCP) configuration').action(action(async () => privateClient().getDcpInfo()));

  readCommand(account, 'smp-group', 'Self-match-prevention group id').action(action(async () => privateClient().getSmpGroup()));

  readCommand(account, 'mmp-state <baseCoin>', 'Market maker protection state').action(
    action(async (baseCoin: string) => privateClient().getMmpState({ baseCoin: baseCoin.toUpperCase() })),
  );

  writeCommand(account, 'set-mmp', 'Configure market maker protection (options)')
    .requiredOption('--base-coin <coin>', 'base coin')
    .requiredOption('--window <ms>', 'time window (ms)')
    .requiredOption('--frozen-period <ms>', 'frozen period (ms, 0 = until reset)')
    .requiredOption('--qty-limit <qty>', 'trade qty limit', dec('qty-limit'))
    .requiredOption('--delta-limit <delta>', 'delta limit', dec('delta-limit'))
    .option('--vega-limit <vega>', 'vega limit', dec('vega-limit'))
    .action(
      action(async (opts) => {
        const req = withExtra({
          baseCoin: opts.baseCoin.toUpperCase(),
          window: String(int('window')(opts.window)),
          frozenPeriod: String(int('frozen-period')(opts.frozenPeriod)),
          qtyLimit: opts.qtyLimit,
          deltaLimit: opts.deltaLimit,
          vegaLimit: opts.vegaLimit,
        });
        return send(opts, 'account.set-mmp', req, () => privateClient().setMmp(req));
      }),
    );

  writeCommand(account, 'reset-mmp <baseCoin>', 'Unfreeze market maker protection').action(
    action(async (baseCoin: string, opts) => {
      const req = { baseCoin: baseCoin.toUpperCase() };
      return send(opts, 'account.reset-mmp', req, () => privateClient().resetMmp(req));
    }),
  );

  readCommand(account, 'transferable <coins>', 'Amount transferable out of the unified account (≤20 coins)').action(
    action(async (coins: string) => privateClient().getTransferableAmount({ coinName: parseList(coins) })),
  );

  pageOpts(categoryOpt(readCommand(account, 'instruments [symbol]', 'Instruments visible to this account'), CAT_SLI), 200).action(
    action(async (symbol: string | undefined, opts) =>
      view(opts, await privateClient().getAccountInstrumentsInfo({ category: opts.category, symbol: symbol?.toUpperCase(), limit: opts.limit, cursor: opts.cursor })),
    ),
  );

  writeCommand(account, 'borrow <coin> <amount>', 'Manual borrow').action(
    action(async (coin: string, amount: string, opts) => {
      const req = { coin: coin.toUpperCase(), amount: dec('amount')(amount) };
      return send(opts, 'account.borrow', req, () => privateClient().manualBorrow(req));
    }),
  );

  writeCommand(account, 'repay', 'Manual repay (with conversion unless --no-convert)')
    .option('--coin <coin>', 'coin (all coins when omitted)')
    .option('--amount <amount>', 'amount (requires --coin)', dec('amount'))
    .option('--type <type>', 'all | fixed | flexible', oneOfLower(['all', 'fixed', 'flexible'] as const, 'type'))
    .option('--no-convert', 'repay without asset conversion (requires --coin)')
    .action(
      action(async (opts) => {
        if (opts.amount && !opts.coin) throw new ActionableError('--amount requires --coin');
        const req = withExtra({ coin: opts.coin?.toUpperCase(), amount: opts.amount, repaymentType: opts.type?.toUpperCase() as 'ALL' | 'FIXED' | 'FLEXIBLE' | undefined });
        if (opts.convert === false) {
          if (!req.coin) throw new ActionableError('--no-convert requires --coin');
          return send(opts, 'account.repay-no-convert', req, () => privateClient().manualRepayWithoutConversion({ ...req, coin: req.coin! }));
        }
        return send(opts, 'account.repay', req, () => privateClient().manualRepay(req));
      }),
    );

  writeCommand(account, 'quick-repay [coin]', 'Repay liabilities using available balance (one coin or all)').action(
    action(async (coin: string | undefined, opts) => {
      const req = withExtra({ coin: coin?.toUpperCase() });
      return send(opts, 'account.quick-repay', req, () => privateClient().repayLiability(req));
    }),
  );

  readCommand(account, 'pay-info [coin]', 'Liability repayment info').action(action(async (coin: string | undefined) => privateClient().getPayInfo({ coin: coin?.toUpperCase() })));

  timeOpts(readCommand(account, 'trade-analysis <symbol>', 'Trade info for analysis')).action(
    action(async (symbol: string, opts) => privateClient().getTradeInfoForAnalysis({ symbol: symbol.toUpperCase(), startTime: opts.start, endTime: opts.end })),
  );

  readCommand(account, 'option-asset-info', 'Option P&L and delta per coin (option positions)').action(action(async () => privateClient().getOptionAssetInfo()));

  readCommand(account, 'coin-greeks [baseCoin]', 'Options greeks per base coin (all when omitted)').action(
    action(async (baseCoin: string | undefined, opts) => view(opts, await privateClient().getCoinGreeks({ baseCoin: baseCoin?.toUpperCase() }))),
  );

  readCommand(account, 'portfolio-margin [baseCoin]', 'Portfolio margin balance and P&L ranges').action(
    action(async (baseCoin: string | undefined) => privateClient().getPortfolioMarginInfo({ baseCoin: baseCoin?.toUpperCase() })),
  );

  writeCommand(account, 'upgrade-uta', 'Upgrade to Unified Account Pro').action(
    action(async (opts) => send(opts, 'account.upgrade-uta', {}, () => privateClient().upgradeToUnifiedAccount())),
  );

  writeCommand(account, 'agreement', 'Sign the commodity contract agreement (metals also covers stock perps)')
    .addArgument(choiceArg('<agreement>', 'metals | oil', ['metals', 'oil']))
    .action(
      action(async (which: string, opts) => {
        const req = { categoryV2: which === 'metals' ? 1 : 2, agree: true as const };
        return send(opts, 'account.agreement', req, () => privateClient().signAgreement(req));
      }),
    );

  writeCommand(account, 'demo-funds', 'Demo env only: add (or --reduce) demo funds, e.g. --funds USDT:10000,BTC:1')
    .requiredOption('--funds <list>', 'COIN:AMOUNT pairs (BTC ≤15, ETH ≤200, USDT/USDC ≤100000)', parseDemoFunds)
    .option('--reduce', 'reduce instead of add')
    .action(
      action(async (opts) => {
        const req = { adjustType: (opts.reduce ? 1 : 0) as 0 | 1, utaDemoApplyMoney: opts.funds };
        return send(opts, 'account.demo-funds', req, () => privateClient().requestDemoFunds(req), 'requires env=demo');
      }),
    );

  // ── apikey ──
  const apikey = cmd.command('apikey').description('The calling API key (credentials required)');

  readCommand(apikey, 'info', 'Permissions, read-only flag, UTA status, IPs, expiry').action(action(async () => privateClient().getApiKeyInfo()));

  readCommand(apikey, 'check', 'Verify the key can trade a category (read-only, UTA, permissions)')
    .option('-c, --category <category>', CAT_ALL.join(' | '), oneOfLower(CAT_ALL, 'category'), 'linear')
    .action(action(async (opts) => privateClient().assertApiKeyTradable(opts.category)));

  writeCommand(apikey, 'update', 'Modify the calling master key: read-only flag and permissions (IP binding cannot be changed via API)')
    .option('--read-only <0|1>', '0 read-write, 1 read-only', oneOfLower(['0', '1'] as const, 'read-only'))
    .option('--permissions <json>', 'permissions object, e.g. {"ContractTrade":["Order","Position"]}', json('permissions'))
    .action(
      action(async (opts) => {
        if (opts.readOnly === undefined && opts.permissions === undefined) throw new ActionableError('pass --read-only and/or --permissions');
        const req = withExtra({ readOnly: opts.readOnly === undefined ? undefined : (Number(opts.readOnly) as 0 | 1), permissions: opts.permissions });
        return send(opts, 'apikey.update', req, () => privateClient().modifyMasterApiKey(req));
      }),
    );

  writeCommand(apikey, 'delete', 'Delete the calling master key (irreversible)').action(
    action(async (opts) => send(opts, 'apikey.delete', {}, () => privateClient().deleteMasterApiKey(), 'irreversible: this key stops working')),
  );
}
