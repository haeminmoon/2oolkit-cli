import type { Command } from 'commander';
import { action, confirmWrite, oneOf, parseDecimal, parseTime, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { buildVaultBurnRequest, buildVaultInvestRequest, buildVaultRedeemRequest } from '../builders';
import type { GrvtClient } from '../client';
import { DEFAULT_SIGNATURE_TTL_MS, WALLET_TYPES, type GrvtWalletType } from '../constants';
import { ID, privateClient } from './shared';

/**
 * Strategies (the API calls them vaults; docs: Strategies, reference/rpc/vault_*). Investing and redeeming sign
 * VaultInvestV3 / VaultRedeemV3 over the session's main account; managers can also read the queue and burn shares.
 */

const wrap = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (err) {
    throw new ActionableError((err as Error).message);
  }
};

/** Highest accepted rate now (vault_conversion_rate), floored to 9 decimals by the server. */
async function conversionRate(client: GrvtClient, from: string, to: string, amount?: string): Promise<string> {
  const res = await client.getVaultConversionRate({ fromCurrency: from, toCurrency: to, fromNumTokens: amount });
  const rate = res?.exchange_rate ?? res?.result?.exchange_rate;
  if (!rate) throw new ActionableError('vault_conversion_rate returned no exchange_rate', 'pass --rate');
  return String(rate);
}

export function registerVault(cmd: Command): void {
  const vault = cmd.command('vault').description('Strategies (vaults): invest, redeem, holdings; manager queue and burns (credentials required)');

  readCommand(vault, 'summary', 'Your investment summary (shares, entry price, pending redemption) for one vault or all')
    .option('--vault-id <id>', 'vault id (default: all your vaults)')
    .action(action(async (opts) => privateClient().getVaultInvestorSummary({ vaultId: opts.vaultId })));

  readCommand(vault, 'conversion-rate', 'Highest exchange rate accepted now for a converting invest / redeem')
    .requiredOption('--from <currency>', 'currency converted from')
    .requiredOption('--to <currency>', 'currency converted into')
    .option('--amount <n>', 'amount of --from to estimate', (v) => parseDecimal(v, 'amount'))
    .action(action(async (opts) => privateClient().getVaultConversionRate({ fromCurrency: opts.from, toCurrency: opts.to, fromNumTokens: opts.amount })));

  writeCommand(vault, 'invest', 'Invest in a vault from the funding account or a sub account (VaultInvestV3, signed)')
    .requiredOption('--vault-id <id>', 'vault id')
    .requiredOption('--amount <n>', 'amount debited, in --currency', (v) => parseDecimal(v, 'amount'))
    .requiredOption('--currency <c>', 'currency debited, e.g. USDT')
    .option('--to-currency <c>', "the vault's investment currency (default: --currency; converts when different)")
    .option('--rate <rate>', 'exchange rate to sign when converting (default: vault_conversion_rate now)', (v) => parseDecimal(v, 'rate'))
    .option('--from-sub <id>', 'sub account to invest from (default 0 = funding account)', '0')
    .option('--from-wallet <type>', 'FUNDING (funding account) | SPOT | FUTURES (sub account)', (v) => oneOf(WALLET_TYPES, 'wallet type')(v.toUpperCase()))
    .action(
      action(async (opts) => {
        const currency = String(opts.currency).toUpperCase();
        const to = String(opts.toCurrency ?? currency).toUpperCase();
        const converting = to !== currency;
        const client = converting && !opts.rate ? privateClient() : undefined;
        // vault_conversion_rate is a read (contract.json access: read); it only fills the rate to sign.
        const rate = converting ? (opts.rate ?? (await conversionRate(client!, currency, to, opts.amount))) : undefined;
        const req = wrap(() =>
          buildVaultInvestRequest(
            {
              vaultId: opts.vaultId,
              amount: opts.amount,
              currency,
              toCurrency: to,
              exchangeRate: rate,
              fromSubAccountId: opts.fromSub,
              fromWalletType: opts.fromWallet as GrvtWalletType | undefined,
            },
            { ttlMs: DEFAULT_SIGNATURE_TTL_MS },
          ),
        );
        const note = `${req.from_num_tokens} ${req.from_currency} from ${req.from_sub_account_id === '0' ? 'the funding account' : `sub ${req.from_sub_account_id} (${req.from_wallet_type})`} into vault ${req.vault_id}${converting ? ` at ${req.exchange_rate} ${to}/${currency}` : ''}; signs VaultInvestV3 over the session's main account`;
        if (!confirmWrite(opts, { exchange: ID, action: 'vault.invest', request: req, note })) return;
        return (client ?? privateClient()).vaultInvest(req);
      }),
    );

  writeCommand(vault, 'redeem', 'Request a redemption of vault shares (joins the redemption queue; VaultRedeemV3, signed)')
    .requiredOption('--vault-id <id>', 'vault id')
    .requiredOption('--shares <n>', 'number of shares (LP tokens, ≤ 6 decimals)', (v) => parseDecimal(v, 'shares'))
    .requiredOption('--currency <c>', "the vault's investment currency (what the vault pays)")
    .option('--to-currency <c>', 'currency paid into the funding account (default: --currency; converts when different)')
    .option('--rate <rate>', 'exchange rate to sign when converting (default: vault_conversion_rate now)', (v) => parseDecimal(v, 'rate'))
    .action(
      action(async (opts) => {
        const currency = String(opts.currency).toUpperCase();
        const to = String(opts.toCurrency ?? currency).toUpperCase();
        const converting = to !== currency;
        const client = converting && !opts.rate ? privateClient() : undefined;
        const rate = converting ? (opts.rate ?? (await conversionRate(client!, currency, to))) : undefined;
        const req = wrap(() =>
          buildVaultRedeemRequest({ vaultId: opts.vaultId, shares: opts.shares, currency, toCurrency: to, exchangeRate: rate }, { ttlMs: DEFAULT_SIGNATURE_TTL_MS }),
        );
        const note = `redeem ${req.num_tokens} shares of vault ${req.vault_id}, paid in ${to} at the share price of the payout${converting ? ` (rate ${req.exchange_rate})` : ''}`;
        if (!confirmWrite(opts, { exchange: ID, action: 'vault.redeem', request: req, note })) return;
        return (client ?? privateClient()).vaultRedeem(req);
      }),
    );

  writeCommand(vault, 'redeem-cancel', 'Cancel your pending redemption from a vault')
    .requiredOption('--vault-id <id>', 'vault id')
    .action(
      action(async (opts) => {
        const req = { vault_id: String(opts.vaultId) };
        if (!/^\d+$/.test(req.vault_id)) throw new ActionableError('--vault-id must be a number');
        if (!confirmWrite(opts, { exchange: ID, action: 'vault.redeem-cancel', request: req })) return;
        return privateClient().vaultRedeemCancel({ vaultId: req.vault_id });
      }),
    );

  readCommand(vault, 'investor-history', 'Investor history of a vault you manage (managers only; others get 1001)')
    .requiredOption('--vault-id <id>', 'vault id')
    .option('--own', 'only your own investments')
    .option('--start <time>', 'start time (epoch ms/s or ISO date)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'end time (epoch ms/s or ISO date)', (v) => parseTime(v, 'end'))
    .action(
      action(async (opts) =>
        privateClient().getVaultManagerInvestorHistory({ vaultId: opts.vaultId, onlyOwnInvestments: !!opts.own, startTime: opts.start, endTime: opts.end }),
      ),
    );

  readCommand(vault, 'redemption-queue', 'Redemption queue of a vault you manage, highest priority first (managers only)')
    .requiredOption('--vault-id <id>', 'vault id')
    .action(action(async (opts) => privateClient().getVaultRedemptionQueue({ vaultId: opts.vaultId })));

  writeCommand(vault, 'burn', "Burn your own shares of a vault you manage (raises the share price; VaultBurnLpToken, signed)")
    .requiredOption('--vault-id <id>', 'vault id')
    .requiredOption('--shares <n>', 'number of shares (≤ 6 decimals)', (v) => parseDecimal(v, 'shares'))
    .requiredOption('--currency <c>', "the vault's quote currency (not signed)")
    .action(
      action(async (opts) => {
        const req = wrap(() => buildVaultBurnRequest({ vaultId: opts.vaultId, shares: opts.shares, currency: opts.currency }, { ttlMs: DEFAULT_SIGNATURE_TTL_MS }));
        if (!confirmWrite(opts, { exchange: ID, action: 'vault.burn', request: req, note: 'irreversible; signs VaultBurnLpToken over the session main account' })) return;
        return privateClient().vaultBurnTokens(req);
      }),
    );
}
