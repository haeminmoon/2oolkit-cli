import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, readCommand, writeCommand } from '../../../core/cli';
import { buildLeverageParams, newClientId } from '../orders';
import { toPlain } from '../wire';
import { failIfRejected, ID, parseSymbol, privateClient, rows, timeoutOption, withSession } from './shared';

export function registerPositionCommands(cmd: Command): void {
  const position = cmd.command('position').description('Positions, leverage and margin mode (credentials required)');

  readCommand(position, 'list', 'Open positions of the selected account (signed size: + long / − short); --json adds the balance')
    .option('-s, --symbol <symbol>', 'one symbol', parseSymbol)
    .option('--all', 'include flat (zero) rows')
    .action(
      action(async (opts) => {
        const res = await privateClient().getPositions();
        let positions = res.positions;
        if (opts.symbol) positions = positions.filter((p) => p.symbol === opts.symbol);
        if (!opts.all) positions = positions.filter((p) => Number(p.position) !== 0 || Number(p.open_orders) !== 0);
        return opts.json || opts.output === 'json' ? { ...res, positions } : positions;
      }),
    );

  writeCommand(position, 'close <symbol>', 'Close the whole position: the engine sends a reduce-only LIMIT IOC near the mark price')
    .option('--client-id <id>', 'client order id for the closing order')
    .option('--no-wait', 'return the first reply instead of waiting for fills')
    .option('--timeout <ms>', 'reply timeout', timeoutOption, 15_000)
    .action(
      action(async (symbol: string, opts) => {
        const s = parseSymbol(symbol);
        const clientOrderId: string = opts.clientId ?? newClientId();
        const params = { symbol: s, client_order_id: clientOrderId };
        if (!confirmWrite(opts, { exchange: ID, action: 'position.close', request: { type: 'close_position', params } })) return;
        return withSession(
          async (session) => failIfRejected(await session.closePosition(s, { clientOrderId, wait: opts.wait, timeoutMs: opts.timeout })),
          ['order_responses', 'fills'],
        );
      }),
    );

  readCommand(position, 'leverage', 'Leverage applied per symbol (trade WebSocket get_user_leverage)')
    .option('-s, --symbol <symbol>', 'one symbol', parseSymbol)
    .action(
      action(async (opts) => {
        const levels = await withSession((s) => s.getLeverage({ limit: 1000, offset: 0 }));
        return opts.symbol ? levels.filter((l) => l.symbol === opts.symbol) : levels;
      }),
    );

  readCommand(position, 'leverage-levels', 'Selectable leverage levels with margin requirements and max notional')
    .option('-s, --symbol <symbol>', 'one symbol', parseSymbol)
    .action(
      action(async (opts) => {
        const levels = await withSession((s) => s.getAvailableLeverageLevels({ limit: 1000, offset: 0 }));
        return opts.symbol ? levels.filter((l) => l.symbol === opts.symbol) : levels;
      }),
    );

  writeCommand(position, 'set-leverage', 'Set a symbol\'s leverage (only with no position and no open orders)')
    .requiredOption('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .requiredOption('-l, --leverage <x>', 'leverage, e.g. 10', (v) => parseDecimal(v, 'leverage'))
    .option('--ws', 'send over the trade WebSocket (set_user_leverage) instead of REST')
    .action(
      action(async (opts) => {
        const params = buildLeverageParams(opts.symbol, opts.leverage);
        const request = opts.ws
          ? { type: 'set_user_leverage', params: toPlain(params) }
          : { method: 'POST', path: '/user/leverage', body: toPlain(params) };
        const note = 'a 503 means confirmation was slow — the change may still apply; check `position leverage` before retrying';
        if (!confirmWrite(opts, { exchange: ID, action: 'position.set-leverage', request, note })) return;
        if (opts.ws) return withSession((s) => s.setLeverage(opts.symbol, opts.leverage));
        return privateClient().setLeverage(opts.symbol, opts.leverage);
      }),
    );

  writeCommand(position, 'margin-mode', 'Switch a symbol between cross and isolated margin (close the position and cancel orders first)')
    .requiredOption('-s, --symbol <symbol>', 'symbol', parseSymbol)
    .requiredOption('-m, --mode <mode>', 'cross | isolated', oneOf(['cross', 'isolated'] as const, 'mode'))
    .action(
      action(async (opts) => {
        const body = { symbol: opts.symbol, margin_mode: opts.mode };
        if (!confirmWrite(opts, { exchange: ID, action: 'position.margin-mode', request: { method: 'POST', path: '/user/margin-mode', body } })) return;
        return privateClient().setMarginMode(opts.symbol, opts.mode);
      }),
    );

  readCommand(position, 'pnl', 'Hourly position snapshots with PnL, funding and fees (alias of account pnl-hourly)')
    .option('-s, --symbol <symbol>', 'one symbol', parseSymbol)
    .action(action(async (opts) => rows(await privateClient().getHourlyPnl({ symbol: opts.symbol }), opts)));
}
