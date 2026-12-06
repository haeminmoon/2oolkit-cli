import { activeProfile, resolveCredentials, type ResolvedCredentials } from './core/config';
import { ActionableError } from './core/errors';
import { findExchange } from './exchanges/registry';

/**
 * Credentials of one stored profile, for bots that use the library:
 *
 *   const okx = new OkxClient(loadCredentials('okx', 'corp'));        // or TOOLKIT_PROFILE=okx:corp and omit it
 *
 * Reads ~/.2oolkit (and the macOS Keychain or Windows data protection) on this machine only. The default profile also honours the env vars
 * (OKX_API_KEY, …); a named profile ignores them. Keys are the exchange's CredentialSpec keys.
 */
export function loadCredentials(exchange: string, profile?: string): ResolvedCredentials {
  const ex = findExchange(exchange);
  if (!ex) throw new ActionableError(`unknown exchange "${exchange}"`);
  return resolveCredentials(ex.id, ex.credentials, profile ?? activeProfile(ex.id));
}
