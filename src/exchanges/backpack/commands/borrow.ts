import { Command } from 'commander';
import { confirmWrite, parseDecimal, parseInteger, readCommand, writeCommand } from '../../../core/cli';
import {
  BORROW_LEND_EVENT_TYPES,
  BORROW_LEND_MARKET_HISTORY_INTERVALS,
  BORROW_LEND_SIDES,
  BORROW_LEND_SOURCES,
  INTEREST_PAYMENT_SOURCES,
  POSITION_STATES,
} from '../constants';
import type { BackpackBorrowLendSide } from '../types';
import { act, enumOf, ID, paging, privateClient, publicClient, withPaging } from './shared';

const parseBlSide = enumOf(BORROW_LEND_SIDES, 'side') as (v: string) => BackpackBorrowLendSide;

/** `Manual,AutoLend` → validated, canonical comma list. */
export function parseSources(value: string): string {
  const p = enumOf(BORROW_LEND_SOURCES, 'sources');
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(p)
    .join(',');
}

export function registerBorrowCommands(cmd: Command): void {
  const borrow = cmd
    .command('borrow')
    .alias('borrow-lend')
    .description('Borrow/lend (spot margin): markets, positions, borrow/repay, history');

  // ── public ──
  readCommand(borrow, 'markets', 'Borrow/lend markets: rates, utilization, limits (public)').action(
    act(() => publicClient().getBorrowLendMarkets()),
  );

  readCommand(borrow, 'markets-history', 'Borrow/lend market rate history (public)')
    .requiredOption('-i, --interval <interval>', BORROW_LEND_MARKET_HISTORY_INTERVALS.join(' | '), enumOf(BORROW_LEND_MARKET_HISTORY_INTERVALS, 'interval'))
    .option('--asset <asset>', 'one asset (default all)')
    .action(act((opts) => publicClient().getBorrowLendMarketsHistory({ interval: opts.interval, symbol: opts.asset })));

  readCommand(borrow, 'apy', 'Borrow/lend and staking APY rates (public)')
    .option('--tier-id <n>', 'VIP tier (affects the USDC staking yield only)', (v) => parseInteger(v, 'tier-id'))
    .action(act((opts) => publicClient().getApyRates({ tierId: opts.tierId })));

  // ── signed ──
  readCommand(borrow, 'positions', 'Open borrow/lend positions (credentials required)').action(
    act(() => privateClient().getBorrowLendPositions()),
  );

  writeCommand(borrow, 'execute', 'Borrow or lend an asset. Lend repays an open borrow first; borrow redeems a lend first')
    .requiredOption('--asset <asset>', 'asset, e.g. USDC')
    .requiredOption('--side <side>', 'borrow | lend', parseBlSide)
    .requiredOption('-q, --qty <qty>', 'quantity', (v) => parseDecimal(v, 'qty'))
    .action(
      act(async (opts) => {
        const body = { symbol: opts.asset as string, side: opts.side as BackpackBorrowLendSide, quantity: opts.qty as string };
        const note = body.side === 'Lend' ? 'repays any open borrow of this asset first, then lends the rest' : 'redeems any lend of this asset first, then borrows the rest';
        if (!confirmWrite(opts, { exchange: ID, action: 'borrowLend.execute', request: body, note })) return;
        return privateClient().executeBorrowLend(body);
      }),
    );

  withPaging(readCommand(borrow, 'history', 'Borrow/lend events (borrow, repay, lend, redeem)'))
    .option('--type <type>', BORROW_LEND_EVENT_TYPES.join(' | '), enumOf(BORROW_LEND_EVENT_TYPES, 'type'))
    .option('--sources <list>', `comma separated: ${BORROW_LEND_SOURCES.join(', ')}`, parseSources)
    .option('--position-id <id>', 'one borrow/lend position')
    .option('--asset <asset>', 'one asset')
    .action(
      act((opts) =>
        privateClient().getBorrowLendHistory({
          type: opts.type,
          sources: opts.sources,
          positionId: opts.positionId,
          symbol: opts.asset,
          ...paging(opts),
        }),
      ),
    );

  withPaging(readCommand(borrow, 'interest', 'Interest payments on borrows and lends'))
    .option('--asset <asset>', 'one asset')
    .option('-s, --symbol <market>', 'one market symbol')
    .option('--position-id <id>', 'one borrow/lend position')
    .option('--source <source>', INTEREST_PAYMENT_SOURCES.join(' | '), enumOf(INTEREST_PAYMENT_SOURCES, 'source'))
    .action(
      act((opts) =>
        privateClient().getInterestHistory({
          asset: opts.asset,
          symbol: opts.symbol,
          positionId: opts.positionId,
          source: opts.source,
          ...paging(opts),
        }),
      ),
    );

  withPaging(readCommand(borrow, 'position-history', 'Borrow/lend position history'))
    .option('--asset <asset>', 'one asset')
    .option('--side <side>', 'borrow | lend', parseBlSide)
    .option('--state <state>', 'open | closed', enumOf(POSITION_STATES, 'state'))
    .action(
      act((opts) =>
        privateClient().getBorrowLendPositionHistory({ symbol: opts.asset, side: opts.side, state: opts.state, ...paging(opts) }),
      ),
    );
}
