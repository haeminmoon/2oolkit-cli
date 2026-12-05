import type { Command } from 'commander';
import Decimal from 'decimal.js';
import { action, oneOf, parseDecimal, parseInteger, parseJson, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type { HttpMethod, QueryParams } from '../../../core/http';
import { toScaledInt } from '../orders';
import { LIGHTER_LIMITS } from '../types';
import { clean, confirm, parseIndex, publicClient, readClient, sendAndWait, signerClient, txOptions, withTxOptions } from './shared';

export function registerSubaccount(cmd: Command): void {
  const sub = cmd.command('subaccount').description('Sub-accounts (each needs its own API key)');

  readCommand(sub, 'list', 'Master account, sub-accounts and pools of the owner (by --l1, or the configured account\'s L1 address)')
    .option('--l1 <address>', 'L1 address')
    .action(
      action(async (opts) => {
        const c = publicClient();
        const l1 = opts.l1 ?? (await c.getAccountByIndex()).l1_address;
        return c.getAccountsByL1Address(l1);
      }),
    );

  withTxOptions(writeCommand(sub, 'create', 'Create a sub-account (master account key only; 2/min; tier caps the count)')).action(
    action(async (opts) => {
      if (!confirm(opts, 'subaccount.create', { tx: 'CreateSubAccount', options: clean(txOptions(opts)) }, 'find the new index with `subaccount list`')) return;
      return sendAndWait(opts, (c) => c.createSubAccount(txOptions(opts)));
    }),
  );
}

export function registerPool(cmd: Command): void {
  const pool = cmd
    .command('pool')
    .description('Public pools (incl. LLP) and LIT staking pools: list, info, mint/burn shares, stake/unstake, create/update (operators)');

  readCommand(pool, 'list', 'Public pools, descending account index')
    .option('--filter <f>', 'all | user | protocol | account_index | stake', oneOf(['all', 'user', 'protocol', 'account_index', 'stake'] as const, 'filter'))
    .option('--limit <n>', '1-100', (v) => parseInteger(v, 'limit'), 20)
    .option('--below <index>', 'start below this account index (pagination cursor)', (v) => parseIndex(v, 'below'))
    .option('--account <index>', 'include this account\'s shares (auth)', (v) => parseIndex(v, 'account'))
    .action(
      action(async (opts) =>
        (await publicClient().getPublicPoolsMetadata({ index: opts.below, limit: opts.limit, filter: opts.filter, accountIndex: opts.account }) as { public_pools?: unknown }).public_pools,
      ),
    );

  readCommand(pool, 'info <poolIndex>', 'One pool: TVL, total shares, APY, operator fee (price per share = total_asset_value / total_shares)').action(
    action(async (poolIndex: string) => {
      const idx = BigInt(parseIndex(poolIndex, 'poolIndex'));
      const res = (await publicClient().getPublicPoolsMetadata({ index: (idx + 1n).toString(), limit: 1 })) as { public_pools?: { account_index: number }[] };
      const p = res.public_pools?.[0];
      if (!p || String(p.account_index) !== idx.toString()) throw new ActionableError(`pool ${poolIndex} not found`);
      return p;
    }),
  );

  withTxOptions(
    writeCommand(pool, 'mint <poolIndex>', 'Deposit into a pool by minting shares (LLP: 1 per 15 s; LIT staking limits apply)')
      .option('--shares <n>', 'share amount (integer)', (v) => parseIndex(v, 'shares'))
      .option('--usdc <amount>', 'USDC to deposit: converted with the current price per share (rounded down)', (v) => parseDecimal(v, 'usdc')),
  ).action(
    action(async (poolIndex: string, opts) => {
      const shares = await sharesFor(poolIndex, opts);
      const req = { publicPoolIndex: parseIndex(poolIndex, 'poolIndex'), shareAmount: shares, ...(opts.usdc ? { usdc: opts.usdc } : {}) };
      if (!confirm(opts, 'pool.mint', { ...req, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.mintShares({ publicPoolIndex: req.publicPoolIndex, shareAmount: shares }, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(pool, 'burn <poolIndex>', 'Withdraw from a pool by burning shares (LLP: 5-minute cooldown after deposits)')
      .option('--shares <n>', 'share amount (integer)', (v) => parseIndex(v, 'shares'))
      .option('--usdc <amount>', 'USDC to withdraw: converted with the current price per share (rounded down)', (v) => parseDecimal(v, 'usdc')),
  ).action(
    action(async (poolIndex: string, opts) => {
      const shares = await sharesFor(poolIndex, opts);
      const req = { publicPoolIndex: parseIndex(poolIndex, 'poolIndex'), shareAmount: shares, ...(opts.usdc ? { usdc: opts.usdc } : {}) };
      if (!confirm(opts, 'pool.burn', { ...req, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.burnShares({ publicPoolIndex: req.publicPoolIndex, shareAmount: shares }, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(pool, 'stake <poolIndex>', 'Stake LIT into a staking pool (StakeAssets; pools: `pool list --filter stake`)')
      .requiredOption('--shares <n>', 'share amount (integer)', (v) => parseIndex(v, 'shares')),
  ).action(
    action(async (poolIndex: string, opts) => {
      const req = { stakingPoolIndex: parseIndex(poolIndex, 'poolIndex'), shareAmount: opts.shares as string };
      if (!confirm(opts, 'pool.stake', { tx: 'StakeAssets (35)', ...req, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.stakeAssets(req, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(pool, 'unstake <poolIndex>', 'Unstake LIT from a staking pool (UnstakeAssets)')
      .requiredOption('--shares <n>', 'share amount (integer)', (v) => parseIndex(v, 'shares')),
  ).action(
    action(async (poolIndex: string, opts) => {
      const req = { stakingPoolIndex: parseIndex(poolIndex, 'poolIndex'), shareAmount: opts.shares as string };
      if (!confirm(opts, 'pool.unstake', { tx: 'UnstakeAssets (36)', ...req, options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.unstakeAssets(req, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(pool, 'create', 'Create a public pool (whitelisted operators; master account; 2/min)')
      .requiredOption('--operator-fee <pct>', 'operator share of profits, percent (e.g. 10)', (v) => parseDecimal(v, 'operator-fee'))
      .requiredOption('--initial-usdc <amount>', 'initial deposit in USDC (1 share = 0.001 USDC)', (v) => parseDecimal(v, 'initial-usdc'))
      .requiredOption('--min-operator-share <pct>', 'minimum operator ownership, percent (e.g. 5)', (v) => parseDecimal(v, 'min-operator-share')),
  ).action(
    action(async (opts) => {
      const params = {
        operatorFee: pctToTicks(opts.operatorFee, LIGHTER_LIMITS.FEE_TICK, 'operator-fee'),
        initialTotalShares: toScaledInt(opts.initialUsdc, 3, 'strict', 'initial-usdc'),
        minOperatorShareRate: Number(pctToTicks(opts.minOperatorShare, LIGHTER_LIMITS.SHARE_TICK, 'min-operator-share')),
      };
      if (!confirm(opts, 'pool.create', { ...params, operatorFee: String(params.operatorFee), initialTotalShares: String(params.initialTotalShares), options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.createPublicPool(params, txOptions(opts)));
    }),
  );

  withTxOptions(
    writeCommand(pool, 'update <poolIndex>', 'Update a pool: status, operator fee, minimum operator share')
      .requiredOption('--status <s>', 'active | frozen (frozen: burn only)', oneOf(['active', 'frozen'] as const, 'status'))
      .requiredOption('--operator-fee <pct>', 'operator fee percent', (v) => parseDecimal(v, 'operator-fee'))
      .requiredOption('--min-operator-share <pct>', 'minimum operator share percent', (v) => parseDecimal(v, 'min-operator-share')),
  ).action(
    action(async (poolIndex: string, opts) => {
      const params = {
        publicPoolIndex: parseIndex(poolIndex, 'poolIndex'),
        status: opts.status === 'frozen' ? 1 : 0,
        operatorFee: pctToTicks(opts.operatorFee, LIGHTER_LIMITS.FEE_TICK, 'operator-fee'),
        minOperatorShareRate: Number(pctToTicks(opts.minOperatorShare, LIGHTER_LIMITS.SHARE_TICK, 'min-operator-share')),
      };
      if (!confirm(opts, 'pool.update', { ...params, operatorFee: String(params.operatorFee), options: clean(txOptions(opts)) })) return;
      return sendAndWait(opts, (c) => c.updatePublicPool(params, txOptions(opts)));
    }),
  );
}

/** percent → ticks where `tick` = 100% (fee 1e6, share 1e4); must be exact. */
export function pctToTicks(pct: string, tick: number, name: string): bigint {
  const v = new Decimal(pct).times(tick).div(100);
  if (!v.isInteger() || v.isNegative() || v.gt(tick)) throw new ActionableError(`${name} must be 0-100 with at most ${String(tick).length - 3} decimals`);
  return BigInt(v.toFixed(0));
}

async function sharesFor(poolIndex: string, opts: { shares?: string; usdc?: string }): Promise<string> {
  if ((opts.shares === undefined) === (opts.usdc === undefined)) throw new ActionableError('pass exactly one of --shares or --usdc');
  if (opts.shares !== undefined) return opts.shares;
  const idx = BigInt(parseIndex(poolIndex, 'poolIndex'));
  const res = (await publicClient().getPublicPoolsMetadata({ index: (idx + 1n).toString(), limit: 1 })) as {
    public_pools?: { account_index: number; total_asset_value: string; total_shares: number }[];
  };
  const p = res.public_pools?.[0];
  if (!p || String(p.account_index) !== idx.toString()) throw new ActionableError(`pool ${poolIndex} not found`);
  if (!p.total_shares) throw new ActionableError(`pool ${poolIndex} has no shares`);
  const pps = new Decimal(p.total_asset_value).div(p.total_shares);
  const shares = new Decimal(opts.usdc as string).div(pps).floor();
  if (shares.lte(0)) throw new ActionableError('amount is below one share');
  return shares.toFixed(0);
}

export function registerRfq(cmd: Command): void {
  const rfq = cmd.command('rfq').description('Requests for quote: ask market makers for liquidity, then trade on the book (auth)');

  writeCommand(rfq, 'create', 'Create an RFQ (one of --qty / --quote)')
    .requiredOption('-s, --symbol <symbol>', 'market')
    .requiredOption('--side <side>', 'buy | sell', oneOf(['buy', 'sell'] as const, 'side'))
    .option('-q, --qty <qty>', 'base size', (v) => parseDecimal(v, 'qty'))
    .option('--quote <usdc>', 'quote size', (v) => parseDecimal(v, 'quote'))
    .option('--metadata <json>', 'free-form JSON metadata')
    .action(
      action(async (opts) => {
        if ((opts.qty === undefined) === (opts.quote === undefined)) throw new ActionableError('pass exactly one of --qty or --quote');
        const m = await publicClient().resolveMarket(opts.symbol);
        const req = clean({
          market_index: m.marketId,
          direction: opts.side === 'sell' ? 1 : 0,
          base_amount: opts.qty !== undefined ? toScaledInt(opts.qty, m.sizeDecimals, 'strict', 'qty').toString() : undefined,
          quote_amount: opts.quote !== undefined ? toScaledInt(opts.quote, 6, 'strict', 'quote').toString() : undefined,
          metadata: opts.metadata,
        });
        if (!confirm(opts, 'rfq.create', req)) return;
        return signerClient().rfqCreate({ marketIndex: m.marketId, direction: req.direction as number, baseAmount: req.base_amount, quoteAmount: req.quote_amount, metadata: opts.metadata });
      }),
    );

  writeCommand(rfq, 'update <rfqId> <status>', 'Requester: order_created | closed').action(
    action(async (rfqId: string, status: string, opts) => {
      const st = oneOf(['order_created', 'closed'] as const, 'status')(status);
      if (!confirm(opts, 'rfq.update', { rfq_id: rfqId, status: st })) return;
      return signerClient().rfqUpdate(rfqId, st);
    }),
  );

  writeCommand(rfq, 'respond <rfqId> <status>', 'Market maker: acknowledged | liquidity_provided | not_interested (whitelisted)').action(
    action(async (rfqId: string, status: string, opts) => {
      const st = oneOf(['acknowledged', 'liquidity_provided', 'not_interested'] as const, 'status')(status);
      if (!confirm(opts, 'rfq.respond', { rfq_id: rfqId, status: st })) return;
      return signerClient().rfqRespond(rfqId, st);
    }),
  );

  readCommand(rfq, 'get <rfqId>', 'One RFQ').action(action(async (rfqId: string) => readClient().rfqGet(rfqId)));

  readCommand(rfq, 'list', 'RFQs')
    .option('--requester <index>', 'requester account index', (v) => parseIndex(v, 'requester'))
    .option('--status <s>', 'opened | order_created | closed')
    .option('--limit <n>', 'page size', (v) => parseInteger(v, 'limit'))
    .option('--cursor <cursor>', 'next_cursor')
    .action(action(async (opts) => readClient().rfqList({ accountIndex: opts.requester, status: opts.status, limit: opts.limit, cursor: opts.cursor })));
}

export function registerTx(cmd: Command): void {
  const tx = cmd.command('tx').description('Transactions: lookup, wait for execution, send a pre-signed tx');

  readCommand(tx, 'get <value>', 'Transaction by hash (or --seq for a sequence index)')
    .option('--seq', 'value is a sequence index')
    .action(action(async (value: string, opts) => publicClient().getTx({ by: opts.seq ? 'sequence_index' : 'hash', value })));

  readCommand(tx, 'wait <hash>', 'Poll until the tx executes; reports app errors (failed no-ops)')
    .option('--timeout <sec>', 'seconds', (v) => parseInteger(v, 'timeout'), 15)
    .action(action(async (hash: string, opts) => publicClient().waitTx(hash, opts.timeout * 1000, 1000)));

  readCommand(tx, 'from-l1 <hash>', 'L2 transaction created by an L1 transaction hash').action(action(async (hash: string) => publicClient().getTxFromL1TxHash(hash)));

  writeCommand(tx, 'send', 'Send a pre-signed transaction (tx_type + tx_info from any signer)')
    .requiredOption('--type <n>', 'tx_type', (v) => parseInteger(v, 'type'))
    .requiredOption('--info <json>', 'tx_info JSON string exactly as signed')
    .option('--no-price-protection', 'price_protection=false')
    .action(
      action(async (opts) => {
        if (!confirm(opts, 'tx.send', { tx_type: opts.type, tx_info: opts.info, price_protection: opts.priceProtection })) return;
        return publicClient().sendTx({ txType: opts.type, txInfo: opts.info }, opts.priceProtection === false ? false : undefined);
      }),
    );
}

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const;

export function registerRaw(cmd: Command): void {
  readCommand(cmd, 'raw <method> <path>', 'Call any documented endpoint (non-GET: dry run unless --yes), e.g. raw GET /api/v1/orderBooks --params \'{"filter":"spot"}\'')
    .option('-y, --yes', 'actually send a non-GET request (default: dry run preview)')
    .option('--params <json>', 'query (GET) or form fields (others) as JSON', (v) => parseJson(v, 'params'))
    .option('--private', 'send the Authorization auth token (read-only token or API key)')
    .option('--explorer', 'target the Explorer API (https://explorer.elliot.ai/api on mainnet)')
    .action(
      action(async (method: string, path: string, opts) => {
        const m = oneOf(METHODS, 'method')(method.toUpperCase() as (typeof METHODS)[number]) as HttpMethod;
        const params = opts.params as QueryParams | undefined;
        if (params !== undefined && (typeof params !== 'object' || Array.isArray(params))) throw new ActionableError('--params must be a JSON object');
        if (m !== 'GET' && !confirm(opts, 'raw', { method: m, path, params, private: !!opts.private, explorer: !!opts.explorer })) return;
        const c = opts.private ? (m === 'GET' ? readClient() : signerClient()) : publicClient();
        return c.rawRequest(m, path, { params, auth: !!opts.private, explorer: !!opts.explorer });
      }),
    );
}
