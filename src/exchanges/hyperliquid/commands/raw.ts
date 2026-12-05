import type { Command } from 'commander';
import { action, confirmWrite, parseJson, withWrite } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { isUserSignedAction } from '../signing';
import { actionOptions, ID, preview, publicClient, tradeClient, withVault } from './shared';

/**
 * raw POST /info --params '{"type":"delegations","user":"0x…"}'            public read (no signature)
 * raw POST /exchange --params '{"type":"noop"}' --private                   signed: L1 or user-signed by action type
 * raw POST /exchange --params '{"action":…,"nonce":…,"signature":…}'         pre-signed body, sent as-is
 */
export function registerRawCommand(cmd: Command): void {
  withVault(
    withWrite(
      cmd
        .command('raw <method> <path>')
        .description('Call any documented endpoint: POST /info (read) or POST /exchange (signed with --private; dry run unless --yes)'),
    )
      .option('--params <json>', 'info request body, action object (--private) or a pre-signed exchange body', (v) => parseJson(v, 'params'))
      .option('--private', 'sign the --params action with the configured key'),
  ).action(
    action(async (method: string, path: string, opts) => {
      if (method.toUpperCase() !== 'POST') throw new ActionableError('Hyperliquid only uses POST (/info, /exchange)');
      const params = (opts.params ?? {}) as Record<string, unknown>;
      const p = path.replace(/\/+$/, '');
      if (p === '/info' || p === 'info') {
        if (typeof params.type !== 'string') throw new ActionableError('info requests need a "type"');
        return publicClient().info(params);
      }
      if (p !== '/exchange' && p !== 'exchange') throw new ActionableError('path must be /info or /exchange');
      if (!opts.private) {
        if (!params.action || !params.signature || params.nonce === undefined) {
          throw new ActionableError('without --private, --params must be a full signed body {action, nonce, signature, …}', 'add --private to sign an action');
        }
        if (!confirmWrite(opts, { exchange: ID, action: 'raw.exchange', request: params })) return;
        return publicClient().postExchange(params);
      }
      if (typeof params.type !== 'string') throw new ActionableError('the action needs a "type"');
      const userSigned = isUserSignedAction(params.type);
      let act = params;
      if (userSigned && (params.signatureChainId === undefined || params.hyperliquidChain === undefined || (params.nonce === undefined && params.time === undefined))) {
        const { type, ...fields } = params;
        act = publicClient().buildUserSignedAction(type as string, fields);
      }
      const ao = actionOptions(opts);
      const note = userSigned ? 'user-signed (EIP-712) action' : 'L1 action — keys must be in the server’s field order';
      if (!confirmWrite(opts, { exchange: ID, action: 'raw.exchange', request: userSigned ? { action: act } : preview(act, ao), note })) return;
      const client = tradeClient();
      return userSigned ? client.postUserSigned(act) : client.postL1(act, ao);
    }),
  );
}
