import type { Command } from 'commander';
import { action, oneOf, readCommand, writeCommand } from '../../../core/cli';
import {
  agentSendAssetAction,
  createSubAccountAction,
  hip3LiquidatorTransferAction,
  sendToEvmWithDataFields,
  subAccountSpotTransferAction,
  subAccountTransferAction,
  twapCancelAction,
  twapOrderAction,
  userOutcomeAction,
  vaultTransferAction,
} from '../actions';
import { BRIDGE_INFO } from '../constants';
import { toWire } from '../signing';
import {
  actionOptions,
  address,
  DAY_MS,
  direction,
  integer,
  loadSettings,
  positiveDecimal,
  publicClient,
  readUser,
  sendL1,
  sendUserSigned,
  side,
  time,
  withExpiry,
  withUser,
  withVault,
} from './shared';

/** Ledger delta types returned by userNonFundingLedgerUpdates (filterable with --type). */
export const LEDGER_TYPES = [
  'deposit',
  'withdraw',
  'internalTransfer',
  'subAccountTransfer',
  'spotTransfer',
  'accountClassTransfer',
  'send',
  'vaultCreate',
  'vaultDeposit',
  'vaultWithdraw',
  'vaultDistribution',
  'vaultLeaderCommission',
  'liquidation',
  'spotGenesis',
  'rewardsClaim',
  'cStakingTransfer',
] as const;

export function registerWalletCommands(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Transfers, withdrawals, deposit info and ledger history');

  readCommand(wallet, 'deposit-info', 'How to deposit: bridge contract, chain, minimum (docs: USDC)').action(
    action(async () => {
      const s = loadSettings();
      const b = BRIDGE_INFO[s.env];
      return {
        ...b,
        method: `send native USDC on ${b.chain} to the bridge from your account address; credited in < 1 minute`,
        warning: `deposits below ${b.minDepositUsdc} USDC are lost`,
        preferred: 'CCTP (https://github.com/circlefin/hyperevm-circle-contracts)',
        account: publicClient().address ?? '(configure walletAddress / privateKey)',
      };
    }),
  );

  withUser(readCommand(wallet, 'history', 'Deposits, withdrawals, transfers, vault flows, liquidations (≤ 500 rows; page with --start)'))
    .option('--type <types>', `filter delta types: ${LEDGER_TYPES.join(', ')}`, (v) => v.split(',').map((x) => x.trim()))
    .option('--start <time>', 'start (default 30 days ago)', time('start'))
    .option('--end <time>', 'end (default now)', time('end'))
    .action(
      action(async (opts) => {
        const c = publicClient();
        const rows = await c.userNonFundingLedgerUpdates({ startTime: opts.start ?? Date.now() - 30 * DAY_MS, endTime: opts.end }, readUser(c, opts));
        return opts.type ? rows.filter((r) => (opts.type as string[]).includes(r.delta?.type)) : rows;
      }),
    );

  writeCommand(wallet, 'usd-send', 'Send USDC (perp balance) to another address on Hyperliquid (master key)')
    .requiredOption('--destination <address>', 'recipient', address('destination'))
    .requiredOption('--amount <usdc>', 'amount', positiveDecimal('amount'))
    .action(
      action(async (opts) => sendUserSigned(opts, 'wallet.usd-send', publicClient().buildUserSignedAction('usdSend', { destination: opts.destination, amount: toWire(opts.amount) }))),
    );

  writeCommand(wallet, 'spot-send', 'Send a spot token to another address (master key)')
    .requiredOption('--destination <address>', 'recipient', address('destination'))
    .requiredOption('--token <token>', 'token name (e.g. HYPE) or name:tokenId')
    .requiredOption('--amount <amount>', 'amount', positiveDecimal('amount'))
    .action(
      action(async (opts) => {
        const c = publicClient();
        const token = await c.resolveToken(opts.token);
        return sendUserSigned(opts, 'wallet.spot-send', c.buildUserSignedAction('spotSend', { destination: opts.destination, token, amount: toWire(opts.amount) }));
      }),
    );

  writeCommand(wallet, 'transfer', 'Move USDC between spot and perp balances (usdClassTransfer)')
    .requiredOption('--amount <usdc>', 'amount', positiveDecimal('amount'))
    .requiredOption('--to <balance>', 'perp | spot', oneOf(['perp', 'spot'] as const, 'to'))
    .option('--sub-account <address>', 'act for a sub-account (default: configured subAccountAddress)', address('sub-account'))
    .action(
      action(async (opts) => {
        const sub = opts.subAccount ?? loadSettings().subAccountAddress?.toLowerCase();
        const amount = toWire(opts.amount) + (sub ? ` subaccount:${sub}` : '');
        return sendUserSigned(opts, 'wallet.transfer', publicClient().buildUserSignedAction('usdClassTransfer', { amount, toPerp: opts.to === 'perp' }));
      }),
    );

  writeCommand(wallet, 'send-asset', 'Move tokens between perp dexs, spot, users and sub-accounts (sendAsset)')
    .requiredOption('--destination <address>', 'recipient (your own address to move between balances)', address('destination'))
    .requiredOption('--token <token>', 'token name or name:tokenId (collateral token for perp dexs)')
    .requiredOption('--amount <amount>', 'amount', positiveDecimal('amount'))
    .option('--source-dex <dex>', '"" first perp dex, "spot", or a HIP-3 dex name', '')
    .option('--destination-dex <dex>', '"" first perp dex, "spot", or a HIP-3 dex name', '')
    .option('--from-sub-account <address>', 'send from this sub-account', address('from-sub-account'))
    .option('--agent', 'sign as an API wallet (agentSendAsset; destination must be the account itself)')
    .action(
      action(async (opts) => {
        const c = publicClient();
        const params = {
          destination: opts.destination,
          sourceDex: opts.sourceDex,
          destinationDex: opts.destinationDex,
          token: await c.resolveToken(opts.token),
          amount: opts.amount,
          fromSubAccount: opts.fromSubAccount,
        };
        if (opts.agent) {
          const act = agentSendAssetAction(params, c.nextNonce());
          return sendL1(opts, 'wallet.send-asset', act, { nonce: act.nonce, vaultAddress: null });
        }
        const act = c.buildUserSignedAction('sendAsset', {
          destination: params.destination,
          sourceDex: params.sourceDex,
          destinationDex: params.destinationDex,
          token: params.token,
          amount: toWire(params.amount),
          fromSubAccount: params.fromSubAccount ?? '',
        });
        return sendUserSigned(opts, 'wallet.send-asset', act);
      }),
    );

  writeCommand(wallet, 'send-to-evm-with-data', 'Core → EVM transfer that calls coreReceiveWithData on the linked contract (master key)')
    .requiredOption('--token <token>', 'token name or name:tokenId (must be linked to an ICoreReceiveWithData contract)')
    .requiredOption('--amount <amount>', 'amount', positiveDecimal('amount'))
    .requiredOption('--recipient <address>', 'destinationRecipient on the destination chain')
    .requiredOption('--chain-id <id>', 'destinationChainId (uint32)', integer('chain-id'))
    .requiredOption('--gas-limit <n>', 'gas limit for the EVM call', integer('gas-limit'))
    .option('--data <hex>', 'payload bytes, 0x-prefixed', '0x')
    .option('--encoding <enc>', 'addressEncoding: hex | base58', oneOf(['hex', 'base58'] as const, 'encoding'), 'hex')
    .option('--source-dex <dex>', '"spot" (default), "" first perp dex, or a HIP-3 dex name', 'spot')
    .action(
      action(async (opts) => {
        const c = publicClient();
        const fields = sendToEvmWithDataFields({
          token: await c.resolveToken(opts.token),
          amount: opts.amount,
          sourceDex: opts.sourceDex,
          destinationRecipient: opts.recipient,
          addressEncoding: opts.encoding,
          destinationChainId: opts.chainId,
          gasLimit: opts.gasLimit,
          data: opts.data,
        });
        return sendUserSigned(opts, 'wallet.send-to-evm-with-data', c.buildUserSignedAction('sendToEvmWithData', fields), 'the linked contract must implement ICoreReceiveWithData');
      }),
    );

  writeCommand(wallet, 'withdraw', 'Withdraw USDC to Arbitrum via the bridge (~5 min, $1 fee; master key)')
    .requiredOption('--destination <address>', 'Arbitrum address', address('destination'))
    .requiredOption('--amount <usdc>', 'amount', positiveDecimal('amount'))
    .action(
      action(async (opts) =>
        sendUserSigned(opts, 'wallet.withdraw', publicClient().buildUserSignedAction('withdraw3', { destination: opts.destination, amount: toWire(opts.amount) }), 'withdrawals cannot be cancelled'),
      ),
    );
}

export function registerSubaccountCommands(cmd: Command): void {
  const sub = cmd.command('subaccount').description('Sub-accounts: list, create, USDC / spot transfers (trade with --vault <sub>)');

  withUser(readCommand(sub, 'list', 'Sub-accounts of the master with their states')).action(
    action(async (opts) => {
      const c = publicClient();
      return c.subAccounts(readUser(c, opts, true));
    }),
  );

  withExpiry(writeCommand(sub, 'create <name>', 'Create a sub-account')).action(
    action(async (name: string, opts) => sendL1(opts, 'subaccount.create', createSubAccountAction(name), { expiresAfter: opts.expiresAfter, vaultAddress: null })),
  );

  withExpiry(
    writeCommand(sub, 'transfer', 'Move USDC (perp balance) between master and sub-account')
      .requiredOption('--sub-account <address>', 'sub-account address', address('sub-account'))
      .requiredOption('--amount <usdc>', 'amount (≤ 6 decimals)', positiveDecimal('amount'))
      .requiredOption('--direction <dir>', 'deposit (to sub) | withdraw (to master)', direction),
  ).action(
    action(async (opts) =>
      sendL1(opts, 'subaccount.transfer', subAccountTransferAction(opts.subAccount, opts.direction === 'deposit', opts.amount), {
        expiresAfter: opts.expiresAfter,
        vaultAddress: null,
      }),
    ),
  );

  withExpiry(
    writeCommand(sub, 'spot-transfer', 'Move a spot token between master and sub-account')
      .requiredOption('--sub-account <address>', 'sub-account address', address('sub-account'))
      .requiredOption('--token <token>', 'token name or name:tokenId')
      .requiredOption('--amount <amount>', 'amount', positiveDecimal('amount'))
      .requiredOption('--direction <dir>', 'deposit (to sub) | withdraw (to master)', direction),
  ).action(
    action(async (opts) => {
      const token = await publicClient().resolveToken(opts.token);
      return sendL1(opts, 'subaccount.spot-transfer', subAccountSpotTransferAction(opts.subAccount, opts.direction === 'deposit', token, opts.amount), {
        expiresAfter: opts.expiresAfter,
        vaultAddress: null,
      });
    }),
  );
}

export function registerVaultCommands(cmd: Command): void {
  const vault = cmd.command('vault').description('Vaults: details, deposits, deposit / withdraw, HIP-3 backstop liquidator');

  readCommand(vault, 'details <address>', 'Vault info, portfolio, followers')
    .option('--user <address>', 'include this follower’s state', address('user'))
    .action(action(async (addr: string, opts) => publicClient().vaultDetails(addr, opts.user)));

  withUser(readCommand(vault, 'equities', 'Your vault deposits')).action(
    action(async (opts) => {
      const c = publicClient();
      return c.userVaultEquities(readUser(c, opts, true));
    }),
  );

  withUser(readCommand(vault, 'leading', 'Vaults led by the account')).action(
    action(async (opts) => {
      const c = publicClient();
      return c.leadingVaults(readUser(c, opts, true));
    }),
  );

  for (const [name, isDeposit] of [
    ['deposit', true],
    ['withdraw', false],
  ] as const) {
    withExpiry(
      writeCommand(vault, name, `${isDeposit ? 'Deposit USDC into' : 'Withdraw USDC from'} a vault`)
        .requiredOption('--address <vault>', 'vault address', address('address'))
        .requiredOption('--amount <usdc>', 'amount (≤ 6 decimals)', positiveDecimal('amount')),
    ).action(
      action(async (opts) =>
        sendL1(opts, `vault.${name}`, vaultTransferAction(opts.address, isDeposit, opts.amount), { expiresAfter: opts.expiresAfter, vaultAddress: null }),
      ),
    );
  }

  withExpiry(
    writeCommand(vault, 'backstop-transfer', "Deposit to / withdraw from a HIP-3 dex's backstop liquidator (multiples of 1000)")
      .requiredOption('--dex <name>', 'HIP-3 dex')
      .requiredOption('--amount <amount>', 'quote-token amount, multiple of 1000', positiveDecimal('amount'))
      .requiredOption('--direction <dir>', 'deposit | withdraw', direction),
  ).action(
    action(async (opts) =>
      sendL1(opts, 'vault.backstop-transfer', hip3LiquidatorTransferAction(opts.dex, opts.amount, opts.direction === 'deposit'), {
        expiresAfter: opts.expiresAfter,
        vaultAddress: null,
      }),
    ),
  );
}

export function registerTwapCommands(cmd: Command): void {
  const twap = cmd.command('twap').description('TWAP orders: create, cancel, history, slice fills');

  withVault(
    writeCommand(twap, 'create', 'Start a TWAP order')
      .requiredOption('-s, --symbol <coin>', 'coin')
      .requiredOption('--side <side>', 'buy | sell', side)
      .requiredOption('-q, --qty <size>', 'total size', positiveDecimal('qty'))
      .requiredOption('--minutes <n>', 'duration in minutes', integer('minutes'))
      .option('--reduce-only', 'only reduce a position')
      .option('--no-randomize', 'disable slice randomization'),
  ).action(
    action(async (opts) => {
      const info = await publicClient().resolveAsset(opts.symbol);
      const act = twapOrderAction({ asset: info.asset, isBuy: opts.side === 'buy', size: opts.qty, reduceOnly: opts.reduceOnly, minutes: opts.minutes, randomize: opts.randomize });
      return sendL1(opts, 'twap.create', act, actionOptions(opts));
    }),
  );

  withVault(
    writeCommand(twap, 'cancel', 'Cancel a running TWAP')
      .requiredOption('-s, --symbol <coin>', 'coin')
      .requiredOption('--twap-id <id>', 'TWAP id', integer('twap-id')),
  ).action(
    action(async (opts) => {
      const info = await publicClient().resolveAsset(opts.symbol);
      return sendL1(opts, 'twap.cancel', twapCancelAction(info.asset, opts.twapId), actionOptions(opts));
    }),
  );

  withUser(readCommand(twap, 'history', 'TWAP orders and their status')).action(
    action(async (opts) => {
      const c = publicClient();
      return c.twapHistory(readUser(c, opts));
    }),
  );

  withUser(readCommand(twap, 'fills', 'TWAP slice fills (recent 2000, or a range with --start)'))
    .option('--start <time>', 'start time', time('start'))
    .option('--end <time>', 'end time', time('end'))
    .action(
      action(async (opts) => {
        const c = publicClient();
        const user = readUser(c, opts);
        return opts.start !== undefined ? c.userTwapSliceFillsByTime({ startTime: opts.start, endTime: opts.end }, user) : c.userTwapSliceFills(user);
      }),
    );
}

export function registerOutcomeCommands(cmd: Command): void {
  const outcome = cmd.command('outcome').description('Outcome markets (HIP-4): metadata and share split / merge / negate. Trade with order create -s #<10*outcome+side>');

  readCommand(outcome, 'list', 'Outcome metadata (outcomes and questions)').action(action(async () => publicClient().outcomeMeta()));
  readCommand(outcome, 'templates', 'Outcome templates').action(action(async () => publicClient().outcomeTemplates()));
  readCommand(outcome, 'settled <outcome>', 'Settlement of an outcome').action(
    action(async (id: string) => publicClient().settledOutcome(integer('outcome')(id))),
  );
  readCommand(outcome, 'deployer-limits <venue>', 'Outcome deployer limits of a venue (HIP-4)').action(
    action(async (venue: string) => publicClient().outcomeDeployerLimits(venue)),
  );

  withExpiry(
    writeCommand(outcome, 'split', 'Split X quote tokens into X Yes and X No shares')
      .requiredOption('--outcome <id>', 'outcome id', integer('outcome'))
      .requiredOption('--amount <amount>', 'quote amount', positiveDecimal('amount')),
  ).action(action(async (opts) => sendL1(opts, 'outcome.split', userOutcomeAction({ splitOutcome: { outcome: opts.outcome, amount: opts.amount } }), { expiresAfter: opts.expiresAfter, vaultAddress: null })));

  withExpiry(
    writeCommand(outcome, 'merge', 'Merge X Yes and X No shares into X quote tokens')
      .requiredOption('--outcome <id>', 'outcome id', integer('outcome'))
      .option('--amount <amount>', 'shares (default: max)', positiveDecimal('amount')),
  ).action(
    action(async (opts) =>
      sendL1(opts, 'outcome.merge', userOutcomeAction({ mergeOutcome: { outcome: opts.outcome, amount: opts.amount ?? null } }), { expiresAfter: opts.expiresAfter, vaultAddress: null }),
    ),
  );

  withExpiry(
    writeCommand(outcome, 'merge-question', 'Merge X Yes shares of every outcome of a question into X quote tokens')
      .requiredOption('--question <id>', 'question id', integer('question'))
      .option('--amount <amount>', 'shares (default: max)', positiveDecimal('amount')),
  ).action(
    action(async (opts) =>
      sendL1(opts, 'outcome.merge-question', userOutcomeAction({ mergeQuestion: { question: opts.question, amount: opts.amount ?? null } }), {
        expiresAfter: opts.expiresAfter,
        vaultAddress: null,
      }),
    ),
  );

  withExpiry(
    writeCommand(outcome, 'negate', "Convert X No shares of an outcome into X Yes shares of the question's other outcomes")
      .requiredOption('--question <id>', 'question id', integer('question'))
      .requiredOption('--outcome <id>', 'outcome id', integer('outcome'))
      .requiredOption('--amount <amount>', 'shares', positiveDecimal('amount')),
  ).action(
    action(async (opts) =>
      sendL1(opts, 'outcome.negate', userOutcomeAction({ negateOutcome: { question: opts.question, outcome: opts.outcome, amount: opts.amount } }), {
        expiresAfter: opts.expiresAfter,
        vaultAddress: null,
      }),
    ),
  );
}
