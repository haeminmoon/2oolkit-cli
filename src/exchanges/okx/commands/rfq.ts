import type { Command } from 'commander';
import { parseList } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { OkxCreateQuoteRequest, OkxCreateRfqRequest, OkxRfqLeg } from '../types';
import { endpoint, P, writeEndpoint } from './shared';

/**
 * Block trading / RFQ (/api/v5/rfq). Docs: https://www.okx.com/docs-v5/en/#block-trading
 * Taker: create-rfq → wait for quotes → execute-quote. Maker: set quote products → create-quote.
 * Leg sz: contracts for SWAP/FUTURES/OPTION; SPOT base currency unless tgtCcy says otherwise.
 */

const need = (cond: unknown, msg: string) => {
  if (!cond) throw new ActionableError(msg);
};

function drop<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

function legsOf(v: unknown, requirePx: boolean): OkxRfqLeg[] {
  const arr = Array.isArray(v) ? v : [v];
  need(arr.length > 0 && arr.length <= 15, '--legs takes 1-15 legs');
  for (const [i, l] of arr.entries()) {
    need(l && typeof l === 'object' && !Array.isArray(l), `--legs[${i}] must be an object`);
    const leg = l as Record<string, unknown>;
    need(leg.instId && leg.sz && (leg.side === 'buy' || leg.side === 'sell'), `--legs[${i}] needs instId, sz and side (buy|sell)`);
    if (requirePx) need(leg.px, `--legs[${i}] needs px`);
  }
  return arr as OkxRfqLeg[];
}

/** CLI params → POST /rfq/create-rfq body. */
export function buildOkxRfq(p: Record<string, any>): OkxCreateRfqRequest {
  return drop({
    counterparties: parseList(String(p.counterparties ?? '')),
    legs: legsOf(p.legs, false),
    anonymous: p.anonymous ? true : undefined,
    clRfqId: p.clRfqId,
    tag: p.tag,
    allowPartialExecution: p.allowPartialExecution ? true : undefined,
    acctAlloc: p.acctAlloc,
  });
}

/** CLI params → POST /rfq/create-quote body. */
export function buildOkxQuote(p: Record<string, any>): OkxCreateQuoteRequest {
  if (p.expiresIn !== undefined) need(Number.isInteger(Number(p.expiresIn)) && Number(p.expiresIn) >= 10 && Number(p.expiresIn) <= 120, '--expires-in must be 10-120 seconds');
  return drop({
    rfqId: p.rfqId,
    quoteSide: p.quoteSide,
    legs: legsOf(p.legs, true) as OkxCreateQuoteRequest['legs'],
    clQuoteId: p.clQuoteId,
    tag: p.tag,
    anonymous: p.anonymous ? true : undefined,
    expiresIn: p.expiresIn === undefined ? undefined : String(p.expiresIn),
  });
}

const timeOut = (n: string): string => {
  const v = Number(n);
  need(Number.isInteger(v) && (v === 0 || (v >= 10 && v <= 120)), 'seconds must be 0 or 10-120');
  return String(v);
};

export function registerRfqCommands(cmd: Command): void {
  const rfq = cmd.command('rfq').description('Block trading (RFQ): request quotes, quote as a maker, execute; public block trades/tickers');

  endpoint(rfq, { cmd: 'counterparties', desc: 'Counterparties (trader codes) that can receive your RFQs', auth: true, run: (c) => c.getRfqCounterparties() });

  writeEndpoint(rfq, {
    cmd: 'create',
    desc: 'Create an RFQ (taker); legs: [{"instId","sz","side","tdMode?","posSide?","lmtPx?","tgtCcy?"}]',
    action: 'rfq.create',
    params: [
      { name: 'counterparties', desc: 'trader codes, comma separated (see `rfq counterparties`)', required: true },
      { name: 'legs', desc: 'legs JSON array (max 15) or @file', kind: 'json', required: true },
      { name: 'anonymous', desc: 'anonymous RFQ', kind: 'flag' },
      { name: 'clRfqId', flag: '--client-id', desc: 'client RFQ id (clRfqId)' },
      { name: 'tag', desc: 'RFQ tag' },
      { name: 'allowPartialExecution', desc: 'allow partial execution in the same leg ratio', kind: 'flag' },
      { name: 'acctAlloc', desc: 'account allocation JSON array [{"acct":"…","legs":[…]}]', kind: 'json' },
    ],
    build: buildOkxRfq,
    run: (c, p) => c.createRfq(p as OkxCreateRfqRequest),
  });

  writeEndpoint(rfq, {
    cmd: 'cancel',
    desc: 'Cancel RFQ(s) by --rfq-id / --client-id (several ids → batch, max 100)',
    action: 'rfq.cancel',
    params: [{ name: 'rfqId', desc: 'RFQ id(s), comma separated' }, { name: 'clRfqId', flag: '--client-id', desc: 'client RFQ id(s), comma separated' }],
    build: (p) => {
      const ids = p.rfqId ? parseList(p.rfqId) : [];
      const cids = p.clRfqId ? parseList(p.clRfqId) : [];
      need(ids.length + cids.length > 0, 'pass --rfq-id or --client-id');
      if (ids.length + cids.length === 1) return drop({ rfqId: ids[0], clRfqId: cids[0] });
      return drop({ rfqIds: ids.length ? ids : undefined, clRfqIds: cids.length ? cids : undefined });
    },
    run: (c, p) => ('rfqIds' in p || 'clRfqIds' in p ? c.cancelBatchRfqs(p as never) : c.cancelRfq(p as never)),
  });

  writeEndpoint(rfq, { cmd: 'cancel-all', desc: 'Cancel every active RFQ', action: 'rfq.cancel-all', run: (c) => c.cancelAllRfqs() });

  writeEndpoint(rfq, {
    cmd: 'execute <rfqId> <quoteId>',
    desc: 'Execute a quote (taker); --legs for a partial fill in the RFQ leg ratio',
    action: 'rfq.execute',
    params: [{ name: 'legs', desc: 'JSON array [{"instId":"…","sz":"…"}] (partial execution)', kind: 'json' }],
    run: (c, p) => c.executeQuote(p as never),
  });

  endpoint(rfq, { cmd: 'quote-products', desc: 'Maker: instruments you quote', auth: true, run: (c) => c.getQuoteProducts() });

  writeEndpoint(rfq, {
    cmd: 'set-quote-products',
    desc: 'Maker: set quotable instruments — JSON array [{"instType":"OPTION","includeAll":false,"data":[{"instFamily":"BTC-USD","maxBlockSz":"…","makerPxBand":"…"}]}]',
    action: 'rfq.set-quote-products',
    params: [{ name: 'settings', desc: 'settings JSON array or @file', kind: 'json', required: true }],
    build: (p) => {
      const arr = Array.isArray(p.settings) ? p.settings : [p.settings];
      for (const s of arr) need(s && typeof s === 'object' && s.instType && Array.isArray(s.data), 'each setting needs instType and a data array');
      return { settings: arr };
    },
    run: (c, p) => c.setQuoteProducts(p.settings),
  });

  writeEndpoint(rfq, { cmd: 'mmp-reset', desc: 'Maker: reset block-trading MMP status', action: 'rfq.mmp-reset', run: (c) => c.resetRfqMmp() });

  writeEndpoint(rfq, {
    cmd: 'mmp-config',
    desc: 'Maker: set block-trading MMP (time-interval 0 disables; max 600000 ms)',
    action: 'rfq.mmp-config',
    params: [
      { name: 'timeInterval', desc: 'window in ms (0 = disable)', kind: 'int', required: true },
      { name: 'frozenInterval', desc: 'frozen period in ms (0 = until reset)', kind: 'int', required: true },
      { name: 'countLimit', desc: 'max execution attempts in the window', kind: 'int', required: true },
    ],
    build: (p) => {
      need(p.timeInterval >= 0 && p.timeInterval <= 600_000, '--time-interval must be 0-600000');
      return { timeInterval: String(p.timeInterval), frozenInterval: String(p.frozenInterval), countLimit: String(p.countLimit) };
    },
    run: (c, p) => c.setRfqMmpConfig(p as never),
  });

  endpoint(rfq, { cmd: 'mmp', desc: 'Maker: block-trading MMP config', auth: true, run: (c) => c.getRfqMmpConfig() });

  writeEndpoint(rfq, {
    cmd: 'quote <rfqId>',
    desc: 'Maker: quote an RFQ; legs: [{"instId","sz","px","side","tdMode?","posSide?","tgtCcy?"}]',
    action: 'rfq.quote',
    params: [
      { name: 'quoteSide', desc: 'buy | sell (legs execute in their side for buy, opposite for sell)', required: true, choices: ['buy', 'sell'] },
      { name: 'legs', desc: 'legs JSON array or @file', kind: 'json', required: true },
      { name: 'clQuoteId', flag: '--client-id', desc: 'client quote id (clQuoteId)' },
      { name: 'tag', desc: 'quote tag' },
      { name: 'anonymous', desc: 'anonymous quote', kind: 'flag' },
      { name: 'expiresIn', desc: 'seconds until the quote expires (10-120, default 60)', kind: 'int' },
    ],
    build: buildOkxQuote,
    run: (c, p) => c.createQuote(p as OkxCreateQuoteRequest),
  });

  writeEndpoint(rfq, {
    cmd: 'cancel-quote',
    desc: 'Maker: cancel quote(s) by --quote-id / --client-id (several ids → batch, max 100)',
    action: 'rfq.cancel-quote',
    params: [{ name: 'quoteId', desc: 'quote id(s), comma separated' }, { name: 'clQuoteId', flag: '--client-id', desc: 'client quote id(s), comma separated' }, { name: 'rfqId', desc: 'RFQ id (single cancel)' }],
    build: (p) => {
      const ids = p.quoteId ? parseList(p.quoteId) : [];
      const cids = p.clQuoteId ? parseList(p.clQuoteId) : [];
      need(ids.length + cids.length > 0, 'pass --quote-id or --client-id');
      if (ids.length + cids.length === 1) return drop({ quoteId: ids[0], clQuoteId: cids[0], rfqId: p.rfqId });
      return drop({ quoteIds: ids.length ? ids : undefined, clQuoteIds: cids.length ? cids : undefined });
    },
    run: (c, p) => ('quoteIds' in p || 'clQuoteIds' in p ? c.cancelBatchQuotes(p as never) : c.cancelQuote(p as never)),
  });

  writeEndpoint(rfq, { cmd: 'cancel-all-quotes', desc: 'Maker: cancel every active quote', action: 'rfq.cancel-all-quotes', run: (c) => c.cancelAllQuotes() });

  writeEndpoint(rfq, {
    cmd: 'cancel-all-after <timeOut>',
    desc: 'Maker dead-man switch: cancel all quotes after N seconds (0 = off, else 10-120)',
    action: 'rfq.cancel-all-after',
    build: (p) => ({ timeOut: timeOut(p.timeOut) }),
    run: (c, p) => c.rfqCancelAllAfter(p as never),
  });

  endpoint(rfq, {
    cmd: 'list',
    desc: 'Your RFQs',
    auth: true,
    params: [
      { name: 'rfqId', desc: 'RFQ id' },
      { name: 'clRfqId', flag: '--client-id', desc: 'client RFQ id' },
      { name: 'state', desc: 'active | canceled | pending_fill | filled | expired | failed | traded_away' },
      { name: 'beginId', desc: 'records newer than this rfqId' },
      { name: 'endId', desc: 'records earlier than this rfqId' },
      P.limit(),
    ],
    run: (c, p) => c.getRfqs(p as never),
  });

  endpoint(rfq, {
    cmd: 'quotes',
    desc: 'Your quotes',
    auth: true,
    params: [
      { name: 'rfqId', desc: 'RFQ id' },
      { name: 'clRfqId', desc: 'client RFQ id' },
      { name: 'quoteId', desc: 'quote id' },
      { name: 'clQuoteId', flag: '--client-id', desc: 'client quote id' },
      { name: 'state', desc: 'active | canceled | pending_fill | filled | expired | failed' },
      { name: 'beginId', desc: 'records newer than this quoteId' },
      { name: 'endId', desc: 'records earlier than this quoteId' },
      P.limit(),
    ],
    run: (c, p) => c.getQuotes(p as never),
  });

  endpoint(rfq, {
    cmd: 'trades',
    desc: 'Your block trades',
    auth: true,
    params: [
      { name: 'rfqId', desc: 'RFQ id' },
      { name: 'clRfqId', desc: 'client RFQ id' },
      { name: 'quoteId', desc: 'quote id' },
      { name: 'clQuoteId', desc: 'client quote id' },
      { name: 'blockTdId', desc: 'block trade id' },
      { name: 'beginId', desc: 'records newer than this blockTdId' },
      { name: 'endId', desc: 'records earlier than this blockTdId' },
      { name: 'beginTs', flag: '--start', desc: 'execution time from', kind: 'time' },
      { name: 'endTs', flag: '--end', desc: 'execution time to', kind: 'time' },
      { name: 'isSuccessful', desc: 'filled successfully (default true)', kind: 'bool' },
      P.limit(),
    ],
    run: (c, p) => c.getRfqTrades(p as never),
  });

  // public
  endpoint(rfq, {
    cmd: 'public-trades',
    desc: 'Public multi-leg block trades (public)',
    params: [{ name: 'beginId', desc: 'records newer than this blockTdId' }, { name: 'endId', desc: 'records earlier than this blockTdId' }, P.limit()],
    run: (c, p) => c.getRfqPublicTrades(p as never),
  });

  endpoint(rfq, {
    cmd: 'public-block-trades <instId>',
    desc: 'Public single-leg block trades of one instrument (public)',
    run: (c, p) => c.getPublicBlockTrades(p as never),
  });

  endpoint(rfq, {
    cmd: 'tickers',
    desc: '24h block-trade volume per instrument (public)',
    params: [P.instType(true, ['SPOT', 'SWAP', 'FUTURES', 'OPTION']), P.instFamily()],
    run: (c, p) => c.getBlockTickers(p as never),
  });

  endpoint(rfq, { cmd: 'ticker <instId>', desc: '24h block-trade volume of one instrument (public)', run: (c, p) => c.getBlockTicker(p as never) });
}
