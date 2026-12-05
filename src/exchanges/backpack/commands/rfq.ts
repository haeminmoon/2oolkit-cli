import { Command } from 'commander';
import { confirmWrite, parseDecimal, parseTime, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { ASSET_CLASSES, ORDER_STATUSES, RFQ_EXECUTION_MODES, RFQ_FILL_TYPES } from '../constants';
import type { QuoteSubmitParams, RfqSubmitParams } from '../types';
import { act, enumOf, exactlyOne, ID, paging, parseBool, parseSide, parseUint32, privateClient, withPaging } from './shared';

const parseMode = enumOf(RFQ_EXECUTION_MODES, 'mode', { 'await-accept': 'AwaitAccept', await: 'AwaitAccept' });
const parseStatus = enumOf(ORDER_STATUSES, 'status');
const dec = (name: string) => (v: string) => parseDecimal(v, name);

/** CLI flags → POST /api/v1/rfq body. */
export function buildRfq(o: {
  symbol: string;
  side: 'Bid' | 'Ask';
  qty?: string;
  quoteQty?: string;
  price?: string;
  mode?: 'AwaitAccept' | 'Immediate';
  orderExpiry?: number;
  clientId?: number;
  autoLend?: boolean;
  autoLendRedeem?: boolean;
  autoBorrow?: boolean;
  autoBorrowRepay?: boolean;
}): RfqSubmitParams {
  if ((o.qty === undefined) === (o.quoteQty === undefined)) throw new ActionableError('pass exactly one of --qty or --quote-qty');
  if (o.mode === 'Immediate' && o.price === undefined) throw new ActionableError('--mode immediate needs --price');
  if (o.price !== undefined && o.mode !== 'Immediate') throw new ActionableError('--price is only used with --mode immediate');
  if (o.orderExpiry !== undefined && (o.mode !== 'Immediate' || o.price === undefined)) {
    throw new ActionableError('--order-expiry (stock limit order) needs --mode immediate and --price');
  }
  const body: RfqSubmitParams = { symbol: o.symbol, side: o.side };
  if (o.qty !== undefined) body.quantity = o.qty;
  if (o.quoteQty !== undefined) body.quoteQuantity = o.quoteQty;
  if (o.price !== undefined) body.price = o.price;
  if (o.mode !== undefined) body.executionMode = o.mode;
  if (o.orderExpiry !== undefined) body.orderExpiryTime = o.orderExpiry;
  if (o.clientId !== undefined) body.clientId = o.clientId;
  if (o.autoLend) body.autoLend = true;
  if (o.autoLendRedeem) body.autoLendRedeem = true;
  if (o.autoBorrow) body.autoBorrow = true;
  if (o.autoBorrowRepay) body.autoBorrowRepay = true;
  return body;
}

function marginFlags(c: Command): Command {
  return c
    .option('--auto-lend', 'lend proceeds')
    .option('--auto-lend-redeem', 'redeem lends if needed')
    .option('--auto-borrow', 'borrow if needed')
    .option('--auto-borrow-repay', 'repay borrows with proceeds');
}

export function registerRfqCommands(cmd: Command): void {
  const rfq = cmd.command('rfq').description('Request-for-quote trading (also how tokenized stocks trade in session) (credentials required)');

  marginFlags(
    writeCommand(rfq, 'submit', 'Submit an RFQ (request weight 4)')
      .requiredOption('-s, --symbol <symbol>', 'RFQ market, e.g. SOL_USDC_RFQ or AAPL.US_USDC_RFQ')
      .requiredOption('--side <side>', 'buy | sell', parseSide)
      .option('-q, --qty <qty>', 'base quantity', dec('qty'))
      .option('--quote-qty <qty>', 'quote quantity (not supported for stock RFQs)', dec('quote-qty'))
      .option('-p, --price <price>', 'with --mode immediate: accept the first quote at or better than this (stock limit: your limit)', dec('price'))
      .option('--mode <mode>', 'await-accept (default) | immediate', parseMode)
      .option('--order-expiry <time>', 'stock limit order: work the limit until this time (≤24h ahead)', (v) => parseTime(v, 'order-expiry'))
      .option('--client-id <id>', 'client RFQ id (uint32)', (v) => parseUint32(v, 'client-id')),
  ).action(
    act(async (opts) => {
      const body = buildRfq(opts);
      if (!confirmWrite(opts, { exchange: ID, action: 'rfq.submit', request: body })) return;
      return privateClient().submitRfq(body);
    }),
  );

  marginFlags(
    writeCommand(rfq, 'quote', 'Submit a quote for an RFQ (makers)')
      .requiredOption('--rfq-id <id>', 'RFQ id')
      .requiredOption('--bid <price>', 'bid price', dec('bid'))
      .requiredOption('--ask <price>', 'ask price', dec('ask'))
      .option('--client-id <id>', 'client quote id (uint32)', (v) => parseUint32(v, 'client-id')),
  ).action(
    act(async (opts) => {
      const body: QuoteSubmitParams = { rfqId: opts.rfqId, bidPrice: opts.bid, askPrice: opts.ask };
      if (opts.clientId !== undefined) body.clientId = opts.clientId;
      if (opts.autoLend) body.autoLend = true;
      if (opts.autoLendRedeem) body.autoLendRedeem = true;
      if (opts.autoBorrow) body.autoBorrow = true;
      if (opts.autoBorrowRepay) body.autoBorrowRepay = true;
      if (!confirmWrite(opts, { exchange: ID, action: 'rfq.quote', request: body })) return;
      return privateClient().submitQuote(body);
    }),
  );

  writeCommand(rfq, 'accept', 'Accept the current best quote of an RFQ')
    .requiredOption('--quote-id <id>', 'quote id (must be the current best quote)')
    .option('--rfq-id <id>', 'RFQ id')
    .option('--client-id <id>', 'client RFQ id', (v) => parseUint32(v, 'client-id'))
    .action(
      act(async (opts) => {
        exactlyOne(opts.rfqId, opts.clientId, '--rfq-id or --client-id');
        const body = opts.rfqId !== undefined ? { quoteId: opts.quoteId, rfqId: opts.rfqId } : { quoteId: opts.quoteId, clientId: opts.clientId };
        if (!confirmWrite(opts, { exchange: ID, action: 'rfq.accept', request: body })) return;
        return privateClient().acceptQuote(body);
      }),
    );

  writeCommand(rfq, 'cancel', 'Cancel an RFQ (a bound stock limit order gets a cancel request)')
    .option('--rfq-id <id>', 'RFQ id')
    .option('--client-id <id>', 'client RFQ id', (v) => parseUint32(v, 'client-id'))
    .action(
      act(async (opts) => {
        exactlyOne(opts.rfqId, opts.clientId, '--rfq-id or --client-id');
        const body = opts.rfqId !== undefined ? { rfqId: opts.rfqId as string } : { clientId: opts.clientId as number };
        if (!confirmWrite(opts, { exchange: ID, action: 'rfq.cancel', request: body })) return;
        return privateClient().cancelRfq(body);
      }),
    );

  readCommand(rfq, 'open', 'Open RFQs of this account with their quotes')
    .option('-s, --symbol <symbol>', 'market')
    .option('--rfq-id <id>', 'one RFQ')
    .option('--deferred <bool>', 'deferred-settlement only (true) / non-deferred only (false)', (v) => parseBool(v, 'deferred'))
    .action(act((opts) => privateClient().getOpenRfqs({ symbol: opts.symbol, rfqId: opts.rfqId, deferredSettlement: opts.deferred })));

  withPaging(readCommand(rfq, 'history', 'Ended RFQs (filled, cancelled, expired)'))
    .option('--rfq-id <id>', 'one RFQ')
    .option('-s, --symbol <symbol>', 'market')
    .option('--status <status>', ORDER_STATUSES.join(' | '), parseStatus)
    .option('--side <side>', 'buy | sell', parseSide)
    .option('--deferred <bool>', 'deferred-settlement filter', (v) => parseBool(v, 'deferred'))
    .action(
      act((opts) =>
        privateClient().getRfqHistory({
          rfqId: opts.rfqId,
          symbol: opts.symbol,
          status: opts.status,
          side: opts.side,
          deferredSettlement: opts.deferred,
          ...paging(opts),
        }),
      ),
    );

  withPaging(readCommand(rfq, 'quote-history', 'Quote history (makers)'))
    .option('--quote-id <id>', 'one quote')
    .option('-s, --symbol <symbol>', 'market')
    .option('--status <status>', ORDER_STATUSES.join(' | '), parseStatus)
    .option('--deferred <bool>', 'deferred-settlement filter', (v) => parseBool(v, 'deferred'))
    .action(
      act((opts) =>
        privateClient().getQuoteHistory({
          quoteId: opts.quoteId,
          symbol: opts.symbol,
          status: opts.status,
          deferredSettlement: opts.deferred,
          ...paging(opts),
        }),
      ),
    );

  withPaging(readCommand(rfq, 'fills', 'RFQ fills (requester side; execution prices of stock limit orders)'))
    .option('--rfq-id <id>', 'one RFQ')
    .option('--quote-id <id>', 'one quote')
    .option('-s, --symbol <symbol>', 'market')
    .option('--side <side>', 'buy | sell', parseSide)
    .option('--fill-type <type>', RFQ_FILL_TYPES.join(' | '), enumOf(RFQ_FILL_TYPES, 'fill-type'))
    .option('--deferred <bool>', 'deferred-settlement filter', (v) => parseBool(v, 'deferred'))
    .option('--asset-class <class>', 'CRYPTO | STOCK', enumOf(ASSET_CLASSES, 'asset-class'))
    .option('--recurring <bool>', 'recurring-buy fills only (true) / others only (false)', (v) => parseBool(v, 'recurring'))
    .action(
      act((opts) =>
        privateClient().getRfqFillHistory({
          rfqId: opts.rfqId,
          quoteId: opts.quoteId,
          symbol: opts.symbol,
          side: opts.side,
          fillType: opts.fillType,
          deferredSettlement: opts.deferred,
          assetClass: opts.assetClass,
          recurring: opts.recurring,
          ...paging(opts),
        }),
      ),
    );

  withPaging(readCommand(rfq, 'quote-fills', 'Quote fills (maker side)'))
    .option('--quote-id <id>', 'one quote')
    .option('-s, --symbol <symbol>', 'market')
    .option('--side <side>', 'buy | sell', parseSide)
    .action(
      act((opts) => privateClient().getQuoteFillHistory({ quoteId: opts.quoteId, symbol: opts.symbol, side: opts.side, ...paging(opts) })),
    );
}
