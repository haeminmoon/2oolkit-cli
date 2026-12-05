import type { Command } from 'commander';
import { action, confirmWrite, readCommand, withOutput, writeCommand } from '../../../core/cli';
import { maskSecret, resolveCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { TossClient } from '../client';
import { TOSS_CREDENTIALS } from '../credentials';
import { FileTokenStore, type TossToken } from '../token';
import { ID, run, tokenCachePath, tossClient, view } from './shared';

function describeToken(t: TossToken | undefined, now = Date.now()) {
  if (!t) return { cached: false, cachePath: tokenCachePath() };
  return {
    cached: true,
    clientId: maskSecret(t.clientId),
    tokenType: t.tokenType,
    issuedAt: new Date(t.issuedAt).toISOString(),
    expiresAt: new Date(t.expiresAt).toISOString(),
    expiresInSec: Math.max(0, Math.round((t.expiresAt - now) / 1000)),
    valid: t.expiresAt > now,
    cachePath: tokenCachePath(),
  };
}

export function registerAuth(cmd: Command): void {
  const auth = cmd
    .command('auth')
    .description('OAuth2 token cache (Toss keeps ONE valid token per client_id; issuing a new one revokes the old)');

  readCommand(auth, 'status', 'Cached token for the configured client_id (no network)')
    .action(
      action(async () => {
        const clientId = resolveCredentials(ID, TOSS_CREDENTIALS).clientId;
        if (!clientId) throw new ActionableError('toss: clientId is not configured', '2oolkit config set toss clientId');
        return describeToken(new FileTokenStore(tokenCachePath()).load(clientId));
      }),
    );

  readCommand(auth, 'jwks', 'Public keys that sign access tokens (GET /oauth2/jwks; no credentials needed)')
    .action(
      run(async (opts) => {
        const jwks = await new TossClient({}, { baseUrl: resolveCredentials(ID, TOSS_CREDENTIALS).baseUrl }).getJwks();
        return view(opts, jwks, (j) => j.keys.map((k) => ({ kid: k.kid, kty: k.kty, alg: k.alg ?? '', use: k.use ?? '', modulusBits: modulusBits(k.n) })));
      }),
    );

  readCommand(auth, 'token', 'Print a valid bearer token (cached, or issued when none) — treat the output as a secret')
    .action(
      run(async () => {
        const client = tossClient();
        const accessToken = await client.tokens.getToken();
        return { accessToken, ...describeToken(await client.tokenManager?.peek()) };
      }),
    );

  writeCommand(auth, 'refresh', 'Force-issue a new token (revokes the current one everywhere it is used)')
    .action(
      run(async (opts) => {
        const request = { method: 'POST', path: '/oauth2/token', form: { grant_type: 'client_credentials', client_id: '<clientId>', client_secret: '<clientSecret>' } };
        const note = 'a new token immediately revokes the previous one, including in other processes or bots using this client_id';
        if (!confirmWrite(opts, { exchange: ID, action: 'auth.refresh', request, note })) return;
        const client = tossClient();
        const current = await client.tokenManager!.peek();
        await client.tokenManager!.refresh(current?.accessToken);
        return describeToken(await client.tokenManager!.peek());
      }),
    );

  withOutput(auth.command('clear').description('Delete the cached token (local only; the next call issues a new one)'))
    .option('--all-clients', 'delete the whole cache file instead of only the configured client_id')
    .action(
      action(async (opts) => {
        const store = new FileTokenStore(tokenCachePath());
        const clientId = resolveCredentials(ID, TOSS_CREDENTIALS).clientId;
        if (opts.allClients || !clientId) store.clear();
        else store.clear(clientId);
        return { cleared: true, cachePath: tokenCachePath() };
      }),
    );
}

/** Size of a base64url RSA modulus in bits (table view only). */
export function modulusBits(n: string): number {
  const bytes = Buffer.from(n, 'base64url');
  let i = 0;
  while (i < bytes.length && bytes[i] === 0) i++;
  if (i === bytes.length) return 0;
  return (bytes.length - i - 1) * 8 + (32 - Math.clz32(bytes[i]));
}
