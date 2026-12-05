import type { Command } from 'commander';
import { action, confirmWrite, oneOf, readCommand, writeCommand } from '../../../core/cli';
import {
  buildClosePosition,
  buildLeverage,
  buildMarginAdjust,
  buildOpenPosition,
  buildUpdatePositionSize,
  ID,
  parseLeverage,
  parseMarginType,
  parsePositiveDecimal,
  parseSide,
  parseSlot,
  parseTif,
  privateClient,
  upperOneOf,
} from './shared';

const MULTI = 'Multiple-Position Mode only (InvalidAccountTradeMode otherwise)';

export function registerPositionCommands(cmd: Command): void {
  const position = cmd
    .command('position')
    .description('Positions, leverage/margin mode, margin add/remove; per-slot open/close/resize in Multiple-Position Mode');

  readCommand(position, 'list [symbol]', 'Open positions (every slot) with entry/mark/liquidation price, uPnL, margins')
    .action(action(async (symbol?: string) => privateClient().getPositions({ symbol })));

  writeCommand(position, 'leverage', 'Set leverage + margin mode for a symbol, or leverage of one slot with --slot')
    .requiredOption('-s, --symbol <symbol>', 'symbol, e.g. BTCUSDT.PERP')
    .requiredOption('--leverage <n>', 'leverage 1–100 (capped by the contract maxLeverage)', parseLeverage)
    .option('--margin-type <type>', 'cross | isolated (required without --slot)', parseMarginType)
    .option('--slot <n>', `only this position slot — ${MULTI}`, parseSlot)
    .action(
      action(async (opts) => {
        const built = buildLeverage({ symbol: opts.symbol, leverage: opts.leverage, marginType: opts.marginType, slot: opts.slot });
        const act = built.endpoint === 'symbol' ? 'position.leverage' : 'position.slot-leverage';
        if (!confirmWrite(opts, { exchange: ID, action: act, request: built.request })) return;
        const client = privateClient();
        return built.endpoint === 'symbol' ? client.setLeverage(built.request) : client.setPositionLeverage(built.request);
      }),
    );

  writeCommand(position, 'margin', 'Add or remove isolated margin (symbol position, or one slot with --slot)')
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .requiredOption('--amount <amount>', 'margin amount (positive)', parsePositiveDecimal('amount'))
    .requiredOption('--action <action>', 'add | reduce', oneOf(['add', 'reduce'] as const, 'action'))
    .option('--slot <n>', `only this position slot — ${MULTI}`, parseSlot)
    .action(
      action(async (opts) => {
        const built = buildMarginAdjust({ symbol: opts.symbol, amount: opts.amount, action: opts.action, slot: opts.slot });
        const act = built.endpoint === 'symbol' ? 'position.margin' : 'position.slot-margin';
        if (!confirmWrite(opts, { exchange: ID, action: act, request: built.request })) return;
        const client = privateClient();
        return built.endpoint === 'symbol' ? client.adjustMargin(built.request) : client.adjustPositionMargin(built.request);
      }),
    );

  writeCommand(position, 'open', `Open a new position in the next free slot — ${MULTI}`)
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .requiredOption('--side <side>', 'buy (long) | sell (short)', parseSide)
    .requiredOption('--leverage <n>', 'initial leverage 1–100', parseLeverage)
    .option('-t, --type <type>', 'market (default) | limit | stop_market', upperOneOf(['MARKET', 'LIMIT', 'STOP_MARKET'] as const, 'type'))
    .option('--margin-type <type>', 'isolated (default) | cross — must match other positions on the symbol', parseMarginType)
    .option('-q, --qty <qty>', 'size in base asset (exactly one of --qty / --amount)', parsePositiveDecimal('qty'))
    .option('--amount <amount>', 'size as quote notional', parsePositiveDecimal('amount'))
    .option('-p, --price <price>', 'limit price (limit) / trigger price (stop_market)', parsePositiveDecimal('price'))
    .option('--bbo', 'limit at the counterparty best price (priceMatchStrategy COUNTERPARTY_1)')
    .option('--tif <tif>', 'gtc | ioc (default ioc for market, gtc for limit)', parseTif)
    .option('--no-check-tradable', 'skip the GET /trade/symbol pre-flight check')
    .action(
      action(async (opts) => {
        const request = buildOpenPosition({ ...opts });
        const note = 'slot = lowest free slot (production: slot 0 included, contrary to the docs)';
        if (!confirmWrite(opts, { exchange: ID, action: 'position.open', request, note })) return;
        const client = privateClient();
        if (opts.checkTradable) await client.assertSymbolsTradable([request.symbol]);
        return client.openPosition(request);
      }),
    );

  writeCommand(position, 'close', `Close the entire position in a slot — ${MULTI} (One-Way: order create --reduce-only)`)
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .requiredOption('--slot <n>', 'position slot (see position list)', parseSlot)
    .requiredOption('--side <side>', 'opposite of the position: sell closes a long, buy closes a short', parseSide)
    .option('-t, --type <type>', 'market (default) | limit', upperOneOf(['MARKET', 'LIMIT'] as const, 'type'))
    .option('-p, --price <price>', 'limit price (limit only)', parsePositiveDecimal('price'))
    .option('--tif <tif>', 'gtc | ioc', parseTif)
    .action(
      action(async (opts) => {
        const request = buildClosePosition({ symbol: opts.symbol, slot: opts.slot, side: opts.side, type: opts.type, price: opts.price, tif: opts.tif });
        if (!confirmWrite(opts, { exchange: ID, action: 'position.close', request })) return;
        return privateClient().closePosition(request);
      }),
    );

  writeCommand(position, 'resize', `Increase (same side) or reduce (opposite side) a slot's size — ${MULTI}`)
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .requiredOption('--slot <n>', 'position slot', parseSlot)
    .requiredOption('--side <side>', 'same as the position to increase, opposite to reduce', parseSide)
    .option('-t, --type <type>', 'market (default) | limit | stop_market', upperOneOf(['MARKET', 'LIMIT', 'STOP_MARKET'] as const, 'type'))
    .option('-q, --qty <qty>', 'size change in base asset (exactly one of --qty / --amount)', parsePositiveDecimal('qty'))
    .option('--amount <amount>', 'size change as quote notional', parsePositiveDecimal('amount'))
    .option('-p, --price <price>', 'limit price', parsePositiveDecimal('price'))
    .option('--bbo', 'limit at the counterparty best price')
    .option('--tif <tif>', 'gtc | ioc', parseTif)
    .action(
      action(async (opts) => {
        const request = buildUpdatePositionSize({ ...opts });
        const note = 'non-idempotent: do not blindly re-send on timeout — check `position list` first';
        if (!confirmWrite(opts, { exchange: ID, action: 'position.resize', request, note })) return;
        return privateClient().updatePositionSize(request);
      }),
    );
}
