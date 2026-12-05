import type { Command } from 'commander';
import Decimal from 'decimal.js';
import { action, oneOf, parseDecimal, parseInteger, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { leverageToMarginFraction, toScaledInt, worstPrice } from '../orders';
import { LIGHTER_LIMITS, LIGHTER_MARGIN_MODE } from '../types';
import { clean, confirm, parseIndex, publicClient, readClient, sendAndWait, timeOpt, txOptions, withTxOptions } from './shared';

export function registerPosition(cmd: Command): void {
  const position = cmd.command('position').description('Positions, leverage, margin mode, isolated margin, close, funding payments');

  readCommand(position, 'list', 'Open positions (public account data)')
    .option('--account <index>', 'account index (default: configured)', (v) => parseIndex(v, 'account'))
    .option('--all', 'include markets with a zero position (leverage settings)')
    .action(
      action(async (opts) => {
        const c = publicClient();
        const account = await c.getAccountByIndex(opts.account, true);
        const rows = account.positions ?? [];
        return opts.all ? rows : rows.filter((p) => !new Decimal(p.position || 0).isZero());
      }),
    );

  withTxOptions(
    writeCommand(position, 'leverage <symbol> <leverage>', 'Set leverage (initial margin fraction = 10000 / leverage) and margin mode')
      .option('--margin-mode <mode>', 'cross | isolated', oneOf(['cross', 'isolated'] as const, 'margin-mode'), 'cross'),
  ).action(
    action(async (symbol: string, leverage: string, opts) => {
      const market = await publicClient().resolveMarket(symbol);
      if (market.marketType !== 'perp') throw new ActionableError(`${market.symbol} is not a perp market`);
      parseDecimal(leverage, 'leverage');
      if (market.maxLeverage !== undefined && new Decimal(leverage).gt(market.maxLeverage)) {
        throw new ActionableError(`${market.symbol} allows at most ${market.maxLeverage}x`);
      }
      const params = {
        marketIndex: market.marketId,
        initialMarginFraction: leverageToMarginFraction(leverage),
        marginMode: opts.marginMode === 'isolated' ? LIGHTER_MARGIN_MODE.ISOLATED : LIGHTER_MARGIN_MODE.CROSS,
      };
      const note = `effective leverage ${new Decimal(LIGHTER_LIMITS.MARGIN_FRACTION_TICK).div(params.initialMarginFraction).toFixed(4)}x`;
      if (!confirm(opts, 'position.leverage', { market: `${market.symbol} (${market.marketId})`, ...params, options: clean(txOptions(opts)) }, note)) return;
      return sendAndWait(opts, (c) => c.updateLeverage(params, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(position, 'margin-mode <symbol> <mode>', 'Switch cross / isolated (keeps the current leverage unless --leverage; no open position or orders)')
      .option('--leverage <x>', 'leverage to set together with the mode', (v) => parseDecimal(v, 'leverage')),
  ).action(
    action(async (symbol: string, mode: string, opts) => {
      const marginMode = oneOf(['cross', 'isolated'] as const, 'mode')(mode);
      const c = publicClient();
      const market = await c.resolveMarket(symbol);
      let imf: number;
      if (opts.leverage) imf = leverageToMarginFraction(opts.leverage);
      else {
        const pos = (await c.getAccountByIndex(undefined, false)).positions?.find((p) => p.market_id === market.marketId);
        if (!pos) throw new ActionableError(`no leverage setting found for ${market.symbol}`, 'pass --leverage <x>');
        imf = Math.round(Number(pos.initial_margin_fraction) * 100); // percent string → 1/10000
      }
      const params = { marketIndex: market.marketId, initialMarginFraction: imf, marginMode: marginMode === 'isolated' ? 1 : 0 } as const;
      if (!confirm(opts, 'position.margin-mode', { market: `${market.symbol} (${market.marketId})`, ...params, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.updateLeverage(params, txOptions(opts)));
    }),
  );

  withTxOptions(writeCommand(position, 'margin <symbol> <direction> <usdc>', 'Add or remove isolated margin (direction: add | remove)')).action(
    action(async (symbol: string, direction: string, usdc: string, opts) => {
      const dir = oneOf(['add', 'remove'] as const, 'direction')(direction);
      const market = await publicClient().resolveMarket(symbol);
      const params = { marketIndex: market.marketId, usdcAmount: toScaledInt(parseDecimal(usdc, 'usdc'), 6, 'strict', 'usdc'), direction: dir === 'add' ? 1 : 0 };
      if (!confirm(opts, 'position.margin', { market: `${market.symbol} (${market.marketId})`, usdc, ...params, usdcAmount: String(params.usdcAmount), options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.updateMargin(params, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(position, 'close <symbol>', 'Close the whole position with a reduce-only market order')
      .option('--slippage <pct>', 'worst price vs best opposite quote', (v) => parseDecimal(v, 'slippage'), '1'),
  ).action(
    action(async (symbol: string, opts) => {
      const c = publicClient();
      const market = await c.resolveMarket(symbol);
      const pos = (await c.getAccountByIndex(undefined, true)).positions?.find((p) => p.market_id === market.marketId);
      if (!pos || new Decimal(pos.position || 0).isZero()) return { message: `no open ${market.symbol} position` };
      const side = pos.sign < 0 ? 'buy' : 'sell';
      const best = await c.getBestPrices(market.marketId);
      const ref = side === 'buy' ? best.ask : best.bid;
      if (!ref) throw new ActionableError(`${market.symbol} order book side is empty`);
      const params = {
        marketIndex: market.marketId,
        clientOrderIndex: c.nextClientOrderIndex(),
        baseAmount: toScaledInt(pos.position, market.sizeDecimals, 'floor', 'position'),
        price: worstPrice(market, side, ref, opts.slippage),
        isAsk: side === 'sell',
        type: 1,
        timeInForce: 0,
        reduceOnly: true,
        triggerPrice: 0,
        orderExpiry: 0,
      } as const;
      const preview = { market: `${market.symbol} (${market.marketId})`, side, size: pos.position, worstPrice: String(params.price), reduceOnly: true, clientOrderIndex: params.clientOrderIndex };
      if (!confirm(opts, 'position.close', { ...preview, options: clean(txOptions(opts)) }, `best ${side === 'buy' ? 'ask' : 'bid'} ${ref}, slippage ${opts.slippage}%`)) return;
      return sendAndWait(opts, (c) => c.createOrder({ ...params }, txOptions(opts)));
    }),
  );

  readCommand(position, 'funding', 'Funding payments on the account\'s positions (auth)')
    .option('-s, --symbol <symbols>', 'markets, comma separated')
    .option('--side <side>', 'long | short | all', oneOf(['long', 'short', 'all'] as const, 'side'))
    .option('--start <time>', 'from', timeOpt)
    .option('--end <time>', 'to', timeOpt)
    .option('--limit <n>', '1-100', (v) => parseInteger(v, 'limit'), 50)
    .option('--cursor <cursor>', 'next_cursor')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) => {
        const c = readClient();
        const ids = opts.symbol ? await Promise.all(String(opts.symbol).split(',').map(async (s) => (await c.resolveMarket(s.trim())).marketId)) : undefined;
        return c.getPositionFunding({
          accountIndex: opts.account,
          marketIds: ids,
          side: opts.side,
          startTimestamp: opts.start,
          endTimestamp: opts.end,
          limit: opts.limit,
          cursor: opts.cursor,
        });
      }),
    );

  readCommand(position, 'liquidations', 'Liquidations of the account (auth)')
    .option('-s, --symbol <symbol>', 'one market')
    .option('--limit <n>', '1-100', (v) => parseInteger(v, 'limit'), 50)
    .option('--cursor <cursor>', 'next_cursor')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) => {
        const c = readClient();
        const m = opts.symbol ? await c.resolveMarket(opts.symbol) : undefined;
        return c.getLiquidations({ accountIndex: opts.account, marketId: m?.marketId, limit: opts.limit, cursor: opts.cursor });
      }),
    );
}
