import { Command } from 'commander';
import { action, confirmWrite, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import * as R from '../requests';
import { generateKeypair } from '../signing';
import { ID, mainKeyClient, parseAddress, parseBool, signingClient } from './context';
import { sendMainKeySpec, sendSpec } from './order';

export function registerKeyCommands(cmd: Command): void {
  const agent = cmd
    .command('agent')
    .description('API agent wallets: keys that trade on behalf of the account without its private key');

  writeCommand(agent, 'bind', 'Bind an agent wallet (signed by the account key)')
    .option('--agent-wallet <address>', 'public key of an existing agent keypair', parseAddress('agent-wallet'))
    .option('--generate', 'generate a new agent keypair (its secret key is printed once)')
    .action(
      action(async (o) => {
        if (!!o.agentWallet === !!o.generate) throw new ActionableError('pass --agent-wallet <address> or --generate');
        mainKeyClient(); // the account key signs the binding: fail before the preview when it is missing
        const preview = R.bindAgentWalletRequest(o.generate ? '(new keypair generated on --yes)' : o.agentWallet);
        if (!confirmWrite(o, { exchange: ID, action: 'agent.bind', request: preview, note: 'signed by the account key' })) return;
        const generated = o.generate ? generateKeypair() : undefined;
        const spec = R.bindAgentWalletRequest(o.agentWallet ?? generated!.publicKey);
        const result = await sendMainKeySpec(spec);
        if (!generated) return result;
        return {
          result,
          agent_wallet: generated.publicKey,
          agent_private_key: generated.privateKey,
          next: `2oolkit config set ${ID} agentPrivateKey`,
          warning: 'store this secret key now; it is not saved anywhere',
        };
      }),
    );

  readCommand(agent, 'list', 'Bound agent wallets (signed request)').action(action(async () => signingClient().listAgentWallets()));

  writeCommand(agent, 'revoke <agentWallet>', 'Revoke one agent wallet').action(
    action(async (agentWallet: string, o) => {
      const spec = R.revokeAgentWalletRequest(parseAddress('agentWallet')(agentWallet));
      if (!confirmWrite(o, { exchange: ID, action: 'agent.revoke', request: spec })) return;
      return sendMainKeySpec(spec);
    }),
  );

  writeCommand(agent, 'revoke-all', 'Revoke every agent wallet').action(
    action(async (o) => {
      const spec = R.revokeAllAgentWalletsRequest();
      if (!confirmWrite(o, { exchange: ID, action: 'agent.revoke-all', request: spec })) return;
      return sendSpec(spec);
    }),
  );

  readCommand(agent, 'ip-list <agentWallet>', 'IP whitelist of an agent wallet (signed request)').action(
    action(async (agentWallet: string) => signingClient().listAgentIpWhitelist(parseAddress('agentWallet')(agentWallet))),
  );

  writeCommand(agent, 'ip-add <agentWallet> <ip>', 'Allow an IP for an agent wallet').action(
    action(async (agentWallet: string, ip: string, o) => {
      const spec = R.addAgentWhitelistedIpRequest(parseAddress('agentWallet')(agentWallet), ip);
      if (!confirmWrite(o, { exchange: ID, action: 'agent.ip-add', request: spec })) return;
      return sendMainKeySpec(spec);
    }),
  );

  writeCommand(agent, 'ip-remove <agentWallet> <ip>', 'Remove an IP from an agent wallet whitelist').action(
    action(async (agentWallet: string, ip: string, o) => {
      const spec = R.removeAgentWhitelistedIpRequest(parseAddress('agentWallet')(agentWallet), ip);
      if (!confirmWrite(o, { exchange: ID, action: 'agent.ip-remove', request: spec })) return;
      return sendMainKeySpec(spec);
    }),
  );

  writeCommand(agent, 'ip-whitelist <agentWallet> <enabled>', 'Turn IP whitelist enforcement on (true) or off (false)').action(
    action(async (agentWallet: string, enabled: string, o) => {
      const spec = R.setAgentIpWhitelistEnabledRequest(parseAddress('agentWallet')(agentWallet), parseBool(enabled, 'enabled'));
      if (!confirmWrite(o, { exchange: ID, action: 'agent.ip-whitelist', request: spec })) return;
      return sendMainKeySpec(spec);
    }),
  );

  const apikey = cmd.command('apikey').description('API config keys (PF-API-KEY header: higher rate limits; max 5 per account)');

  readCommand(apikey, 'list', 'API config keys (signed request)').action(action(async () => signingClient().listApiKeys()));

  writeCommand(apikey, 'create', 'Create an API config key').action(
    action(async (o) => {
      const spec = R.createApiKeyRequest();
      if (!confirmWrite(o, { exchange: ID, action: 'apikey.create', request: spec, note: `then: 2oolkit config set ${ID} apiKey` })) return;
      return sendSpec(spec);
    }),
  );

  writeCommand(apikey, 'revoke <apiKey>', 'Revoke an API config key').action(
    action(async (apiKey: string, o) => {
      const spec = R.revokeApiKeyRequest(apiKey);
      if (!confirmWrite(o, { exchange: ID, action: 'apikey.revoke', request: spec })) return;
      return sendSpec(spec);
    }),
  );
}
