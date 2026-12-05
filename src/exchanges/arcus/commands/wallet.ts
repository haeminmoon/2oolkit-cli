import type { Command } from 'commander';
import Decimal from 'decimal.js';
import { action, confirmWrite, oneOf, parseDecimal, parseInteger, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { ARCUS_BRIDGE_VAULT, ARCUS_CHAIN_ID } from '../constants';
import { validateQuantums } from '../signing';
import type { SettleLoanParams, TransferParams, WithdrawParams } from '../types';
import { envFromSettings, ID, makeClient, parseAccountIndex, publicClient, withWriteAccount } from './shared';

/** 1 USDG = 1e9 quote quantums. */
export const QUOTE_QUANTUMS_PER_USD = '1000000000';

/** USD decimal → quote quantums string (must be exact). */
export function usdToQuantums(usd: string): string {
  const q = new Decimal(usd).times(QUOTE_QUANTUMS_PER_USD);
  if (!q.isInteger() || q.lte(0)) throw new ActionableError(`amount ${usd} must be a positive USD amount with at most 9 decimals`);
  return q.toFixed(0);
}

/** Asset units → the asset's base quantums (amount ÷ stepSize, exact). */
export function unitsToQuantums(amount: string, stepSize: string): string {
  const q = new Decimal(amount).div(stepSize);
  if (!q.isInteger() || q.lte(0)) throw new ActionableError(`amount ${amount} must be a positive multiple of the asset step ${stepSize}`);
  return q.toFixed(0);
}

function amountFlags(cmd: Command, unit: string): Command {
  return cmd
    .option('--amount <amount>', `amount in ${unit}`, (v) => parseDecimal(v, 'amount'))
    .option('--quantums <n>', 'raw integer quantums (overrides --amount)', (v) => validateQuantums(v, 'quantums'));
}

const authOption = (cmd: Command, apiKeyNote: string) =>
  cmd.option('--auth <mode>', `wallet (EIP-712, default) | api-key (${apiKeyNote})`, oneOf(['wallet', 'api-key'] as const, 'auth'), 'wallet');

export function registerWalletCommands(cmd: Command): void {
  const wallet = cmd.command('wallet').description('Withdrawals, internal transfers, loan settlement and deposit info');

  withWriteAccount(
    authOption(
      amountFlags(writeCommand(wallet, 'withdraw', 'Withdraw USDG (or a spot collateral asset) to the account owner’s own address'), 'USD (USDG) or asset units with --spot-asset')
        .option('--spot-asset <id>', 'withdraw this spot collateral asset (see `market spot-assets`) instead of USDG', (v) => parseInteger(v, 'spot-asset'))
        .option('--nonce <nonce>', 'single-use nonce (default: current time in ns)'),
      'Ed25519 WithdrawV1 — needs an operator-granted withdraw permission',
    ),
  ).action(
    action(async (opts) => {
      let amount: string | undefined = opts.quantums;
      if (!amount) {
        if (!opts.amount) throw new ActionableError('pass --amount or --quantums');
        if (opts.spotAsset) {
          const res = (await publicClient().getSpotAssets(opts.spotAsset)) as { spotAssets?: Array<{ spotAssetId: number; stepSize: string }> };
          const asset = res.spotAssets?.find((a) => a.spotAssetId === opts.spotAsset) ?? res.spotAssets?.[0];
          if (!asset) throw new ActionableError(`unknown spot asset ${opts.spotAsset}`);
          amount = unitsToQuantums(opts.amount, asset.stepSize);
        } else {
          amount = usdToQuantums(opts.amount);
        }
      }
      const params: WithdrawParams = { amount, spotAssetId: opts.spotAsset, accountIndex: opts.accountIndex, nonce: opts.nonce, auth: opts.auth === 'api-key' ? 'apiKey' : 'wallet' };
      const note = opts.spotAsset ? `spot asset ${opts.spotAsset}: ${amount} base quantums` : `${new Decimal(amount).div(QUOTE_QUANTUMS_PER_USD).toFixed()} USDG (${amount} quote quantums)`;
      if (!confirmWrite(opts, { exchange: ID, action: 'wallet.withdraw', request: params, note })) return;
      return makeClient(opts).withdraw(params);
    }),
  );

  authOption(
    amountFlags(writeCommand(wallet, 'transfer', 'Move USDG collateral between two subaccounts of the same wallet'), 'USD')
      .requiredOption('--from <index>', 'source subaccount 0-9', parseAccountIndex)
      .requiredOption('--to <index>', 'destination subaccount 0-9', parseAccountIndex)
      .option('--nonce <nonce>', 'single-use nonce (default: current time in ns)'),
    'Ed25519 TransferV1 with the trading key',
  ).action(
    action(async (opts) => {
      const amount = opts.quantums ?? (opts.amount ? usdToQuantums(opts.amount) : undefined);
      if (!amount) throw new ActionableError('pass --amount or --quantums');
      const params: TransferParams = { fromAccountIndex: opts.from, toAccountIndex: opts.to, amount, nonce: opts.nonce, auth: opts.auth === 'api-key' ? 'apiKey' : 'wallet' };
      if (!confirmWrite(opts, { exchange: ID, action: 'wallet.transfer', request: params, note: `${new Decimal(amount).div(QUOTE_QUANTUMS_PER_USD).toFixed()} USDG` })) return;
      return makeClient({ accountIndex: opts.from }).transfer(params);
    }),
  );

  withWriteAccount(
    writeCommand(wallet, 'settle-loan', 'Sell spot collateral to the exchange to repay the USDG loan (bounded by --max-qty / --min-price)')
      .requiredOption('--spot-asset <id>', 'spot collateral asset id (see `market spot-assets`)', (v) => parseInteger(v, 'spot-asset'))
      .requiredOption('--max-qty <qty>', 'most asset units to sell (overshoot is capped at the debt)', (v) => parseDecimal(v, 'max-qty'))
      .requiredOption('--min-price <price>', 'lowest acceptable USD price per unit', (v) => parseDecimal(v, 'min-price')),
  ).action(
    action(async (opts) => {
      const params: SettleLoanParams = { spotAssetId: opts.spotAsset, maxQuantity: opts.maxQty, minPrice: opts.minPrice, accountIndex: opts.accountIndex };
      if (!confirmWrite(opts, { exchange: ID, action: 'wallet.settleLoan', request: params })) return;
      return makeClient(opts).settleLoan(params);
    }),
  );

  readCommand(wallet, 'deposit-info', 'On-chain deposit parameters: chain id, BridgeVault and collateral token contracts (read before every deposit)').action(
    action(async () => {
      const env = envFromSettings();
      const assets = (await publicClient().getSpotAssets()) as { spotAssets?: Array<Record<string, unknown>> };
      return {
        env,
        chainId: ARCUS_CHAIN_ID[env],
        bridgeVault: ARCUS_BRIDGE_VAULT[env],
        usdg: 'deposit USDG through the Arcus app (no documented on-chain USDG path on mainnet)',
        tokens: (assets.spotAssets ?? []).map((a) => ({ spotAssetId: a.spotAssetId, asset: a.spotAssetDisplayName, contractId: a.contractId, enabled: a.enabled, stepSize: a.stepSize })),
        docs: 'https://docs.arcus.xyz/guides/deposit-onchain',
      };
    }),
  );
}
