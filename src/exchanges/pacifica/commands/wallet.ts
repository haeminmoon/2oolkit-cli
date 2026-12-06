import { randomUUID } from 'crypto';
import { Command } from 'commander';
import { action, confirmWrite, readCommand, secretOption, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import * as R from '../requests';
import { generateKeypair, publicKeyFromSecret } from '../signing';
import {
  accountRead,
  addProofOptions,
  configuredClient,
  ID,
  int,
  mainKeyClient,
  paged,
  parseAddress,
  parseUuid,
  positiveDecimal,
  proofFromOpts,
  readAccount,
  rows,
  settings,
  signingClient,
} from './context';
import { sendSpec } from './order';

/** Withdrawal spec; an idempotency key is generated when a 2FA proof is sent without one. */
export function withdrawSpec(o: { amount: string; symbol?: string; idempotencyKey?: string; totp?: string }): R.PacificaRequestSpec {
  const twoFactor = proofFromOpts(o, { allowRecovery: false });
  const idempotencyKey = o.idempotencyKey ?? (twoFactor ? randomUUID() : undefined);
  return o.symbol
    ? R.withdrawSpotAssetRequest({ symbol: o.symbol, amount: o.amount, idempotencyKey, twoFactor })
    : R.withdrawRequest({ amount: o.amount, idempotencyKey, twoFactor });
}

function registerTransfers(group: Command): void {
  writeCommand(group, 'transfer', 'Transfer USDC between the main account and a subaccount (either direction)')
    .requiredOption('--to <address>', 'recipient account', parseAddress('to'))
    .requiredOption('--amount <usdc>', 'USDC amount', positiveDecimal('amount'))
    .option('--idempotency-key <uuid>', 'UUID preventing duplicate transfers', parseUuid('idempotency-key'))
    .action(
      action(async (o) => {
        const spec = R.transferFundsRequest({ toAccount: o.to, amount: o.amount, idempotencyKey: o.idempotencyKey });
        if (!confirmWrite(o, { exchange: ID, action: 'subaccount.transfer', request: spec })) return;
        return sendSpec(spec);
      }),
    );

  writeCommand(group, 'spot-transfer', 'Transfer a spot asset between the main account and a subaccount')
    .requiredOption('--to <address>', 'recipient account', parseAddress('to'))
    .requiredOption('-s, --symbol <asset>', 'spot asset, e.g. SOL')
    .requiredOption('--amount <amount>', 'amount', positiveDecimal('amount'))
    .option('--idempotency-key <uuid>', 'UUID preventing duplicate transfers', parseUuid('idempotency-key'))
    .action(
      action(async (o) => {
        const spec = R.transferSpotAssetRequest({ toAccount: o.to, symbol: o.symbol, amount: o.amount, idempotencyKey: o.idempotencyKey });
        if (!confirmWrite(o, { exchange: ID, action: 'subaccount.spot-transfer', request: spec })) return;
        return sendSpec(spec);
      }),
    );
}

export function registerWalletCommands(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Deposits (on-chain), withdrawals, transfers and their history');

  writeCommand(wallet, 'deposit', 'Deposit USDC from the Solana wallet into the exchange (on-chain tx; main key; min 10 USDC)')
    .requiredOption('--amount <usdc>', 'USDC amount (6 decimals max)', positiveDecimal('amount'))
    .option('--priority-fee <microLamports>', 'compute-unit price for faster inclusion', int('priority-fee'))
    .option('--rpc-url <url>', 'Solana RPC (default: solanaRpcUrl setting or the public endpoint)')
    .option('--no-wait', 'return after submission without waiting for confirmation')
    .action(
      action(async (o) => {
        const s = settings();
        if (!s.privateKey) throw new ActionableError('deposits are signed on-chain by the wallet key', `2oolkit config set ${ID} privateKey`);
        const client = mainKeyClient();
        const depositor = publicKeyFromSecret(s.privateKey);
        const computeUnitPrice = o.priorityFee === undefined ? undefined : BigInt(o.priorityFee);
        const { baseUnits, accounts } = client.depositInstructions(depositor, { amount: o.amount, computeUnitPrice });
        const preview = {
          chain: `solana ${s.env}`,
          instruction: 'deposit',
          amount: o.amount,
          baseUnits: baseUnits.toString(),
          priorityFeeMicroLamports: o.priorityFee,
          accounts,
        };
        const note = s.env === 'mainnet' ? 'moves real USDC from your wallet into Pacifica' : 'testnet USDP';
        if (!confirmWrite(o, { exchange: ID, action: 'wallet.deposit', request: preview, note })) return;
        return client.depositUsdc({ amount: o.amount, computeUnitPrice, rpcUrl: o.rpcUrl, confirm: o.wait });
      }),
    );

  writeCommand(wallet, 'faucet', 'Testnet: mint test USDP to the wallet (then `wallet deposit`)')
    .option('--amount <usdp>', 'amount', positiveDecimal('amount'), '10000')
    .option('--rpc-url <url>', 'Solana devnet RPC')
    .action(
      action(async (o) => {
        if (settings().env !== 'testnet') throw new ActionableError('the faucet exists on testnet only', `2oolkit config set ${ID} env testnet`);
        if (!confirmWrite(o, { exchange: ID, action: 'wallet.faucet', request: { chain: 'solana devnet', instruction: 'mint_test_usdc', amount: o.amount } })) return;
        return mainKeyClient().mintTestUsdc({ amount: o.amount, rpcUrl: o.rpcUrl });
      }),
    );

  addProofOptions(
    writeCommand(wallet, 'withdraw', 'Withdraw USDC to the account wallet ($1 fee) — or a spot asset with --symbol')
      .requiredOption('--amount <amount>', 'amount', positiveDecimal('amount'))
      .option('-s, --symbol <asset>', 'spot asset to withdraw instead of USDC (e.g. SOL)')
      .option('--idempotency-key <uuid>', 'UUID; retries with the same key return the first result (auto with --totp)', parseUuid('idempotency-key')),
    { allowRecovery: false },
  ).action(
    action(async (o) => {
      const spec = withdrawSpec(o);
      if (!confirmWrite(o, { exchange: ID, action: o.symbol ? 'wallet.withdraw-spot' : 'wallet.withdraw', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  registerTransfers(wallet);

  const hist = (name: string, desc: string, fn: (o: { account: string; limit?: number; cursor?: string }) => Promise<unknown>) =>
    accountRead(wallet, name, desc, { page: true }).action(
      action(async (o) => paged(await fn({ account: readAccount(o), limit: o.limit, cursor: o.cursor }), o)),
    );
  hist('deposits', 'USDC deposit history', (q) => configuredClient().getDepositHistory(q));
  hist('withdrawals', 'USDC withdrawal history', (q) => configuredClient().getWithdrawalHistory(q));
  hist('spot-deposits', 'Spot asset deposit history', (q) => configuredClient().getSpotDepositHistory(q));
  hist('spot-withdrawals', 'Spot asset withdrawal history', (q) => configuredClient().getSpotWithdrawalHistory(q));

  accountRead(wallet, 'pending', 'Withdrawals not yet batched (USDC and spot)').action(
    action(async (o) => {
      const c = configuredClient();
      const account = readAccount(o);
      const [usdc, spot] = await Promise.all([c.getPendingWithdrawals(account), c.getPendingSpotWithdrawals(account)]);
      return { usdc, spot };
    }),
  );

  accountRead(wallet, 'spot-history', 'Spot balance history', { page: true })
    .option('-s, --symbol <asset>', 'filter by asset')
    .action(
      action(async (o) =>
        paged(await configuredClient().getSpotBalanceHistory({ account: readAccount(o), symbol: o.symbol, limit: o.limit, cursor: o.cursor }), o),
      ),
    );
}

export function registerSubaccountCommands(cmd: Command): void {
  const sub = cmd.command('subaccount').description('Create, list and fund subaccounts');

  writeCommand(sub, 'create', 'Create a subaccount (cross-signed by both keys; the subaccount must be a fresh address)')
    .option('--sub-private-key <base58>', 'secret key of the new subaccount; pass - to read it from standard input instead of the command line')
    .option('--generate', 'generate a new subaccount keypair (its secret key is printed once)')
    .action(
      action(async (o) => {
        if (!!o.subPrivateKey === !!o.generate) throw new ActionableError('pass --sub-private-key <base58> or --generate');
        o.subPrivateKey = secretOption(o.subPrivateKey, '--sub-private-key');
        const client = mainKeyClient();
        let subaccount: string;
        try {
          subaccount = o.subPrivateKey ? publicKeyFromSecret(o.subPrivateKey) : '(new keypair generated on --yes)';
        } catch (e) {
          throw new ActionableError(`--sub-private-key: ${(e as Error).message}`, 'pass the base58 secret key of a fresh wallet, or --generate');
        }
        const preview = {
          path: '/account/subaccount/create',
          main_account: client.account,
          subaccount,
          signatures: 'subaccount_initiate (sub key) + subaccount_confirm (main key), signed on send',
        };
        if (!confirmWrite(o, { exchange: ID, action: 'subaccount.create', request: preview })) return;
        const generated = o.generate ? generateKeypair() : undefined;
        const subKey = o.subPrivateKey ?? generated!.privateKey;
        subaccount = publicKeyFromSecret(subKey);
        const result = await client.createSubaccount({ subPrivateKey: subKey });
        return generated
          ? { result, subaccount, subaccount_private_key: generated.privateKey, warning: 'store this secret key now; it is not saved anywhere' }
          : { result, subaccount };
      }),
    );

  readCommand(sub, 'list', 'Subaccounts of the main account (signed request)').action(
    action(async (o) => rows(await signingClient().listSubaccounts(), o, 'subaccounts')),
  );

  registerTransfers(sub);
}
