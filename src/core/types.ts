import type { Command } from 'commander';

export type MarketKind = 'spot' | 'perp' | 'futures' | 'options' | 'stock';

/** One credential/setting an exchange reads from `2oolkit config` or the environment. */
export interface CredentialSpec {
  /** Key in ~/.2oolkit/config.json under the exchange id, e.g. `apiKey`. camelCase. */
  key: string;
  /** Environment variable that overrides the stored value, e.g. `UPBIT_ACCESS_KEY`. */
  env: string;
  description: string;
  /** Masked in `config list` / `config get`. */
  secret?: boolean;
  /** Needed for private (account/order) commands. Public market data never requires credentials. */
  required?: boolean;
  /** Value used when neither config nor env provides one (non-secret settings such as `env`). */
  default?: string;
  /**
   * The setting is an address that requests are sent to — requests that carry the account's key, signature and
   * sometimes a secret. `hosts` are the names it may point at (a name itself or any subdomain of it); `'any'` is for
   * an address the user chooses that receives no credential of the exchange (a public RPC node). It must be https
   * or wss either way. See `checkEndpoint` in core/config.ts.
   */
  endpoint?: { hosts: string[] | 'any' };
}

/** What every exchange folder exports as `exchange` from its index.ts. */
export interface ExchangeModule {
  /** CLI command name and config section, lowercase, e.g. `upbit`. */
  id: string;
  /** Display name, e.g. `Upbit`. */
  name: string;
  description: string;
  kinds: MarketKind[];
  /** Official API documentation URLs the implementation follows. */
  docs: string[];
  credentials: CredentialSpec[];
  /**
   * The environment the requests of an account go to ("mainnet", "testnet", "demo", …), from its settings and the
   * options given on `2oolkit <id>`. It is shown in every write preview, so that an order meant for a test
   * environment is seen to be one before it is sent. Throws when the settings name no environment this exchange
   * has; exchanges with a single environment leave it out.
   */
  environment?(settings: Record<string, string | undefined>, options: Record<string, unknown>): string;
  /** Attach the exchange's command groups to `2oolkit <id>`. */
  register(cmd: Command): void;
}

/**
 * EIP-712 shapes, structurally identical to ethers' `TypedDataField` / `TypedDataDomain`. Declared here so the
 * published type declarations do not depend on ethers (ethers is bundled into dist, not installed).
 */
export interface TypedDataField {
  name: string;
  type: string;
}
export interface TypedDataDomain {
  name?: null | string;
  version?: null | string;
  chainId?: null | bigint | number | string;
  verifyingContract?: null | string;
  salt?: null | string | Uint8Array;
}
