import type { Command } from 'commander';
import Decimal from 'decimal.js';
import { action, confirmWrite, oneOf, parseDecimal, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { isJson } from '../../../core/output';
import { buildTransferRequest, buildWithdrawalRequest } from '../builders';
import { DEFAULT_SIGNATURE_TTL_MS, TRANSFER_TYPES, WALLET_TYPES, type GrvtTransferType, type GrvtWalletType } from '../constants';
import type { GrvtBridgeQuoteRequest, GrvtTransferInput } from '../types';
import { ID, page, privateClient, rangeFrom, withRange } from './shared';

const MAIN_PLACEHOLDER = '(session main account)';
const walletType = (v: string) => oneOf(WALLET_TYPES, 'wallet type')(v.toUpperCase());

/** Transfer flags → client input (sub "0" = the funding/main account). */
export function transferInputFromFlags(opts: Record<string, string | undefined>): GrvtTransferInput {
  return {
    currency: String(opts.currency).toUpperCase(),
    amount: String(opts.amount),
    fromSubAccountId: String(opts.fromSub),
    toSubAccountId: String(opts.toSub),
    fromAccountId: opts.fromAccount,
    toAccountId: opts.toAccount,
    fromWalletType: opts.fromWallet as GrvtWalletType | undefined,
    toWalletType: opts.toWallet as GrvtWalletType | undefined,
    transferType: (opts.type as GrvtTransferType | undefined) ?? 'STANDARD',
    transferMetadata: opts.metadata,
  };
}

/** Shared by `wallet transfer` and `subaccount transfer`. */
export async function runTransfer(opts: Record<string, string | undefined> & { yes?: boolean }, actionName: string) {
  const input = transferInputFromFlags(opts);
  // Preview without any network call: the main account is resolved from the session on send.
  const preview = buildTransferRequest(input, { mainAccountId: MAIN_PLACEHOLDER, ttlMs: DEFAULT_SIGNATURE_TTL_MS });
  const note = `${input.amount} ${input.currency}: ${input.fromSubAccountId === '0' ? 'funding' : `sub ${input.fromSubAccountId}`} → ${input.toSubAccountId === '0' ? 'funding' : `sub ${input.toSubAccountId}`}`;
  if (!confirmWrite(opts, { exchange: ID, action: actionName, request: preview, note })) return;
  return privateClient().transfer({ ...input, expiration: preview.signature?.expiration, nonce: preview.signature?.nonce });
}

export function withTransferFlags(cmd: Command): Command {
  return cmd
    .requiredOption('--currency <c>', 'currency, e.g. USDT')
    .requiredOption('--amount <n>', 'amount (≤ the currency balance_decimals)', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--from-sub <id>', 'source sub account id (0 = funding account)')
    .requiredOption('--to-sub <id>', 'destination sub account id (0 = funding account)')
    .option('--to-account <address>', 'destination main account (allowlisted; default: own main account)')
    .option('--from-account <address>', 'source main account (default: own main account)')
    .option('--from-wallet <type>', 'FUNDING | SPOT | FUTURES (with --to-wallet; signs TransferV2/V3)', walletType)
    .option('--to-wallet <type>', 'FUNDING | SPOT | FUTURES (with --from-wallet)', walletType)
    .option('--type <transferType>', `transfer type (default STANDARD): ${TRANSFER_TYPES.join(', ')}`, (v) => oneOf(TRANSFER_TYPES, 'type')(v.toUpperCase()))
    .option('--metadata <string>', 'transfer_metadata string');
}

/** `wallet bridge-quote/withdraw` flags → withdrawal-quote body. */
export function bridgeQuoteFromFlags(opts: Record<string, string | undefined>): GrvtBridgeQuoteRequest {
  if (!opts.to) throw new ActionableError('--to is required');
  if (!opts.chain) throw new ActionableError('--chain is required (a chain name from `wallet bridge-info`)');
  const amount = parseDecimal(String(opts.amount), 'amount');
  if (new Decimal(amount).lte(0)) throw new ActionableError('--amount must be positive');
  return {
    to_address: opts.to,
    chain: opts.chain,
    token_in: (opts.tokenIn ?? 'USDT').toUpperCase(),
    token_out: (opts.tokenOut ?? opts.tokenIn ?? 'USDT').toUpperCase(),
    amount,
  };
}

/**
 * A quote may not ask for more than was asked of it: the transfer signed to the bridge partner pays `pay_amount`,
 * a number from the exchange's answer. It has to be the requested amount, give or take the quoted fee, and the fee
 * may not exceed the amount itself (state what you accept with --max-fee).
 */
export function assertBridgeQuoteWithinRequest(quote: { pay_amount: string; fee: string }, request: { amount: string; token_in: string }): void {
  const asked = new Decimal(request.amount);
  let pay: Decimal;
  let fee: Decimal;
  try {
    pay = new Decimal(quote.pay_amount);
    fee = new Decimal(quote.fee);
  } catch {
    throw new ActionableError('the bridge quote has no readable pay amount or fee; nothing was signed');
  }
  if (!pay.isFinite() || !fee.isFinite() || pay.lte(0) || fee.lt(0)) throw new ActionableError('the bridge quote has no usable pay amount or fee; nothing was signed');
  if (fee.gt(asked)) throw new ActionableError(`the quoted fee ${quote.fee} ${request.token_in} is more than the amount ${request.amount} itself; nothing was signed`, 'a smaller route or another chain may cost less: 2oolkit grvt wallet bridge-quote …');
  if (pay.gt(asked.plus(fee))) throw new ActionableError(`the quote asks to pay ${quote.pay_amount} ${request.token_in}, more than the ${request.amount} asked for plus its fee ${quote.fee}; nothing was signed`);
}

function withBridgeFlags(cmd: Command): Command {
  return cmd
    .requiredOption('--to <address>', 'destination address (must be in the withdrawal address book for this chain type)')
    .requiredOption('--chain <name>', 'chain name exactly as `wallet bridge-info` lists it, e.g. BASE')
    .requiredOption('--amount <n>', 'amount of token-in to withdraw', (v) => parseDecimal(v, 'amount'))
    .option('--token-in <token>', 'token sent from the main account (only USDT today)', 'USDT')
    .option('--token-out <token>', 'token received on the destination chain (default: token-in)');
}

export function registerWallet(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Transfers, deposits, withdrawals, deposit addresses, bridge withdrawals (credentials required)');

  withTransferFlags(writeCommand(wallet, 'transfer', 'Transfer between funding and trading accounts / sub accounts (signed)')).action(
    action(async (opts) => runTransfer(opts, 'wallet.transfer')),
  );

  withRange(readCommand(wallet, 'transfers', 'Transfer history (paginated, newest first)'))
    .option('--currency <list>', 'currency filter, comma separated', parseList)
    .option('--tx-id <id>', 'one transaction')
    .option('--types <types>', `transfer types, comma separated (${TRANSFER_TYPES.slice(1, 6).join(', ')}, …)`, parseList)
    .option('--main-account <address>', 'main account (default: own)')
    .action(
      action(async (opts) =>
        page(
          await privateClient().getTransferHistory({
            currency: opts.currency,
            txId: opts.txId,
            transferTypes: opts.types?.map((t: string) => oneOf(TRANSFER_TYPES, 'type')(t.toUpperCase())),
            mainAccountId: opts.mainAccount,
            ...rangeFrom(opts),
          }),
          opts,
        ),
      ),
    );

  withRange(readCommand(wallet, 'deposits', 'Deposit history (paginated; pending deposits have no confirmed_time)'))
    .option('--currency <list>', 'currency filter, comma separated', parseList)
    .option('--main-account <address>', 'main account (default: own)')
    .action(
      action(async (opts) =>
        page(await privateClient().getDepositHistory({ currency: opts.currency, mainAccountId: opts.mainAccount, ...rangeFrom(opts) }), opts),
      ),
    );

  withRange(readCommand(wallet, 'withdrawals', 'Withdrawal history (paginated; pending withdrawals have no l_1_hash)'))
    .option('--currency <list>', 'currency filter, comma separated', parseList)
    .option('--main-account <address>', 'main account (default: own)')
    .action(
      action(async (opts) =>
        page(await privateClient().getWithdrawalHistory({ currency: opts.currency, mainAccountId: opts.mainAccount, ...rangeFrom(opts) }), opts),
      ),
    );

  writeCommand(wallet, 'withdraw', 'Withdraw from the funding account to an Ethereum address (signed; minimum ~25 USDT; fee applies)')
    .requiredOption('--currency <c>', 'currency, e.g. USDT')
    .requiredOption('--amount <n>', 'amount', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--to <address>', 'destination Ethereum address')
    .option('--from-account <address>', 'main account (default: own)')
    .action(
      action(async (opts) => {
        const input = { currency: opts.currency, amount: opts.amount, toEthAddress: opts.to, fromAccountId: opts.fromAccount };
        const preview = buildWithdrawalRequest(input, { mainAccountId: MAIN_PLACEHOLDER, ttlMs: DEFAULT_SIGNATURE_TTL_MS });
        const note = 'L2 → Ethereum bridge; check `wallet withdrawal-fee` first';
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.withdraw', request: preview, note })) return;
        return privateClient().withdraw({ ...input, expiration: preview.signature?.expiration, nonce: preview.signature?.nonce });
      }),
    );

  readCommand(wallet, 'withdrawal-fee [currency]', 'Flat Ethereum withdrawal fee, in the given currency (default USDT)').action(
    action(async (currency: string | undefined) => privateClient().getWithdrawalFee(currency ?? 'USDT')),
  );

  // ── Edge: deposit addresses (other chains) ──
  readCommand(wallet, 'deposit-addresses', 'Your deposit address on every supported chain (edge)').action(
    action(async (opts) => {
      const res = await privateClient().getDepositAddresses();
      return isJson(opts) ? res : (res?.chains ?? res);
    }),
  );

  writeCommand(wallet, 'deposit-address-create <chain>', 'Create your deposit address on a chain listed with an empty one (edge)').action(
    action(async (chain: string, opts) => {
      const req = { chain };
      if (!confirmWrite(opts, { exchange: ID, action: 'wallet.deposit-address-create', request: req })) return;
      return privateClient().generateDepositAddress(chain);
    }),
  );

  // ── Edge: withdrawals to other chains through the bridge partner ──
  readCommand(wallet, 'bridge-info', 'Bridge withdrawal routes (token → chains) and the bridge partner account (edge)').action(
    action(async () => privateClient().getBridgeWithdrawalInfo()),
  );

  withBridgeFlags(readCommand(wallet, 'bridge-quote', 'Quote a bridge withdrawal: pay amount, receive amount, fee, expiry (nothing moves)')).action(
    action(async (opts) => privateClient().getBridgeWithdrawalQuote(bridgeQuoteFromFlags(opts))),
  );

  withBridgeFlags(
    writeCommand(wallet, 'bridge-withdraw', 'Withdraw USDT to another chain: quote, sign a Transfer to the bridge partner, send (edge)'),
  )
    .option('--max-fee <amount>', 'abort when the quoted fee (in token-in) is above this')
    .option('--funding-address <account>', 'abort unless the bridge partner account the transfer is signed to is this one (shown by the dry run and by `wallet bridge-info`)')
    .action(
      action(async (opts) => {
        const quoteReq = bridgeQuoteFromFlags(opts);
        const client = privateClient();
        // Both reads move nothing (docs: "Get a quote. Nothing moves yet."); the preview shows the real fee and amounts.
        const info = await client.getBridgeWithdrawalInfo();
        if (!info?.funding_address) throw new ActionableError('withdrawal-info returned no funding_address');
        const quote = await client.getBridgeWithdrawalQuote(quoteReq);
        if (opts.maxFee !== undefined && new Decimal(quote.fee).gt(parseDecimal(opts.maxFee, 'max-fee'))) {
          throw new ActionableError(`quoted fee ${quote.fee} ${quoteReq.token_in} is above --max-fee ${opts.maxFee}`);
        }
        // The amount and the destination of the transfer that is signed come from two answers of the exchange. What
        // was asked for bounds the first; the second can be pinned.
        assertBridgeQuoteWithinRequest(quote, quoteReq);
        if (opts.fundingAddress !== undefined && String(opts.fundingAddress).toLowerCase() !== String(info.funding_address).toLowerCase()) {
          throw new ActionableError(`the bridge partner account is ${info.funding_address}, not the --funding-address given; nothing was signed`, 'compare with `2oolkit grvt wallet bridge-info`');
        }
        const transfer = await client.prepareBridgeTransfer(quote, info.funding_address, quoteReq.token_in);
        const note = `pays ${quote.pay_amount} ${quoteReq.token_in} (fee ${quote.fee}), receives ${quote.receive_amount} ${quoteReq.token_out} on ${quoteReq.chain}; quote expires ${quote.expires_at ?? '?'}`;
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.bridge-withdraw', request: { quote_id: quote.quote_id, signs: transfer }, note })) return;
        return client.bridgeWithdraw({ quoteId: quote.quote_id, transfer });
      }),
    );

  readCommand(wallet, 'bridge-status <quoteId>', 'Bridge withdrawal status: CREATED, SUBMITTED, SENDING, COMPLETED, REFUNDED, FAILED').action(
    action(async (quoteId: string) => privateClient().getBridgeWithdrawalStatus(quoteId)),
  );
}
