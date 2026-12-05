import type { Command } from 'commander';
import { action, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { MovePositionsRequest, SetTradingStopRequest } from '../types';
import {
  CAT_ALL,
  CAT_DERIV,
  CAT_POS,
  categoryOpt,
  choiceArg,
  dec,
  json,
  pageOpts,
  parseOrderKind,
  parsePositionIdx,
  parseTpslMode,
  parseTriggerBy,
  privateClient,
  send,
  timeOpts,
  view,
  withExtra,
} from './shared';

export function buildTradingStopRequest(o: {
  category: 'linear' | 'inverse' | 'option';
  symbol: string;
  tpslMode?: 'Full' | 'Partial';
  positionIdx?: 0 | 1 | 2;
  tp?: string;
  sl?: string;
  trailingStop?: string;
  tpTriggerBy?: SetTradingStopRequest['tpTriggerBy'];
  slTriggerBy?: SetTradingStopRequest['slTriggerBy'];
  activePrice?: string;
  tpSize?: string;
  slSize?: string;
  tpLimitPrice?: string;
  slLimitPrice?: string;
  tpOrderType?: 'Market' | 'Limit';
  slOrderType?: 'Market' | 'Limit';
}): SetTradingStopRequest {
  if (o.tp === undefined && o.sl === undefined && o.trailingStop === undefined) {
    throw new ActionableError('pass at least one of --tp, --sl, --trailing-stop ("0" cancels)');
  }
  const mode = o.tpslMode ?? 'Full';
  if (o.category === 'option' && mode !== 'Full') throw new ActionableError('option positions support --tpsl-mode full only');
  if (mode === 'Full' && (o.tpOrderType === 'Limit' || o.slOrderType === 'Limit')) {
    throw new ActionableError('Full TP/SL mode supports market TP/SL only (use --tpsl-mode partial for limit)');
  }
  if (mode === 'Partial' && o.tpSize !== undefined && o.slSize !== undefined && o.tpSize !== o.slSize) {
    throw new ActionableError('--tp-size must equal --sl-size in partial mode');
  }
  return withExtra<SetTradingStopRequest>({
    category: o.category,
    symbol: o.symbol.toUpperCase(),
    tpslMode: mode,
    positionIdx: o.positionIdx ?? 0,
    takeProfit: o.tp,
    stopLoss: o.sl,
    trailingStop: o.trailingStop,
    tpTriggerBy: o.tpTriggerBy,
    slTriggerBy: o.slTriggerBy,
    activePrice: o.activePrice,
    tpSize: o.tpSize,
    slSize: o.slSize,
    tpLimitPrice: o.tpLimitPrice,
    slLimitPrice: o.slLimitPrice,
    tpOrderType: o.tpOrderType,
    slOrderType: o.slOrderType,
  });
}

const LEG_CATEGORIES = ['linear', 'spot', 'option', 'inverse'];

/** `position move` flags → POST /v5/position/move-positions body; checks every leg's required fields. */
export function buildMovePositionsRequest(fromUid: string, toUid: string, legs: unknown): MovePositionsRequest {
  if (!/^\d+$/.test(String(fromUid)) || !/^\d+$/.test(String(toUid))) throw new ActionableError('--from-uid and --to-uid must be numeric UIDs');
  if (!Array.isArray(legs) || !legs.length || legs.length > 25) throw new ActionableError('--legs must be a JSON array of 1-25 legs');
  legs.forEach((leg, i) => {
    const l = leg as Record<string, unknown>;
    if (!l || typeof l !== 'object') throw new ActionableError(`leg ${i}: must be an object`);
    if (!LEG_CATEGORIES.includes(String(l.category))) throw new ActionableError(`leg ${i}: category must be one of ${LEG_CATEGORIES.join(', ')}`);
    if (!l.symbol) throw new ActionableError(`leg ${i}: symbol is required`);
    if (l.side !== 'Buy' && l.side !== 'Sell') throw new ActionableError(`leg ${i}: side must be Buy or Sell`);
    for (const k of ['price', 'qty']) if (typeof l[k] !== 'string' || !/^\d+(\.\d+)?$/.test(l[k] as string)) throw new ActionableError(`leg ${i}: ${k} must be a decimal string`);
    if (l.reduceOnly !== undefined && typeof l.reduceOnly !== 'boolean') throw new ActionableError(`leg ${i}: reduceOnly must be true or false`);
  });
  return { fromUid: String(fromUid), toUid: String(toUid), list: legs as MovePositionsRequest['list'] };
}

export function registerPosition(cmd: Command): void {
  const position = cmd.command('position').description('Positions, leverage, TP/SL and margin (credentials required)');

  pageOpts(categoryOpt(readCommand(position, 'list', 'Positions (linear: --symbol or --settle-coin, default USDT; option: --base-coin)'), CAT_POS), 200)
    .option('-s, --symbol <symbol>', 'symbol (returns a row even when flat)')
    .option('--settle-coin <coin>', 'settle coin (linear: USDT | USDC)')
    .option('--base-coin <coin>', 'base coin (option only; all option positions when omitted)')
    .option('--all', 'every open position across pages (size > 0 only)')
    .action(
      action(async (opts) => {
        const c = privateClient();
        const settleCoin = opts.settleCoin?.toUpperCase() ?? (opts.category === 'linear' && !opts.symbol ? 'USDT' : undefined);
        if (opts.all) {
          if (opts.category === 'option') throw new ActionableError('--all is for linear / inverse (option lists every position already)');
          return c.getAllPositions(opts.category, settleCoin ?? 'USDT');
        }
        return view(
          opts,
          await c.getPositions({
            category: opts.category,
            symbol: opts.symbol?.toUpperCase(),
            settleCoin,
            baseCoin: opts.baseCoin?.toUpperCase(),
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        );
      }),
    );

  categoryOpt(writeCommand(position, 'close', 'Market-close a position with reduce-only orders (both legs in hedge mode unless --position-idx)'), CAT_DERIV)
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .option('--position-idx <idx>', 'only this leg: 0 | 1 | 2', parsePositionIdx)
    .option('--slippage <pct>', 'max slippage percent 0.01-10 (server-side protection)', dec('slippage'))
    .action(
      action(async (opts) => {
        const req = { category: opts.category, symbol: opts.symbol.toUpperCase(), positionIdx: opts.positionIdx, slippagePercent: opts.slippage };
        return send(opts, 'position.close', req, () => privateClient().closePosition(req), 'reads the open size, then sends reduce-only market order(s)');
      }),
    );

  categoryOpt(writeCommand(position, 'leverage [leverage]', 'Set leverage (one value for both sides, or --buy/--sell)'), CAT_DERIV)
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .option('--buy <leverage>', 'buy-side leverage (hedge isolated)', dec('buy'))
    .option('--sell <leverage>', 'sell-side leverage (hedge isolated)', dec('sell'))
    .option('--strict', 'report 110043 (leverage not modified) as an error')
    .action(
      action(async (leverage: string | undefined, opts) => {
        const buy = opts.buy ?? (leverage ? dec('leverage')(leverage) : undefined);
        const sell = opts.sell ?? (leverage ? dec('leverage')(leverage) : undefined);
        if (!buy || !sell) throw new ActionableError('pass <leverage> or both --buy and --sell');
        const req = { category: opts.category, symbol: opts.symbol.toUpperCase(), buyLeverage: buy, sellLeverage: sell };
        return send(opts, 'position.leverage', req, () => privateClient().setLeverage(req, { ignoreNotModified: !opts.strict }));
      }),
    );

  categoryOpt(readCommand(position, 'leverage-info [symbol]', 'Configured leverage per symbol (works without a position)'), CAT_DERIV).action(
    action(async (symbol: string | undefined, opts) => view(opts, await privateClient().getFuturesLeverage({ category: opts.category, symbol: symbol?.toUpperCase() }))),
  );

  categoryOpt(writeCommand(position, 'mode', 'Switch position mode: one-way | hedge (per symbol or settle coin)'), CAT_DERIV)
    .addArgument(choiceArg('<mode>', 'one-way | hedge', ['one-way', 'hedge']))
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--coin <coin>', 'settle coin (all symbols of it), e.g. USDT')
    .option('--strict', 'report 110025 (mode not modified) as an error')
    .action(
      action(async (mode: string, opts) => {
        if (!opts.symbol && !opts.coin) throw new ActionableError('pass --symbol or --coin');
        const req = withExtra({ category: opts.category, mode: (mode === 'hedge' ? 3 : 0) as 0 | 3, symbol: opts.symbol?.toUpperCase(), coin: opts.coin?.toUpperCase() });
        return send(opts, 'position.mode', req, () => privateClient().switchPositionMode(req, { ignoreNotModified: !opts.strict }));
      }),
    );

  categoryOpt(writeCommand(position, 'tpsl-mode', 'Default TP/SL mode for a symbol: full | partial (listed under abandoned endpoints)'), CAT_DERIV)
    .addArgument(choiceArg('<mode>', 'full | partial', ['full', 'partial']))
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .action(
      action(async (mode: string, opts) => {
        const req = { category: opts.category, symbol: opts.symbol.toUpperCase(), tpSlMode: parseTpslMode(mode) };
        return send(opts, 'position.tpsl-mode', req, () => privateClient().setTpslMode(req));
      }),
    );

  categoryOpt(writeCommand(position, 'trading-stop', 'Set position TP / SL / trailing stop ("0" cancels; option: full mode only)'), CAT_POS)
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .option('--tpsl-mode <mode>', 'full (default) | partial', parseTpslMode)
    .option('--position-idx <idx>', '0 one-way (default) | 1 hedge long | 2 hedge short', parsePositionIdx)
    .option('--tp <price>', 'take-profit price', dec('tp'))
    .option('--sl <price>', 'stop-loss price', dec('sl'))
    .option('--trailing-stop <distance>', 'trailing stop price distance', dec('trailing-stop'))
    .option('--active-price <price>', 'trailing stop activation price', dec('active-price'))
    .option('--tp-trigger-by <type>', 'last | mark | index', parseTriggerBy)
    .option('--sl-trigger-by <type>', 'last | mark | index', parseTriggerBy)
    .option('--tp-size <qty>', 'partial: TP size (must equal --sl-size)', dec('tp-size'))
    .option('--sl-size <qty>', 'partial: SL size', dec('sl-size'))
    .option('--tp-limit-price <price>', 'partial + limit TP price', dec('tp-limit-price'))
    .option('--sl-limit-price <price>', 'partial + limit SL price', dec('sl-limit-price'))
    .option('--tp-order-type <type>', 'market | limit', parseOrderKind)
    .option('--sl-order-type <type>', 'market | limit', parseOrderKind)
    .action(
      action(async (opts) => {
        const req = buildTradingStopRequest(opts);
        return send(opts, 'position.trading-stop', req, () => privateClient().setTradingStop(req));
      }),
    );

  writeCommand(position, 'auto-add-margin', 'Isolated linear position: auto add margin')
    .addArgument(choiceArg('<state>', 'on | off', ['on', 'off']))
    .requiredOption('-s, --symbol <symbol>', 'linear symbol')
    .option('--position-idx <idx>', '0 | 1 | 2 (required in hedge mode)', parsePositionIdx)
    .action(
      action(async (state: string, opts) => {
        const req = withExtra({ category: 'linear' as const, symbol: opts.symbol.toUpperCase(), autoAddMargin: (state === 'on' ? 1 : 0) as 0 | 1, positionIdx: opts.positionIdx });
        return send(opts, 'position.auto-add-margin', req, () => privateClient().setAutoAddMargin(req));
      }),
    );

  for (const [name, sign, desc] of [
    ['add-margin', '', 'Add margin to an isolated position'],
    ['reduce-margin', '-', 'Reduce margin of an isolated position'],
  ] as const) {
    categoryOpt(writeCommand(position, `${name} <amount>`, desc), CAT_DERIV)
      .requiredOption('-s, --symbol <symbol>', 'symbol')
      .option('--position-idx <idx>', '0 | 1 | 2 (required in hedge mode)', parsePositionIdx)
      .action(
        action(async (amount: string, opts) => {
          const v = dec('amount')(amount);
          if (v.startsWith('-')) throw new ActionableError('amount must be positive');
          const req = { category: opts.category, symbol: opts.symbol.toUpperCase(), margin: `${sign}${v}`, positionIdx: opts.positionIdx ?? 0 };
          return send(opts, `position.${name}`, req, () => privateClient().addOrReduceMargin(req));
        }),
      );
  }

  pageOpts(timeOpts(categoryOpt(readCommand(position, 'closed-pnl', 'Closed P&L (default last 7 days)'), CAT_DERIV)), 100)
    .option('-s, --symbol <symbol>', 'symbol')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getClosedPnl({
            category: opts.category,
            symbol: opts.symbol?.toUpperCase(),
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  pageOpts(timeOpts(readCommand(position, 'closed-options', 'Closed option positions (default last 1 day)')), 100)
    .option('-s, --symbol <symbol>', 'option symbol')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getClosedOptionsPositions({ symbol: opts.symbol?.toUpperCase(), startTime: opts.start, endTime: opts.end, limit: opts.limit, cursor: opts.cursor }),
        ),
      ),
    );

  writeCommand(position, 'move', 'Move positions between UIDs (block trade; both UTA, one-way)')
    .requiredOption('--from-uid <uid>', 'source UID')
    .requiredOption('--to-uid <uid>', 'destination UID')
    .requiredOption(
      '--legs <json>',
      'JSON array (≤25): [{"category":"linear","symbol":"BTCUSDT","price":"50000","side":"Sell","qty":"0.01","reduceOnly":false}] (reduceOnly: futures/options, fromUid side)',
      json('legs'),
    )
    .action(
      action(async (opts) => {
        const req = buildMovePositionsRequest(opts.fromUid, opts.toUid, opts.legs);
        return send(opts, 'position.move', req, () => privateClient().movePositions(req));
      }),
    );

  pageOpts(timeOpts(categoryOpt(readCommand(position, 'move-history', 'Move-position history'), CAT_ALL, undefined)), 200)
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--status <status>', 'Processing | Filled | Rejected')
    .option('--block-trade-id <id>', 'block trade id')
    .action(
      action(async (opts) =>
        view(
          opts,
          await privateClient().getMovePositionHistory({
            category: opts.category,
            symbol: opts.symbol?.toUpperCase(),
            status: opts.status,
            blockTradeId: opts.blockTradeId,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  categoryOpt(writeCommand(position, 'confirm-mmr', 'Confirm new risk limit (lift reduce-only after a risk-limit change)'), CAT_DERIV)
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .action(
      action(async (opts) => {
        const req = { category: opts.category, symbol: opts.symbol.toUpperCase() };
        return send(opts, 'position.confirm-mmr', req, () => privateClient().confirmPendingMmr(req));
      }),
    );
}
