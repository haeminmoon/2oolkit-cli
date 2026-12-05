import { InvalidArgumentError, type Command } from 'commander';
import { action, confirmWrite, parseDecimal, parseList, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { isJson } from '../../../core/output';
import { BUILDER_KEY_PERMISSIONS } from '../constants';
import { scaleDecimal } from '../signing';
import { ID, page, privateClient, rangeFrom, subAccount, withRange, withSub } from './shared';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** `--permissions trade,internal-transfer` → "InternalTransfer&Trade" (documented names, documented order). */
export function builderPermissions(list: string[]): string {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
  const picked = new Set<string>();
  for (const item of list) {
    const match = BUILDER_KEY_PERMISSIONS.find((p) => norm(p) === norm(item));
    if (!match) throw new ActionableError(`unknown permission "${item}"`, `use ${BUILDER_KEY_PERMISSIONS.join(', ')}`);
    picked.add(match);
  }
  if (picked.size === 0) throw new ActionableError('--permissions needs at least one permission (usually Trade)');
  return BUILDER_KEY_PERMISSIONS.filter((p) => picked.has(p)).join('&');
}

function feeRate(v: string, name: string): string {
  const d = parseDecimal(v, name);
  try {
    if (scaleDecimal(d, 4, name) < 0n) throw new Error('negative');
  } catch {
    throw new InvalidArgumentError(`${name} must be a non-negative percentage with at most 4 decimals (0.1 = 0.1%)`);
  }
  return d;
}

export function registerAccount(cmd: Command): void {
  const account = cmd.command('account').description('Session, balances, margin, fee tier and builder settings (credentials required)');

  readCommand(account, 'session', 'Log in and show the session (account id, funding address, key sub account, expiry, signer)')
    .option('--refresh', 'force a new login')
    .action(
      action(async (opts) => {
        const client = privateClient();
        if (opts.refresh) await client.login();
        return client.getSessionInfo();
      }),
    );

  readCommand(account, 'logout', 'Forget the cached session cookie (local only)').action(
    action(async () => {
      await privateClient().logout();
      return { status: 'session cleared' };
    }),
  );

  withSub(readCommand(account, 'summary', 'Trading account summary: equity, margin, balances, positions')).action(
    action(async (opts) => privateClient().getSubAccountSummary({ subAccountId: opts.subAccount })),
  );

  withSub(readCommand(account, 'spot', 'Spot wallet of a trading account')).action(
    action(async (opts) => privateClient().getSpotAccountSummary({ subAccountId: opts.subAccount })),
  );

  readCommand(account, 'funding', 'Funding (main) account: equity, balances, fee tier').action(
    action(async () => privateClient().getFundingAccountSummary()),
  );

  readCommand(account, 'aggregated', 'Main account + all sub accounts').action(action(async () => privateClient().getAggregatedAccountSummary()));

  readCommand(account, 'fees', 'Fee tier (maker/taker fees, borrow configs) from the funding account summary').action(
    action(async () => {
      const res = await privateClient().getFundingAccountSummary();
      return res?.tier ?? res;
    }),
  );

  withSub(readCommand(account, 'collateral', 'Collateral preference per currency (multi-asset mode)')).action(
    action(async (opts) => privateClient().getCollateralPreference({ subAccountId: opts.subAccount })),
  );

  withSub(withRange(readCommand(account, 'interest-payments', 'Hourly interest payments, multi-asset mode (paginated)')))
    .option('--currency <list>', 'currency filter, comma separated', parseList)
    .action(
      action(async (opts) =>
        page(await privateClient().getInterestPaymentHistory({ currency: opts.currency, ...rangeFrom(opts), subAccountId: opts.subAccount }), opts),
      ),
    );

  withSub(writeCommand(account, 'derisk-ratio <ratio>', 'Set the derisk-margin / maintenance-margin ratio (signed)')).action(
    action(async (ratio: string, opts) => {
      const r = parseDecimal(ratio, 'ratio');
      const req = { sub_account_id: subAccount(opts), ratio: r };
      if (!confirmWrite(opts, { exchange: ID, action: 'account.derisk-ratio', request: req })) return;
      return privateClient().setDeriskMmRatio({ ratio: r, subAccountId: req.sub_account_id });
    }),
  );

  readCommand(account, 'builders', 'Authorized builders and their max fee rates').action(
    action(async (opts) => {
      const res = await privateClient().getAuthorizedBuilders();
      return isJson(opts) ? res : (res?.results ?? res);
    }),
  );

  withRange(readCommand(account, 'builder-fills', 'Fills you earned builder fees on (builders only; paginated)')).action(
    action(async (opts) => page(await privateClient().getBuilderFillHistory(rangeFrom(opts)), opts)),
  );

  writeCommand(
    account,
    'authorize-builder',
    'Authorize a builder and its max fee rates (edge; AuthorizeBuilder, or AddAccountSignerWithBuilder with --api-key-signer)',
  )
    .requiredOption('--builder <address>', 'builder main account id')
    .requiredOption('--max-futures-fee <percent>', 'max futures (incl. perps) fee in percent, ≤ 4 decimals (0.1 = 0.1%)', (v) => feeRate(v, 'max-futures-fee'))
    .requiredOption('--max-spot-fee <percent>', 'max spot fee in percent, ≤ 4 decimals', (v) => feeRate(v, 'max-spot-fee'))
    .option('--main-account <address>', 'main account id (default: from the session)')
    .option('--api-key-signer <address>', 'also create an API key on your main account for this new builder signer address')
    .option('--permissions <list>', `API key permissions: ${BUILDER_KEY_PERMISSIONS.join(', ')} (with --api-key-signer)`, parseList)
    .option('--label <label>', 'API key label (required with --api-key-signer)')
    .action(
      action(async (opts) => {
        if (!ADDRESS.test(opts.builder)) throw new ActionableError('--builder must be an address');
        if (opts.mainAccount && !ADDRESS.test(opts.mainAccount)) throw new ActionableError('--main-account must be an address');
        const withKey = !!opts.apiKeySigner || !!opts.permissions || !!opts.label;
        let permissions: string | undefined;
        if (withKey) {
          if (!opts.apiKeySigner || !ADDRESS.test(opts.apiKeySigner)) throw new ActionableError('--api-key-signer must be an address (a key pair you generated, not yet a GRVT signer)');
          if (!opts.label) throw new ActionableError('--label is required with --api-key-signer');
          permissions = builderPermissions(opts.permissions ?? ['Trade']);
        }
        const req = {
          main_account_id: opts.mainAccount?.toLowerCase() ?? '(session main account)',
          builder_account_id: opts.builder.toLowerCase(),
          max_futures_fee_rate: opts.maxFuturesFee,
          max_spot_fee_rate: opts.maxSpotFee,
          ...(withKey ? { builder_api_key_signer: opts.apiKeySigner.toLowerCase(), builder_api_key_permissions: permissions, builder_api_key_label: opts.label } : {}),
        };
        const note = withKey
          ? 'signs AddAccountSignerWithBuilder with an admin wallet of the main account (apiSecret); the response holds the new API key once — store it'
          : 'signs AuthorizeBuilder with an admin wallet of the main account (apiSecret)';
        if (!confirmWrite(opts, { exchange: ID, action: 'account.authorize-builder', request: req, note })) return;
        return privateClient().authorizeBuilder({
          builderAccountId: opts.builder,
          maxFuturesFeeRate: opts.maxFuturesFee,
          maxSpotFeeRate: opts.maxSpotFee,
          mainAccountId: opts.mainAccount,
          apiKeySigner: withKey ? opts.apiKeySigner : undefined,
          apiKeyPermissions: permissions,
          apiKeyLabel: withKey ? opts.label : undefined,
        });
      }),
    );
}
