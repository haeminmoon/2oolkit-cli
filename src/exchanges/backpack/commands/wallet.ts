import { Command } from 'commander';
import { confirmWrite, parseDecimal, parseJson, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { BLOCKCHAINS } from '../constants';
import type { WithdrawalRecipientInformation, WithdrawParams } from '../types';
import { act, canonicalOf, ID, parseNonNegInt, privateClient, timeOpt } from './shared';

const parseBlockchain = canonicalOf(BLOCKCHAINS);

/** CLI flags → POST /wapi/v1/capital/withdrawals body. */
export function buildWithdrawal(o: {
  asset: string;
  blockchain: string;
  address: string;
  qty: string;
  clientId?: string;
  twoFactorToken?: string;
  autoBorrow?: boolean;
  autoLendRedeem?: boolean;
  recipientInfo?: unknown;
}): WithdrawParams {
  if (o.clientId?.startsWith('fulfill-')) throw new ActionableError('client ids starting with "fulfill-" are reserved');
  const body: WithdrawParams = { address: o.address, blockchain: o.blockchain, quantity: o.qty, symbol: o.asset };
  if (o.clientId) body.clientId = o.clientId;
  if (o.twoFactorToken) body.twoFactorToken = o.twoFactorToken;
  if (o.autoBorrow) body.autoBorrow = true;
  if (o.autoLendRedeem) body.autoLendRedeem = true;
  if (o.recipientInfo !== undefined) {
    const r = o.recipientInfo as WithdrawalRecipientInformation;
    if (!r || typeof r !== 'object' || typeof r.withdrawal_address_id !== 'number') {
      throw new ActionableError('--recipient-info must be a JSON object with a numeric withdrawal_address_id');
    }
    body.recipientInformation = r;
  }
  return body;
}

export function registerWalletCommands(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Deposits and withdrawals (credentials required)');

  readCommand(wallet, 'deposit-address <blockchain>', `Deposit address on a blockchain (${BLOCKCHAINS.slice(0, 6).join(', ')}, …)`).action(
    act((blockchain: string) => privateClient().getDepositAddress({ blockchain: parseBlockchain(blockchain) })),
  );

  readCommand(wallet, 'deposits', 'Deposit history')
    .option('--start <time>', 'from (epoch ms/s or date)', timeOpt('start'))
    .option('--end <time>', 'to (epoch ms/s or date)', timeOpt('end'))
    .option('--limit <n>', 'max rows (default 100, max 1000)', (v) => parseNonNegInt(v, 'limit'))
    .option('--offset <n>', 'pagination offset', (v) => parseNonNegInt(v, 'offset'))
    .option('--exclude-platform', 'exclude platform deposits originating from the exchange')
    .option('--tx-hash <hash>', 'one transaction hash')
    .action(
      act((opts) =>
        privateClient().getDeposits({
          from: opts.start,
          to: opts.end,
          limit: opts.limit,
          offset: opts.offset,
          excludePlatform: opts.excludePlatform,
          transactionHash: opts.txHash,
        }),
      ),
    );

  readCommand(wallet, 'withdrawals', 'Withdrawal history')
    .option('--id <id>', 'one withdrawal id', (v) => parseNonNegInt(v, 'id'))
    .option('--client-id <id>', 'one client id')
    .option('--start <time>', 'from (epoch ms/s or date)', timeOpt('start'))
    .option('--end <time>', 'to (epoch ms/s or date)', timeOpt('end'))
    .option('--limit <n>', 'max rows (default 100, max 1000)', (v) => parseNonNegInt(v, 'limit'))
    .option('--offset <n>', 'pagination offset', (v) => parseNonNegInt(v, 'offset'))
    .action(
      act((opts) =>
        privateClient().getWithdrawals({
          id: opts.id,
          clientId: opts.clientId,
          from: opts.start,
          to: opts.end,
          limit: opts.limit,
          offset: opts.offset,
        }),
      ),
    );

  writeCommand(wallet, 'withdraw', 'Withdraw to an address (also how funds move to your own subaccounts)')
    .requiredOption('--asset <asset>', 'asset, e.g. USDC')
    .requiredOption('--blockchain <chain>', 'e.g. Solana, Ethereum, Arbitrum', parseBlockchain)
    .requiredOption('--address <address>', 'destination address')
    .requiredOption('-q, --qty <qty>', 'quantity', (v) => parseDecimal(v, 'qty'))
    .option('--client-id <id>', 'custom client id (not starting with "fulfill-")')
    .option('--two-factor-token <token>', 'required unless the address is 2FA-exempt in the address book')
    .option('--auto-borrow', 'borrow if needed (margin capability required)')
    .option('--auto-lend-redeem', 'redeem lends if needed')
    .option('--recipient-info <json>', 'travel-rule info: {"withdrawal_address_id":1,"withdrawal_purpose":"…","sanctions_representation":true}', (v) =>
      parseJson(v, 'recipient-info'),
    )
    .action(
      act(async (opts) => {
        const body = buildWithdrawal(opts);
        if (!confirmWrite(opts, { exchange: ID, action: 'wallet.withdraw', request: body })) return;
        return privateClient().requestWithdrawal(body);
      }),
    );
}
