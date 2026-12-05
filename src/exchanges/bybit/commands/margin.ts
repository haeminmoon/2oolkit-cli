import type { Command } from 'commander';
import { action, readCommand, writeCommand } from '../../../core/cli';
import { dec, int, oneOfLower, parseBit, privateClient, publicClient, send, timeOpts, withExtra } from './shared';

const upper = (v?: string) => v?.toUpperCase();
const TERMS = ['7', '14', '30', '90', '180'] as const;

export function registerMargin(cmd: Command): void {
  const margin = cmd.command('margin').description('Spot margin trading on the unified account (credentials required unless noted)');

  writeCommand(margin, 'toggle <on|off>', 'Turn spot margin trading on or off').action(
    action(async (state: string, opts) => {
      const req = { spotMarginMode: parseBit(state) };
      return send(opts, 'margin.toggle', req, () => privateClient().switchSpotMarginMode(req));
    }),
  );

  writeCommand(margin, 'leverage <leverage>', 'Spot margin leverage 2-10 (optionally per currency)')
    .option('--currency <coin>', 'coin')
    .action(
      action(async (leverage: string, opts) => {
        const req = withExtra({ leverage: dec('leverage')(leverage), currency: upper(opts.currency) });
        return send(opts, 'margin.leverage', req, () => privateClient().setSpotMarginLeverage(req));
      }),
    );

  readCommand(margin, 'state', 'Spot margin status and leverage').action(action(async () => privateClient().getSpotMarginState()));

  readCommand(margin, 'vip-data', 'VIP margin borrow data (public)')
    .option('--vip-level <level>', 'VIP level, e.g. "No VIP"')
    .option('--currency <coin>', 'coin')
    .action(action(async (opts) => publicClient().getSpotMarginVipData({ vipLevel: opts.vipLevel, currency: upper(opts.currency) })));

  readCommand(margin, 'collateral', 'Tiered collateral ratio (public)')
    .option('--currency <coin>', 'coin')
    .action(action(async (opts) => publicClient().getSpotMarginTieredCollateralRatio({ currency: upper(opts.currency) })));

  timeOpts(readCommand(margin, 'interest-history <currency>', 'Historical borrow interest rate (≤30-day window)'))
    .option('--vip-level <level>', 'VIP level')
    .action(
      action(async (currency: string, opts) =>
        privateClient().getSpotMarginInterestRateHistory({ currency: currency.toUpperCase(), vipLevel: opts.vipLevel, startTime: opts.start, endTime: opts.end }),
      ),
    );

  for (const [name, desc, method] of [
    ['coin-state', 'Coin borrow/collateral state', 'getSpotMarginCoinState'],
    ['currency-data', 'Currency margin data', 'getSpotMarginCurrencyData'],
    ['position-tiers', 'Borrow position tiers', 'getSpotMarginPositionTiers'],
    ['auto-repay-mode', 'Auto-repay mode per currency', 'getSpotMarginAutoRepayMode'],
  ] as const) {
    readCommand(margin, `${name} [currency]`, desc).action(
      action(async (currency: string | undefined) => privateClient()[method]({ currency: upper(currency) })),
    );
  }

  for (const [name, desc, method] of [
    ['max-borrowable', 'Max borrowable amount', 'getSpotMarginMaxBorrowable'],
    ['repayable', 'Amount available to repay', 'getSpotMarginRepaymentAvailableAmount'],
    ['liability', 'Liability info', 'getSpotMarginLiability'],
    ['flexible-inventory', 'Flexible-rate borrow inventory', 'getSpotMarginFlexibleInventory'],
  ] as const) {
    readCommand(margin, `${name} <currency>`, desc).action(action(async (currency: string) => privateClient()[method]({ currency: currency.toUpperCase() })));
  }

  writeCommand(margin, 'set-auto-repay-mode <on|off>', 'Auto-repay (all currencies unless --currency)')
    .option('--currency <coin>', 'coin')
    .action(
      action(async (state: string, opts) => {
        const req = withExtra({ autoRepayMode: parseBit(state), currency: upper(opts.currency) });
        return send(opts, 'margin.set-auto-repay-mode', req, () => privateClient().setSpotMarginAutoRepayMode(req));
      }),
    );

  readCommand(margin, 'trade-auto-repay', 'Trade auto-repay setting').action(action(async () => privateClient().getSpotMarginTradeAutoRepay()));

  writeCommand(margin, 'set-trade-auto-repay <on|off>', 'Repay liabilities automatically from trade proceeds').action(
    action(async (state: string, opts) => {
      const req = { autoRepay: parseBit(state) };
      return send(opts, 'margin.set-trade-auto-repay', req, () => privateClient().setSpotMarginTradeAutoRepay(req));
    }),
  );

  // ── fixed-rate borrowing ──
  readCommand(margin, 'fixed-inventory <currency>', 'Fixed-rate available inventory')
    .requiredOption('--term <days>', TERMS.join(' | '), oneOfLower(TERMS, 'term'))
    .requiredOption('--rate <annual>', 'annual rate, e.g. 0.02', dec('rate'))
    .action(action(async (currency: string, opts) => privateClient().getSpotMarginFixedInventory({ currency: currency.toUpperCase(), term: opts.term, annualRate: opts.rate })));

  readCommand(margin, 'fixed-quote <currency>', 'Fixed-rate borrow order book')
    .option('--term <days>', TERMS.join(' | '), oneOfLower(TERMS, 'term'))
    .option('--order-by <field>', 'apy | term | quantity', oneOfLower(['apy', 'term', 'quantity'] as const, 'order-by'))
    .option('--desc', 'sort descending')
    .option('--limit <n>', 'rows (≤100)', int('limit'))
    .action(
      action(async (currency: string, opts) =>
        privateClient().getFixedBorrowOrderQuote({ orderCurrency: currency.toUpperCase(), term: opts.term, orderBy: opts.orderBy, sort: opts.desc ? 1 : undefined, limit: opts.limit }),
      ),
    );

  writeCommand(margin, 'fixed-borrow', 'Place a fixed-rate borrow order')
    .requiredOption('--currency <coin>', 'coin')
    .requiredOption('--amount <amount>', 'amount', dec('amount'))
    .requiredOption('--rate <annual>', 'annual rate, e.g. 0.02', dec('rate'))
    .requiredOption('--term <days>', TERMS.join(' | '), oneOfLower(TERMS, 'term'))
    .option('--repay-type <n>', '1 auto repay (default) | 2 transfer to flexible', oneOfLower(['1', '2'] as const, 'repay-type'))
    .option('--full-only', 'fill fully or not at all (strategyType FULL)')
    .action(
      action(async (opts) => {
        const req = withExtra({
          orderCurrency: opts.currency.toUpperCase(),
          orderAmount: opts.amount,
          annualRate: opts.rate,
          term: opts.term,
          repayType: opts.repayType,
          strategyType: opts.fullOnly ? ('FULL' as const) : undefined,
        });
        return send(opts, 'margin.fixed-borrow', req, () => privateClient().fixedBorrow(req));
      }),
    );

  writeCommand(margin, 'fixed-cancel <orderId>', 'Cancel a fixed-rate borrow order').action(
    action(async (orderId: string, opts) => send(opts, 'margin.fixed-cancel', { orderId }, () => privateClient().cancelFixedBorrowOrder({ orderId }))),
  );

  writeCommand(margin, 'fixed-renew <loanId>', 'Renew a fixed-rate loan')
    .option('--qty <qty>', 'renewal quantity (all when omitted)', dec('qty'))
    .action(
      action(async (loanId: string, opts) => {
        const req = withExtra({ loanId, qty: opts.qty });
        return send(opts, 'margin.fixed-renew', req, () => privateClient().renewFixedBorrow(req));
      }),
    );

  readCommand(margin, 'fixed-orders', 'Fixed-rate borrow orders')
    .option('--order-id <id>', 'order id')
    .option('--currency <coin>', 'coin')
    .option('--state <n>', '1 matching | 2 partially filled & cancelled | 3 filled | 4 cancelled')
    .option('--term <days>', TERMS.join(' | '))
    .option('--limit <n>', 'rows (≤100)', int('limit'))
    .option('--cursor <cursor>', 'cursor')
    .action(
      action(async (opts) =>
        privateClient().getFixedBorrowOrderInfo({ orderId: opts.orderId, orderCurrency: upper(opts.currency), state: opts.state, term: opts.term, limit: opts.limit, cursor: opts.cursor }),
      ),
    );

  readCommand(margin, 'fixed-contracts', 'Fixed-rate borrow contracts')
    .option('--order-id <id>', 'order id')
    .option('--currency <coin>', 'coin')
    .option('--term <days>', TERMS.join(' | '))
    .option('--limit <n>', 'rows (≤100)', int('limit'))
    .option('--cursor <cursor>', 'cursor')
    .action(
      action(async (opts) =>
        privateClient().getFixedBorrowContractInfo({ orderId: opts.orderId, orderCurrency: upper(opts.currency), term: opts.term, limit: opts.limit, cursor: opts.cursor }),
      ),
    );

  readCommand(margin, 'fixed-interest', 'Fixed-rate borrow penalty interest')
    .option('--order-id <id>', 'order id')
    .option('--currency <coin>', 'coin')
    .option('--limit <n>', 'rows (≤100)', int('limit'))
    .option('--cursor <cursor>', 'cursor')
    .action(
      action(async (opts) =>
        privateClient().getFixedBorrowInterestAccrued({ orderId: opts.orderId, orderCurrency: upper(opts.currency), limit: opts.limit, cursor: opts.cursor }),
      ),
    );
}
