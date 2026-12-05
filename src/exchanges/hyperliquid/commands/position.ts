import type { Command } from 'commander';
import { action, oneOf, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { topUpIsolatedOnlyMarginAction, updateIsolatedMarginAction, updateLeverageAction } from '../actions';
import { Decimal } from '../signing';
import { buildOrderSpec, buildTpSlSpecs } from './order-builder';
import { actionOptions, DAY_MS, integer, positiveDecimal, publicClient, readUser, sendL1, sendOrder, slippage, time, withUser, withVault } from './shared';

export function registerPositionCommands(cmd: Command): void {
  const position = cmd.command('position').description('Perp positions: list, leverage / margin mode, isolated margin, close, TP/SL');

  withUser(readCommand(position, 'list', 'Open perp positions'))
    .option('--dex <name>', 'HIP-3 perp dex (default: first perp dex)')
    .option('--all-dexes', 'every perp dex')
    .action(
      action(async (opts) => {
        const c = publicClient();
        const user = readUser(c, opts);
        const dexes = opts.allDexes ? (await c.perpDexs()).map((d) => d?.name ?? '') : [opts.dex ?? ''];
        const rows: Array<Record<string, unknown>> = [];
        for (const dex of dexes) {
          const state = await c.clearinghouseState(user, dex);
          for (const p of state.assetPositions) rows.push({ ...(opts.allDexes ? { dex } : {}), ...p.position });
        }
        return rows;
      }),
    );

  withUser(readCommand(position, 'asset-data <coin>', 'Leverage, max trade sizes and available-to-trade for a coin')).action(
    action(async (coin: string, opts) => {
      const c = publicClient();
      return c.activeAssetData((await c.resolveAsset(coin)).coin, readUser(c, opts));
    }),
  );

  withUser(readCommand(position, 'funding', 'Funding payments (≤ 500 rows; page with --start)'))
    .option('--start <time>', 'start (default 7 days ago)', time('start'))
    .option('--end <time>', 'end (default now)', time('end'))
    .action(
      action(async (opts) => {
        const c = publicClient();
        return c.userFunding({ startTime: opts.start ?? Date.now() - 7 * DAY_MS, endTime: opts.end }, readUser(c, opts));
      }),
    );

  withVault(
    writeCommand(position, 'leverage', 'Set leverage and margin mode (cross | isolated) for a coin')
      .requiredOption('-s, --symbol <coin>', 'perp coin')
      .requiredOption('--leverage <n>', 'integer leverage', integer('leverage'))
      .option('--mode <mode>', 'cross | isolated', oneOf(['cross', 'isolated'] as const, 'mode'), 'cross'),
  ).action(
    action(async (opts) => {
      const info = await publicClient().resolveAsset(opts.symbol);
      if (info.kind !== 'perp') throw new ActionableError('leverage applies to perps only');
      if (info.maxLeverage && opts.leverage > info.maxLeverage) throw new ActionableError(`${info.coin} max leverage is ${info.maxLeverage}`);
      if (opts.mode === 'cross' && info.onlyIsolated) throw new ActionableError(`${info.coin} is isolated-only; use --mode isolated`);
      return sendL1(opts, 'position.leverage', updateLeverageAction(info.asset, opts.mode === 'cross', opts.leverage), actionOptions(opts));
    }),
  );

  for (const [name, sign, desc] of [
    ['add-margin', 1, 'Add USDC margin to an isolated position'],
    ['remove-margin', -1, 'Remove USDC margin from an isolated position'],
  ] as const) {
    withVault(
      writeCommand(position, name, desc)
        .requiredOption('-s, --symbol <coin>', 'perp coin')
        .requiredOption('--amount <usd>', 'USDC amount (≤ 6 decimals)', positiveDecimal('amount')),
    ).action(
      action(async (opts) => {
        const info = await publicClient().resolveAsset(opts.symbol);
        const amount = sign < 0 ? new Decimal(opts.amount).neg().toFixed() : opts.amount;
        return sendL1(opts, `position.${name}`, updateIsolatedMarginAction(info.asset, amount), actionOptions(opts));
      }),
    );
  }

  withVault(
    writeCommand(position, 'target-leverage', 'Adjust isolated margin to reach a target leverage (topUpIsolatedOnlyMargin)')
      .requiredOption('-s, --symbol <coin>', 'perp coin')
      .requiredOption('--leverage <x>', 'target leverage (decimal)', positiveDecimal('leverage')),
  ).action(
    action(async (opts) => {
      const info = await publicClient().resolveAsset(opts.symbol);
      return sendL1(opts, 'position.target-leverage', topUpIsolatedOnlyMarginAction(info.asset, opts.leverage), actionOptions(opts));
    }),
  );

  withVault(
    writeCommand(position, 'close', 'Close a position with a reduce-only IOC at mid ± slippage')
      .requiredOption('-s, --symbol <coin>', 'perp coin')
      .option('-q, --qty <size>', 'partial size (default: whole position)', positiveDecimal('qty'))
      .option('-p, --price <price>', 'worst price (default mid ± slippage)', positiveDecimal('price'))
      .option('--slippage <ratio>', 'default 0.05', slippage)
      .option('--client-id <cloid>', 'client order id')
      .option('--round', 'round price/size to tick/lot size')
      .option('--no-builder', 'do not attach the builder fee'),
  ).action(
    action(async (opts) => {
      const c = publicClient();
      const ao = actionOptions(opts);
      const info = await c.resolveAsset(opts.symbol);
      const user = ao.vaultAddress ?? readUser(c, {}, true);
      const pos = (await c.clearinghouseState(user, info.dex)).assetPositions.find((p) => p.position.coin === info.coin)?.position;
      if (!pos || new Decimal(String(pos.szi)).isZero()) throw new ActionableError(`no open ${info.coin} position for ${user}`);
      const szi = new Decimal(String(pos.szi));
      const spec = buildOrderSpec(
        {
          side: szi.isNegative() ? 'buy' : 'sell',
          type: 'market',
          qty: opts.qty ?? szi.abs().toFixed(),
          price: opts.price,
          reduceOnly: true,
          clientId: opts.clientId,
          slippage: opts.slippage,
          round: opts.round,
        },
        info,
        opts.price ? undefined : await c.midPrice(info),
      );
      return sendOrder(opts, [spec], 'na', ao, 'position.close', `position ${szi.toFixed()} ${info.coin}`);
    }),
  );

  withVault(
    writeCommand(position, 'tpsl', 'Attach TP/SL to a position (grouping positionTpsl)')
      .requiredOption('-s, --symbol <coin>', 'perp coin')
      .option('--tp <price>', 'take-profit trigger price', positiveDecimal('tp'))
      .option('--sl <price>', 'stop-loss trigger price', positiveDecimal('sl'))
      .option('--tp-limit <price>', 'TP limit price (default market trigger)', positiveDecimal('tp-limit'))
      .option('--sl-limit <price>', 'SL limit price (default market trigger)', positiveDecimal('sl-limit'))
      .option('-q, --qty <size>', 'size (default: whole position)', positiveDecimal('qty'))
      .option('--slippage <ratio>', 'market trigger slippage (default 0.05)', slippage)
      .option('--round', 'round prices/size to tick/lot size')
      .option('--no-builder', 'do not attach the builder fee'),
  ).action(
    action(async (opts) => {
      if (!opts.tp && !opts.sl) throw new ActionableError('pass --tp and/or --sl');
      const c = publicClient();
      const ao = actionOptions(opts);
      const info = await c.resolveAsset(opts.symbol);
      const user = ao.vaultAddress ?? readUser(c, {}, true);
      const pos = (await c.clearinghouseState(user, info.dex)).assetPositions.find((p) => p.position.coin === info.coin)?.position;
      if (!pos || new Decimal(String(pos.szi)).isZero()) throw new ActionableError(`no open ${info.coin} position for ${user}`);
      const szi = new Decimal(String(pos.szi));
      const specs = buildTpSlSpecs(szi.isNegative() ? 'sell' : 'buy', opts.qty ?? szi.abs().toFixed(), info, opts);
      return sendOrder(opts, specs, 'positionTpsl', ao, 'position.tpsl', `position ${szi.toFixed()} ${info.coin}`);
    }),
  );
}
