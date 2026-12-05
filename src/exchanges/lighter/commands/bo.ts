import type { Command } from 'commander';
import { action, oneOf, parseInteger, parseJson, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { LighterBoCreateMarketParams, LighterBoUpdateMarketParams } from '../types';
import { clean, confirm, parseIndex, parseIntList, publicClient, readClient, sendAndWait, signerClient, timeOpt, txOptions, withTxOptions } from './shared';

/**
 * Binary options (Lighter only). Trading uses the normal order commands on a BO market id
 * (`order create -s <market_id>`); this group covers discovery, PnL, the underlying Up/Down price and the
 * operator (approved deployer) transactions and event writes.
 * Docs: developers/binary-options/*, api/binary-options.
 */
export function registerBinaryOptions(cmd: Command): void {
  const bo = cmd.command('bo').description('Binary options: events/markets, fee tiers, PnL, Up/Down candles; operator market + event management');

  readCommand(bo, 'events', 'Events and their order books (public; event ids XOR market ids, ≤ 50 each)')
    .option('--event-ids <ids>', 'comma-separated event ids', (v) => parseIntList(v, 'event-ids'))
    .option('--market-ids <ids>', 'comma-separated market ids', (v) => parseIntList(v, 'market-ids'))
    .option('--creator <index>', 'creator (operator) account index', (v) => parseIndex(v, 'creator'))
    .option('--tag <tag>', 'series tag, e.g. btc-updown-5m')
    .option('--kind <kind>', 'one_off | recurrent', oneOf(['one_off', 'recurrent'] as const, 'kind'))
    .option('--active', 'only events with a tradeable outcome')
    .option('--inactive', 'only events without a tradeable outcome')
    .option('--start <time>', 'start_at ≥ (inclusive)', timeOpt)
    .option('--start-before <time>', 'start_at < (exclusive)', timeOpt)
    .option('--sort <field>', 'id | start_at', oneOf(['id', 'start_at'] as const, 'sort'))
    .option('--order <dir>', 'asc | desc', oneOf(['asc', 'desc'] as const, 'order'))
    .option('--limit <n>', '1-100', (v) => parseInteger(v, 'limit'))
    .option('--cursor <cursor>', 'next_cursor from the previous page')
    .action(
      action(async (opts) => {
        if (opts.active && opts.inactive) throw new ActionableError('pass --active or --inactive, not both');
        return publicClient().getEvents({
          eventIds: opts.eventIds,
          marketIds: opts.marketIds,
          creatorAccountIndex: opts.creator,
          tag: opts.tag,
          eventKind: opts.kind,
          active: opts.active ? true : opts.inactive ? false : undefined,
          startFrom: opts.start,
          startBefore: opts.startBefore,
          sort: opts.sort,
          order: opts.order,
          limit: opts.limit,
          cursor: opts.cursor,
        });
      }),
    );

  readCommand(bo, 'operator-markets', 'Slots an operator account runs and the market on each (public; Lighter Core only)')
    .option('--operator <index>', 'operator account index (default: configured account)', (v) => parseIndex(v, 'operator'))
    .option('--limit <n>', '1-200', (v) => parseInteger(v, 'limit'))
    .option('--cursor <cursor>', 'next_cursor')
    .action(action(async (opts) => publicClient().getOperatorMarkets({ operatorAccountIndex: opts.operator, limit: opts.limit, cursor: opts.cursor })));

  readCommand(bo, 'fee-tiers', 'Fee tiers: bo (BO volume + LIT staking discounts), perps, spot or all (public)')
    .option('--filter <f>', 'all | bo | perps | spot', oneOf(['all', 'bo', 'perps', 'spot'] as const, 'filter'))
    .action(action(async (opts) => publicClient().getFeeTiers(opts.filter)));

  readCommand(bo, 'pnl', 'Realized binary options PnL grouped by event, newest first (auth)')
    .option('--event <id>', 'one event', (v) => parseIndex(v, 'event'))
    .option('--limit <n>', '1-100', (v) => parseInteger(v, 'limit'))
    .option('--cursor <cursor>', 'next_cursor')
    .option('--account <index>', 'account index', (v) => parseIndex(v, 'account'))
    .action(action(async (opts) => readClient().getBoPnl({ accountIndex: opts.account, eventId: opts.event, limit: opts.limit, cursor: opts.cursor })));

  readCommand(bo, 'candles <symbol> <duration>', 'Underlying price of an Up/Down series (e.g. btc 5m): 1s observations or 30s candles, ≤ 24 h per call')
    .option('--resolution <r>', '1s | 30s', oneOf(['1s', '30s'] as const, 'resolution'), '1s')
    .option('--start <time>', 'from (default: --end − 10 min)', timeOpt)
    .option('--end <time>', 'to (default now)', timeOpt)
    .option('--limit <n>', '1-3600', (v) => parseInteger(v, 'limit'))
    .action(
      action(async (symbol: string, duration: string, opts) => {
        const endMs: number = opts.end ?? Date.now();
        const startMs: number = opts.start ?? endMs - 10 * 60_000;
        if (!(endMs > startMs)) throw new ActionableError('--end must be after --start');
        if (endMs - startMs > 24 * 3600_000) throw new ActionableError('upDownCandles covers at most 24 hours per call');
        // the endpoint takes Unix seconds (docs example: start_timestamp=1792429350)
        return publicClient().getUpDownCandles({
          symbol,
          duration,
          resolution: opts.resolution,
          startTimestamp: Math.floor(startMs / 1000),
          endTimestamp: Math.floor(endMs / 1000),
          limit: opts.limit,
        });
      }),
    );

  // ── operator transactions (approved deployers; slots 1000-2000 assigned by Lighter) ──

  withTxOptions(
    withMarketLimits(
      writeCommand(bo, 'create-market', 'L2CreateMarket (49) on an assigned slot — operators only; read market_id from the executed tx')
        .requiredOption('--slot <n>', 'market slot 1000-2000 assigned to the account', (v) => parseInteger(v, 'slot'))
        .requiredOption('--start <time>', 'trading window start', timeOpt)
        .requiredOption('--end <time>', 'trading window end', timeOpt)
        .requiredOption('--settlement-cap <ticks>', 'payout of a winning share in price ticks (100 with --price-decimals 2 = 1.00 USDC)', (v) =>
          parseInteger(v, 'settlement-cap'),
        )
        .option('--settlement-type <t>', 'discrete (0 or cap) | continuous (any price in [0, cap])', oneOf(['discrete', 'continuous'] as const, 'settlement-type'), 'discrete')
        .requiredOption('--default-price <ticks>', 'refund settlement price (≤ cap, immutable)', (v) => parseInteger(v, 'default-price'))
        .requiredOption('--symbol <symbol>', 'market symbol (≤ 31 bytes)')
        .requiredOption('--size-decimals <n>', 'size decimals (size + price decimals ≤ 6)', (v) => parseInteger(v, 'size-decimals'))
        .requiredOption('--price-decimals <n>', 'price decimals', (v) => parseInteger(v, 'price-decimals')),
    ),
  ).action(
    action(async (opts) => {
      const params: LighterBoCreateMarketParams = {
        marketSlot: opts.slot,
        startTimestamp: opts.start,
        endTimestamp: opts.end,
        settlementCap: opts.settlementCap,
        settlementType: opts.settlementType === 'continuous' ? 1 : 0,
        defaultPrice: opts.defaultPrice,
        symbol: opts.symbol,
        sizeDecimals: opts.sizeDecimals,
        priceDecimals: opts.priceDecimals,
        ...marketLimits(opts),
      };
      if (!confirm(opts, 'bo.create-market', { tx: 'L2CreateMarket (49)', ...params, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.createBinaryOptionsMarket(params, txOptions(opts)));
    }),
  );

  withTxOptions(
    withMarketLimits(
      writeCommand(bo, 'update-market', 'L2UpdateMarket (52): fees, limits, trading window (before it opens), freeze — operators only')
        .requiredOption('--slot <n>', 'market slot', (v) => parseInteger(v, 'slot'))
        .requiredOption('--market-id <id>', 'public market_id currently on the slot', (v) => parseIndex(v, 'market-id'))
        .requiredOption('--start <time>', 'trading window start (unchanged once the market started)', timeOpt)
        .requiredOption('--end <time>', 'trading window end', timeOpt),
    ),
  ).action(
    action(async (opts) => {
      const params: LighterBoUpdateMarketParams = {
        marketSlot: opts.slot,
        marketIndex: opts.marketId,
        startTimestamp: opts.start,
        endTimestamp: opts.end,
        ...marketLimits(opts),
      };
      if (!confirm(opts, 'bo.update-market', { tx: 'L2UpdateMarket (52)', ...params, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.updateBinaryOptionsMarket(params, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(bo, 'settle-market', 'L2SettleMarket (50): settle at a price (ticks) or --refund at the default price — operators only')
      .requiredOption('--slot <n>', 'market slot', (v) => parseInteger(v, 'slot'))
      .requiredOption('--market-id <id>', 'public market_id on the slot', (v) => parseIndex(v, 'market-id'))
      .option('--price <ticks>', 'settlement price in ticks (discrete: 0 or the cap)', (v) => parseInteger(v, 'price'))
      .option('--refund', 'void the market: every position settles at the default price'),
  ).action(
    action(async (opts) => {
      if ((opts.price === undefined) === !opts.refund) throw new ActionableError('pass exactly one of --price or --refund');
      const params = { marketSlot: opts.slot as number, marketIndex: opts.marketId as string, settlementPrice: opts.refund ? 0 : (opts.price as number), isRefund: !!opts.refund };
      if (!confirm(opts, 'bo.settle-market', { tx: 'L2SettleMarket (50)', ...params, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.settleBinaryOptionsMarket(params, txOptions(opts)));
    }),
  );

  // ── event writes (slot operators; API-key signed auth token, read-only tokens are rejected) ──

  withEventFields(writeCommand(bo, 'event-create', 'Create an event (title, rules, metadata) — slot operators only')).action(
    action(async (opts) => {
      const form = eventFields(opts);
      if (!confirm(opts, 'bo.event-create', form)) return;
      return signerClient().createEvent(form);
    }),
  );

  withEventFields(writeCommand(bo, 'event-update <eventId>', 'Replace an event\'s details (creator; refused while an attached market trades)')).action(
    action(async (eventId: string, opts) => {
      const form = { ...eventFields(opts), eventId: parseIndex(eventId, 'eventId') };
      if (!confirm(opts, 'bo.event-update', form)) return;
      return signerClient().updateEvent(form);
    }),
  );

  writeCommand(bo, 'event-register <eventId>', 'Attach a deployed binary options market to an event (creator + market operator)')
    .requiredOption('--market-id <id>', 'market_id of the binary options market', (v) => parseIndex(v, 'market-id'))
    .action(
      action(async (eventId: string, opts) => {
        const req = { eventId: parseIndex(eventId, 'eventId'), marketIndex: opts.marketId as string };
        if (!confirm(opts, 'bo.event-register', req)) return;
        return signerClient().registerEventOrderBook(req);
      }),
    );
}

function withMarketLimits(cmd: Command): Command {
  return cmd
    .requiredOption('--taker-fee <ticks>', 'taker fee (1e6 = 100%)', (v) => parseInteger(v, 'taker-fee'))
    .requiredOption('--maker-fee <ticks>', 'maker fee (1e6 = 100%)', (v) => parseInteger(v, 'maker-fee'))
    .requiredOption('--min-base <n>', 'minimum order size (base integer)', (v) => parseIndex(v, 'min-base'))
    .requiredOption('--min-quote <n>', 'minimum order notional (quote integer)', (v) => parseIndex(v, 'min-quote'))
    .requiredOption('--order-quote-limit <n>', 'maximum order notional (≥ min-quote)', (v) => parseIndex(v, 'order-quote-limit'))
    .requiredOption('--oi-limit <n>', 'open interest limit (≥ order-quote-limit)', (v) => parseIndex(v, 'oi-limit'))
    .option('--frozen', 'frozen order book: no new orders or modifications (cancels allowed)');
}

function marketLimits(opts: Record<string, any>) {
  return {
    takerFee: opts.takerFee as number,
    makerFee: opts.makerFee as number,
    minBaseAmount: opts.minBase as string,
    minQuoteAmount: opts.minQuote as string,
    orderQuoteLimit: opts.orderQuoteLimit as string,
    openInterestLimit: opts.oiLimit as string,
    isFrozen: !!opts.frozen,
  };
}

function withEventFields(cmd: Command): Command {
  return cmd
    .requiredOption('--title <title>', 'title (≤ 100 chars)')
    .requiredOption('--start <time>', 'start_at: observation start, not trading time', timeOpt)
    .requiredOption('--end <time>', 'end_at (after start)', timeOpt)
    .option('--description <text>', 'rules / description (≤ 500 chars)')
    .option('--tag <tag>', 'series tag (required for recurrent events)')
    .option('--kind <kind>', 'one_off | recurrent', oneOf(['one_off', 'recurrent'] as const, 'kind'))
    .option('--recurrence <sec>', 'recurrence period in seconds (recurrent events)', (v) => parseInteger(v, 'recurrence'))
    .option('--metadata <json>', 'JSON object (≤ 16 KiB)', (v) => parseJson(v, 'metadata'));
}

/** CLI flags → event form fields (pure; exported for tests). */
export function eventFields(opts: Record<string, any>) {
  if (opts.metadata !== undefined && (typeof opts.metadata !== 'object' || Array.isArray(opts.metadata) || opts.metadata === null)) {
    throw new ActionableError('--metadata must be a JSON object');
  }
  if (!(opts.end > opts.start)) throw new ActionableError('--end must be after --start');
  if (opts.kind === 'recurrent' && !opts.tag) throw new ActionableError('recurrent events need --tag');
  return clean({
    title: opts.title as string,
    startAt: opts.start as number,
    endAt: opts.end as number,
    description: opts.description as string | undefined,
    tag: opts.tag as string | undefined,
    eventKind: opts.kind as 'one_off' | 'recurrent' | undefined,
    recurrencePeriodSeconds: opts.recurrence as number | undefined,
    metadata: opts.metadata as Record<string, unknown> | undefined,
  }) as { title: string; startAt: number; endAt: number };
}
