import { randomInt } from 'crypto';
import { Signature as EthSignature, Wallet } from 'ethers';
import { hexPrivateKey } from '../../core/keys';
import type { TypedDataField } from '../../core/types';
import {
  BUILDER_FEE_DECIMALS,
  EIP712_DOMAIN_NAME,
  EIP712_DOMAIN_VERSION,
  EXCHANGE_RATE_DECIMALS,
  LEVERAGE_DECIMALS,
  LP_TOKEN_DECIMALS,
  POSITION_MARGIN_TYPE_CODE,
  PRICE_DECIMALS,
  TIME_IN_FORCE_CODE,
  WALLET_TYPE_CODE,
  type GrvtPositionMarginType,
  type GrvtWalletType,
} from './constants';
import type {
  GrvtAddPositionMarginRequest,
  GrvtAuthorizeBuilderRequest,
  GrvtOrder,
  GrvtSetDeriskRatioRequest,
  GrvtSetPositionConfigRequest,
  GrvtSignature,
  GrvtTransferRequest,
  GrvtVaultBurnRequest,
  GrvtVaultInvestRequest,
  GrvtVaultRedeemRequest,
  GrvtWalletLoginRequest,
  GrvtWithdrawalRequest,
} from './types';

/**
 * GRVT EIP-712 signing (ethers v6, no SDK).
 *
 * Domain: { name: "GRVT Exchange", version: "0", chainId } — 325 prod, 326 testnet (no verifyingContract).
 * Types and wire → message mappings follow contract.json `signed` (developers.grvt.io; the same file ships in
 * gravity-technologies/grvt-sdk-typescript) and are checked against the official server-generated signing.json
 * vectors in __tests__. AuthorizeBuilder / AddAccountSignerWithBuilder come from the Builders guide (not in contract.json).
 *
 * Decimal fields are scaled exactly (string arithmetic) and over-precise values are rejected, never rounded.
 */

export interface InstrumentMeta {
  instrument: string;
  instrument_hash: string;
  base_decimals: number;
  quote_decimals?: number;
  /** Limits for the pre-send order checks (get_instrument); optional for signing. */
  tick_size?: string;
  min_size?: string;
  min_notional?: string;
}

export interface CurrencyMeta {
  id: number;
  symbol: string;
  balance_decimals: number;
}

export interface TypedPayload {
  primaryType: string;
  types: Record<string, TypedDataField[]>;
  message: Record<string, unknown>;
}

// ─── EIP-712 types ─────────────────────────────────────────────────────────

const ORDER_LEG: TypedDataField[] = [
  { name: 'assetID', type: 'uint256' },
  { name: 'contractSize', type: 'uint64' },
  { name: 'limitPrice', type: 'uint64' },
  { name: 'isBuyingContract', type: 'bool' },
];

export const EIP712_TYPES = {
  Order: {
    Order: [
      { name: 'subAccountID', type: 'uint64' },
      { name: 'isMarket', type: 'bool' },
      { name: 'timeInForce', type: 'uint8' },
      { name: 'postOnly', type: 'bool' },
      { name: 'reduceOnly', type: 'bool' },
      { name: 'legs', type: 'OrderLeg[]' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
    OrderLeg: ORDER_LEG,
  },
  OrderWithBuilderFee: {
    OrderWithBuilderFee: [
      { name: 'subAccountID', type: 'uint64' },
      { name: 'isMarket', type: 'bool' },
      { name: 'timeInForce', type: 'uint8' },
      { name: 'postOnly', type: 'bool' },
      { name: 'reduceOnly', type: 'bool' },
      { name: 'legs', type: 'OrderLeg[]' },
      { name: 'builder', type: 'address' },
      { name: 'builderFee', type: 'uint32' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
    OrderLeg: ORDER_LEG,
  },
  Transfer: {
    Transfer: [
      { name: 'fromAccount', type: 'address' },
      { name: 'fromSubAccount', type: 'uint64' },
      { name: 'toAccount', type: 'address' },
      { name: 'toSubAccount', type: 'uint64' },
      { name: 'tokenCurrency', type: 'uint8' },
      { name: 'numTokens', type: 'uint64' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  TransferV2: {
    TransferV2: [
      { name: 'fromAccount', type: 'address' },
      { name: 'fromSubAccount', type: 'uint64' },
      { name: 'toAccount', type: 'address' },
      { name: 'toSubAccount', type: 'uint64' },
      { name: 'tokenCurrency', type: 'uint8' },
      { name: 'numTokens', type: 'uint64' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
      { name: 'fromWalletType', type: 'uint8' },
      { name: 'toWalletType', type: 'uint8' },
    ],
  },
  TransferV3: {
    TransferV3: [
      { name: 'fromAccount', type: 'address' },
      { name: 'fromSubAccount', type: 'uint64' },
      { name: 'toAccount', type: 'address' },
      { name: 'toSubAccount', type: 'uint64' },
      { name: 'tokenCurrency', type: 'uint16' },
      { name: 'numTokens', type: 'uint64' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
      { name: 'fromWalletType', type: 'uint8' },
      { name: 'toWalletType', type: 'uint8' },
    ],
  },
  Withdrawal: {
    Withdrawal: [
      { name: 'fromAccount', type: 'address' },
      { name: 'toEthAddress', type: 'address' },
      { name: 'tokenCurrency', type: 'uint8' },
      { name: 'numTokens', type: 'uint64' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  WithdrawalV2: {
    WithdrawalV2: [
      { name: 'fromAccount', type: 'address' },
      { name: 'toEthAddress', type: 'address' },
      { name: 'tokenCurrency', type: 'uint16' },
      { name: 'numTokens', type: 'uint64' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  SetSubAccountPositionMarginConfig: {
    SetSubAccountPositionMarginConfig: [
      { name: 'subAccountID', type: 'uint64' },
      { name: 'asset', type: 'uint256' },
      { name: 'marginType', type: 'uint8' },
      { name: 'leverage', type: 'int32' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  AddIsolatedPositionMargin: {
    AddIsolatedPositionMargin: [
      { name: 'subAccountID', type: 'uint64' },
      { name: 'asset', type: 'uint256' },
      { name: 'amount', type: 'int64' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  SetDeriskToMaintenanceMarginRatio: {
    SetDeriskToMaintenanceMarginRatio: [
      { name: 'subAccountID', type: 'uint64' },
      { name: 'deriskToMaintenanceMarginRatio', type: 'uint32' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  VaultInvestV3: {
    VaultInvestV3: [
      { name: 'vaultID', type: 'uint64' },
      { name: 'accountID', type: 'address' },
      { name: 'fromSubAccountID', type: 'uint64' },
      { name: 'fromWalletType', type: 'uint8' },
      { name: 'fromCurrency', type: 'uint16' },
      { name: 'fromNumTokens', type: 'uint64' },
      { name: 'toCurrency', type: 'uint16' },
      { name: 'exchangeRate', type: 'uint64' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  VaultRedeemV3: {
    VaultRedeemV3: [
      { name: 'vaultID', type: 'uint64' },
      { name: 'accountID', type: 'address' },
      { name: 'numLpTokens', type: 'uint64' },
      { name: 'fromCurrency', type: 'uint16' },
      { name: 'toCurrency', type: 'uint16' },
      { name: 'exchangeRate', type: 'uint64' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  VaultBurnLpToken: {
    VaultBurnLpToken: [
      { name: 'vaultID', type: 'uint64' },
      { name: 'numLpTokens', type: 'uint64' },
      { name: 'accountID', type: 'address' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  WalletLogin: {
    WalletLogin: [
      { name: 'signer', type: 'address' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  /** Builder authorization with a new API key (edge `/auth/builder/authorize`, docs: Builders → The signed message). */
  AddAccountSignerWithBuilder: {
    AddAccountSignerWithBuilder: [
      { name: 'accountID', type: 'address' },
      { name: 'signer', type: 'address' },
      { name: 'permissions', type: 'string' },
      { name: 'builderAccountID', type: 'address' },
      { name: 'maxFutureFeeRate', type: 'uint32' },
      { name: 'maxSpotFeeRate', type: 'uint32' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
  /** Builder fee-cap authorization, "authorize only" (edge `/auth/builder/authorize`, docs: Builders). */
  AuthorizeBuilder: {
    AuthorizeBuilder: [
      { name: 'mainAccountID', type: 'address' },
      { name: 'builderAccountID', type: 'address' },
      { name: 'maxFutureFeeRate', type: 'uint32' },
      { name: 'maxSpotFeeRate', type: 'uint32' },
      { name: 'nonce', type: 'uint32' },
      { name: 'expiration', type: 'int64' },
    ],
  },
} satisfies Record<string, Record<string, TypedDataField[]>>;

export function grvtDomain(chainId: number | bigint) {
  return { name: EIP712_DOMAIN_NAME, version: EIP712_DOMAIN_VERSION, chainId: BigInt(chainId) };
}

// ─── scalar helpers ────────────────────────────────────────────────────────

/** "65000.1", 9 → 65000100000000n. Rejects malformed or over-precise input (never rounds). */
export function scaleDecimal(value: string | number | undefined, decimals: number, field = 'value'): bigint {
  const s = value === undefined || value === null ? '' : String(value).trim();
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[2] === '' && !m[3])) throw new Error(`${field}: not a decimal number: "${s}"`);
  const frac = (m[3] ?? '').replace(/0+$/, '');
  if (frac.length > decimals) {
    throw new Error(`${field}: "${s}" has ${frac.length} fractional digits, max ${decimals}`);
  }
  const n = BigInt((m[2] || '0') + frac.padEnd(decimals, '0'));
  return m[1] === '-' ? -n : n;
}

function toInt(value: string | number | bigint | undefined, field: string): bigint {
  if (value === undefined || value === null || value === '') throw new Error(`${field} is required for signing`);
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error(`${field}: ${value} is not a safe integer; pass it as a string`);
    return BigInt(value);
  }
  const t = value.trim();
  if (!/^(0[xX][0-9a-fA-F]+|[+-]?\d+)$/.test(t)) throw new Error(`${field}: not an integer: "${value}"`);
  return BigInt(t);
}

const ZERO_ADDRESS = '0x' + '0'.repeat(40);

function toAddress(value: string | undefined, field: string, allowEmpty = false): string {
  if (!value) {
    if (allowEmpty) return ZERO_ADDRESS;
    throw new Error(`${field} is required for signing`);
  }
  if (!/^0[xX][0-9a-fA-F]{40}$/.test(value)) throw new Error(`${field}: not an address: "${value}"`);
  return value.toLowerCase();
}

/** True when `builder` is set to a non-zero address (the order is then signed as OrderWithBuilderFee). */
export function isBuilderSet(builder: string | undefined): boolean {
  if (!builder) return false;
  try {
    return BigInt(builder) !== 0n;
  } catch {
    return false;
  }
}

function enumCode(value: string | undefined, codes: Record<string, number>, field: string): bigint {
  if (!value) return 0n;
  const c = codes[value];
  if (c === undefined) throw new Error(`${field}: unknown value "${value}"`);
  return BigInt(c);
}

function sigFields(sig: Partial<GrvtSignature> | undefined) {
  return {
    nonce: toInt(sig?.nonce, 'signature.nonce'),
    expiration: toInt(sig?.expiration, 'signature.expiration'),
  };
}

function instrumentOf(instruments: Record<string, InstrumentMeta>, name: string): InstrumentMeta {
  const meta = instruments[name];
  if (!meta) throw new Error(`no instrument metadata for "${name}"`);
  if (!meta.instrument_hash) throw new Error(`instrument "${name}" has no instrument_hash`);
  return meta;
}

// ─── wire → EIP-712 message ────────────────────────────────────────────────

/** create_order / bulk_orders element → Order or OrderWithBuilderFee typed data. */
export function orderTypedData(order: GrvtOrder, instruments: Record<string, InstrumentMeta>): TypedPayload {
  const legs = (order.legs ?? []).map((leg, i) => {
    const meta = instrumentOf(instruments, leg.instrument);
    return {
      assetID: toInt(meta.instrument_hash, `legs[${i}].instrument_hash`),
      contractSize: scaleDecimal(leg.size, meta.base_decimals, `legs[${i}].size`),
      limitPrice: scaleDecimal(leg.limit_price || '0', PRICE_DECIMALS, `legs[${i}].limit_price`),
      isBuyingContract: !!leg.is_buying_asset,
    };
  });
  if (legs.length === 0) throw new Error('order must have at least one leg');
  const base = {
    subAccountID: toInt(order.sub_account_id, 'sub_account_id'),
    isMarket: !!order.is_market,
    timeInForce: enumCode(order.time_in_force, TIME_IN_FORCE_CODE, 'time_in_force'),
    postOnly: !!order.post_only,
    reduceOnly: !!order.reduce_only,
    legs,
  };
  const { nonce, expiration } = sigFields(order.signature);
  if (isBuilderSet(order.builder)) {
    return {
      primaryType: 'OrderWithBuilderFee',
      types: EIP712_TYPES.OrderWithBuilderFee,
      message: {
        ...base,
        builder: toAddress(order.builder, 'builder'),
        builderFee: scaleDecimal(order.builder_fee || '0', BUILDER_FEE_DECIMALS, 'builder_fee'),
        nonce,
        expiration,
      },
    };
  }
  return { primaryType: 'Order', types: EIP712_TYPES.Order, message: { ...base, nonce, expiration } };
}

/**
 * transfer → Transfer (no wallet types), TransferV2 (wallet types, currency id ≤ 255) or TransferV3 (id > 255).
 */
export function transferTypedData(req: GrvtTransferRequest, currency: CurrencyMeta): TypedPayload {
  const fromWallet = req.from_wallet_type;
  const toWallet = req.to_wallet_type;
  if (!fromWallet !== !toWallet) throw new Error('set both from_wallet_type and to_wallet_type, or neither');
  const { nonce, expiration } = sigFields(req.signature);
  const message: Record<string, unknown> = {
    fromAccount: toAddress(req.from_account_id, 'from_account_id', true),
    fromSubAccount: toInt(req.from_sub_account_id || '0', 'from_sub_account_id'),
    toAccount: toAddress(req.to_account_id, 'to_account_id', true),
    toSubAccount: toInt(req.to_sub_account_id || '0', 'to_sub_account_id'),
    tokenCurrency: BigInt(currency.id),
    numTokens: scaleDecimal(req.num_tokens, currency.balance_decimals, 'num_tokens'),
    nonce,
    expiration,
  };
  if (!fromWallet) {
    if (currency.id > 255) throw new Error(`currency id ${currency.id} needs from_wallet_type and to_wallet_type`);
    return { primaryType: 'Transfer', types: EIP712_TYPES.Transfer, message };
  }
  message.fromWalletType = enumCode(fromWallet, WALLET_TYPE_CODE, 'from_wallet_type');
  message.toWalletType = enumCode(toWallet, WALLET_TYPE_CODE, 'to_wallet_type');
  return currency.id <= 255
    ? { primaryType: 'TransferV2', types: EIP712_TYPES.TransferV2, message }
    : { primaryType: 'TransferV3', types: EIP712_TYPES.TransferV3, message };
}

/** withdrawal → Withdrawal (currency id ≤ 255) or WithdrawalV2. */
export function withdrawalTypedData(req: GrvtWithdrawalRequest, currency: CurrencyMeta): TypedPayload {
  const { nonce, expiration } = sigFields(req.signature);
  const message = {
    fromAccount: toAddress(req.from_account_id, 'from_account_id', true),
    toEthAddress: toAddress(req.to_eth_address, 'to_eth_address', true),
    tokenCurrency: BigInt(currency.id),
    numTokens: scaleDecimal(req.num_tokens, currency.balance_decimals, 'num_tokens'),
    nonce,
    expiration,
  };
  return currency.id <= 255
    ? { primaryType: 'Withdrawal', types: EIP712_TYPES.Withdrawal, message }
    : { primaryType: 'WithdrawalV2', types: EIP712_TYPES.WithdrawalV2, message };
}

/** set_position_config → SetSubAccountPositionMarginConfig (leverage: 6 decimals). */
export function positionConfigTypedData(req: GrvtSetPositionConfigRequest, instrument: InstrumentMeta): TypedPayload {
  const { nonce, expiration } = sigFields(req.signature);
  return {
    primaryType: 'SetSubAccountPositionMarginConfig',
    types: EIP712_TYPES.SetSubAccountPositionMarginConfig,
    message: {
      subAccountID: toInt(req.sub_account_id, 'sub_account_id'),
      asset: toInt(instrument.instrument_hash, 'instrument_hash'),
      marginType: enumCode(req.margin_type, POSITION_MARGIN_TYPE_CODE as Record<GrvtPositionMarginType, number>, 'margin_type'),
      leverage: scaleDecimal(req.leverage, LEVERAGE_DECIMALS, 'leverage'),
      nonce,
      expiration,
    },
  };
}

/** add_position_margin → AddIsolatedPositionMargin (amount in the instrument's quote decimals; negative removes). */
export function addPositionMarginTypedData(req: GrvtAddPositionMarginRequest, instrument: InstrumentMeta): TypedPayload {
  if (instrument.quote_decimals === undefined) throw new Error(`no quote_decimals for instrument "${instrument.instrument}"`);
  const { nonce, expiration } = sigFields(req.signature);
  return {
    primaryType: 'AddIsolatedPositionMargin',
    types: EIP712_TYPES.AddIsolatedPositionMargin,
    message: {
      subAccountID: toInt(req.sub_account_id, 'sub_account_id'),
      asset: toInt(instrument.instrument_hash, 'instrument_hash'),
      amount: scaleDecimal(req.amount, instrument.quote_decimals, 'amount'),
      nonce,
      expiration,
    },
  };
}

/** set_derisk_mm_ratio → SetDeriskToMaintenanceMarginRatio (ratio: 6 decimals). */
export function deriskRatioTypedData(req: GrvtSetDeriskRatioRequest): TypedPayload {
  const { nonce, expiration } = sigFields(req.signature);
  return {
    primaryType: 'SetDeriskToMaintenanceMarginRatio',
    types: EIP712_TYPES.SetDeriskToMaintenanceMarginRatio,
    message: {
      subAccountID: toInt(req.sub_account_id, 'sub_account_id'),
      deriskToMaintenanceMarginRatio: scaleDecimal(req.ratio, LEVERAGE_DECIMALS, 'ratio'),
      nonce,
      expiration,
    },
  };
}

/**
 * Builder authorization (docs: Builders). Without builder_api_key_signer/permissions → AuthorizeBuilder; with them →
 * AddAccountSignerWithBuilder. Fee-rate percentages are scaled by 10^4 ("0.1" → 1000).
 */
export function authorizeBuilderTypedData(req: GrvtAuthorizeBuilderRequest): TypedPayload {
  const { nonce, expiration } = sigFields(req.signature);
  const maxFutureFeeRate = scaleDecimal(req.max_futures_fee_rate, BUILDER_FEE_DECIMALS, 'max_futures_fee_rate');
  const maxSpotFeeRate = scaleDecimal(req.max_spot_fee_rate, BUILDER_FEE_DECIMALS, 'max_spot_fee_rate');
  const withKey = !!req.builder_api_key_signer || !!req.builder_api_key_permissions;
  if (withKey) {
    if (!req.builder_api_key_signer || !req.builder_api_key_permissions) {
      throw new Error('builder_api_key_signer and builder_api_key_permissions go together');
    }
    return {
      primaryType: 'AddAccountSignerWithBuilder',
      types: EIP712_TYPES.AddAccountSignerWithBuilder,
      message: {
        accountID: toAddress(req.main_account_id, 'main_account_id'),
        signer: toAddress(req.builder_api_key_signer, 'builder_api_key_signer'),
        permissions: req.builder_api_key_permissions,
        builderAccountID: toAddress(req.builder_account_id, 'builder_account_id'),
        maxFutureFeeRate,
        maxSpotFeeRate,
        nonce,
        expiration,
      },
    };
  }
  return {
    primaryType: 'AuthorizeBuilder',
    types: EIP712_TYPES.AuthorizeBuilder,
    message: {
      mainAccountID: toAddress(req.main_account_id, 'main_account_id'),
      builderAccountID: toAddress(req.builder_account_id, 'builder_account_id'),
      maxFutureFeeRate,
      maxSpotFeeRate,
      nonce,
      expiration,
    },
  };
}

function currencyOf(currencies: Record<string, CurrencyMeta>, symbol: string, field: string): CurrencyMeta {
  const meta = currencies[symbol] ?? currencies[symbol?.toUpperCase?.()];
  if (!meta) throw new Error(`${field}: no currency metadata for "${symbol}"`);
  return meta;
}

/** vault_invest (v2) → VaultInvestV3. accountID is the session's main account (not in the request). */
export function vaultInvestTypedData(req: GrvtVaultInvestRequest, currencies: Record<string, CurrencyMeta>, mainAccountId: string): TypedPayload {
  const { nonce, expiration } = sigFields(req.signature);
  const from = currencyOf(currencies, req.from_currency, 'from_currency');
  const to = currencyOf(currencies, req.to_currency, 'to_currency');
  return {
    primaryType: 'VaultInvestV3',
    types: EIP712_TYPES.VaultInvestV3,
    message: {
      vaultID: toInt(req.vault_id, 'vault_id'),
      accountID: toAddress(mainAccountId, 'main account'),
      fromSubAccountID: toInt(req.from_sub_account_id || '0', 'from_sub_account_id'),
      fromWalletType: enumCode(req.from_wallet_type, WALLET_TYPE_CODE, 'from_wallet_type'),
      fromCurrency: BigInt(from.id),
      fromNumTokens: scaleDecimal(req.from_num_tokens, from.balance_decimals, 'from_num_tokens'),
      toCurrency: BigInt(to.id),
      exchangeRate: scaleDecimal(req.exchange_rate, EXCHANGE_RATE_DECIMALS, 'exchange_rate'),
      nonce,
      expiration,
    },
  };
}

/** vault_redeem (v2) → VaultRedeemV3 (num_tokens: shares, 6 decimals). */
export function vaultRedeemTypedData(req: GrvtVaultRedeemRequest, currencies: Record<string, CurrencyMeta>, mainAccountId: string): TypedPayload {
  const { nonce, expiration } = sigFields(req.signature);
  return {
    primaryType: 'VaultRedeemV3',
    types: EIP712_TYPES.VaultRedeemV3,
    message: {
      vaultID: toInt(req.vault_id, 'vault_id'),
      accountID: toAddress(mainAccountId, 'main account'),
      numLpTokens: scaleDecimal(req.num_tokens, LP_TOKEN_DECIMALS, 'num_tokens'),
      fromCurrency: BigInt(currencyOf(currencies, req.from_currency, 'from_currency').id),
      toCurrency: BigInt(currencyOf(currencies, req.to_currency, 'to_currency').id),
      exchangeRate: scaleDecimal(req.exchange_rate, EXCHANGE_RATE_DECIMALS, 'exchange_rate'),
      nonce,
      expiration,
    },
  };
}

/** vault_burn_tokens → VaultBurnLpToken (currency is not signed; num_tokens: 6 decimals). */
export function vaultBurnTypedData(req: GrvtVaultBurnRequest, mainAccountId: string): TypedPayload {
  const { nonce, expiration } = sigFields(req.signature);
  return {
    primaryType: 'VaultBurnLpToken',
    types: EIP712_TYPES.VaultBurnLpToken,
    message: {
      vaultID: toInt(req.vault_id, 'vault_id'),
      numLpTokens: scaleDecimal(req.num_tokens, LP_TOKEN_DECIMALS, 'num_tokens'),
      accountID: toAddress(mainAccountId, 'main account'),
      nonce,
      expiration,
    },
  };
}

/** Edge wallet login → WalletLogin (signer = address). */
export function walletLoginTypedData(req: GrvtWalletLoginRequest): TypedPayload {
  const { nonce, expiration } = sigFields(req.signature);
  return {
    primaryType: 'WalletLogin',
    types: EIP712_TYPES.WalletLogin,
    message: { signer: toAddress(req.address, 'address'), nonce, expiration },
  };
}

// ─── nonce / expiry / client order id ─────────────────────────────────────

/** Random uint32 signature nonce (CSPRNG). */
export function randomNonce(): number {
  return randomInt(0, 2 ** 32);
}

/** Unix-nanosecond expiration `ttlMs` from now, as a string. */
export function expirationIn(ttlMs: number, nowMs = Date.now()): string {
  return (BigInt(nowMs + ttlMs) * 1_000_000n).toString();
}

let clientOrderIdCounter = BigInt(randomInt(0, 2 ** 31));

/**
 * Client order id in the range the docs reserve for API clients ([2^63, 2^64-1], so it never collides
 * with UI-generated ids): 1<<63 | unix_seconds(32 bits)<<31 | counter(31 bits) — same layout as the official SDK.
 */
export function generateClientOrderId(nowMs = Date.now()): string {
  clientOrderIdCounter = (clientOrderIdCounter + 1n) & 0x7fffffffn;
  const seconds = BigInt(Math.floor(nowMs / 1000)) & 0xffffffffn;
  return ((1n << 63n) | (seconds << 31n) | clientOrderIdCounter).toString();
}

// ─── signer ────────────────────────────────────────────────────────────────

export interface SignOptions {
  /** Signature lifetime when `expiration` is not set. */
  ttlMs?: number;
}

/**
 * Holds the API key's signing key. Every `sign*` method fills missing signature fields
 * (signer, nonce, expiration, chain_id), signs, and returns a new request with r/s/v set.
 */
export class GrvtSigner {
  private readonly wallet: Wallet;

  constructor(
    privateKey: string,
    private readonly chainId: number,
  ) {
    this.wallet = new Wallet(hexPrivateKey(privateKey, 'the GRVT signing key'));
  }

  /** Signer address, lowercase. */
  get address(): string {
    return this.wallet.address.toLowerCase();
  }

  /** Fill signer / nonce / expiration / chain_id where absent (expiration "0" counts as absent). */
  prepareSignature(sig: Partial<GrvtSignature> | undefined, ttlMs: number): GrvtSignature {
    return {
      signer: sig?.signer || this.address,
      r: sig?.r ?? '',
      s: sig?.s ?? '',
      v: sig?.v ?? 0,
      expiration: sig?.expiration && sig.expiration !== '0' ? sig.expiration : expirationIn(ttlMs),
      nonce: sig?.nonce ?? randomNonce(),
      chain_id: sig?.chain_id || String(this.chainId),
    };
  }

  /** Sign typed data with the domain chain id from the signature (or this signer's environment). */
  async signTyped(payload: TypedPayload, sig: GrvtSignature): Promise<GrvtSignature> {
    const chainId = sig.chain_id && sig.chain_id !== '0' ? BigInt(sig.chain_id) : BigInt(this.chainId);
    const raw = await this.wallet.signTypedData(grvtDomain(chainId), payload.types, payload.message);
    const parsed = EthSignature.from(raw);
    return { ...sig, signer: this.address, r: parsed.r, s: parsed.s, v: parsed.v };
  }

  async signOrder(order: GrvtOrder, instruments: Record<string, InstrumentMeta>, opts: SignOptions = {}): Promise<GrvtOrder> {
    const signature = this.prepareSignature(order.signature, opts.ttlMs ?? 24 * 3600 * 1000);
    const draft = { ...order, signature };
    return { ...draft, signature: await this.signTyped(orderTypedData(draft, instruments), signature) };
  }

  async signTransfer(req: GrvtTransferRequest, currency: CurrencyMeta, opts: SignOptions = {}): Promise<GrvtTransferRequest> {
    const signature = this.prepareSignature(req.signature, opts.ttlMs ?? 24 * 3600 * 1000);
    const draft = { ...req, signature };
    return { ...draft, signature: await this.signTyped(transferTypedData(draft, currency), signature) };
  }

  async signWithdrawal(req: GrvtWithdrawalRequest, currency: CurrencyMeta, opts: SignOptions = {}): Promise<GrvtWithdrawalRequest> {
    const signature = this.prepareSignature(req.signature, opts.ttlMs ?? 24 * 3600 * 1000);
    const draft = { ...req, signature };
    return { ...draft, signature: await this.signTyped(withdrawalTypedData(draft, currency), signature) };
  }

  async signPositionConfig(
    req: GrvtSetPositionConfigRequest,
    instrument: InstrumentMeta,
    opts: SignOptions = {},
  ): Promise<GrvtSetPositionConfigRequest> {
    const signature = this.prepareSignature(req.signature, opts.ttlMs ?? 24 * 3600 * 1000);
    const draft = { ...req, signature };
    return { ...draft, signature: await this.signTyped(positionConfigTypedData(draft, instrument), signature) };
  }

  async signAddPositionMargin(
    req: GrvtAddPositionMarginRequest,
    instrument: InstrumentMeta,
    opts: SignOptions = {},
  ): Promise<GrvtAddPositionMarginRequest> {
    const signature = this.prepareSignature(req.signature, opts.ttlMs ?? 24 * 3600 * 1000);
    const draft = { ...req, signature };
    return { ...draft, signature: await this.signTyped(addPositionMarginTypedData(draft, instrument), signature) };
  }

  async signDeriskRatio(req: GrvtSetDeriskRatioRequest, opts: SignOptions = {}): Promise<GrvtSetDeriskRatioRequest> {
    const signature = this.prepareSignature(req.signature, opts.ttlMs ?? 24 * 3600 * 1000);
    const draft = { ...req, signature };
    return { ...draft, signature: await this.signTyped(deriskRatioTypedData(draft), signature) };
  }

  async signAuthorizeBuilder(req: GrvtAuthorizeBuilderRequest, opts: SignOptions = {}): Promise<GrvtAuthorizeBuilderRequest> {
    const signature = this.prepareSignature(req.signature, opts.ttlMs ?? 7 * 24 * 3600 * 1000);
    const draft = { ...req, signature };
    return { ...draft, signature: await this.signTyped(authorizeBuilderTypedData(draft), signature) };
  }

  async signVaultInvest(
    req: GrvtVaultInvestRequest,
    currencies: Record<string, CurrencyMeta>,
    mainAccountId: string,
    opts: SignOptions = {},
  ): Promise<GrvtVaultInvestRequest> {
    const signature = this.prepareSignature(req.signature, opts.ttlMs ?? 24 * 3600 * 1000);
    const draft = { ...req, signature };
    return { ...draft, signature: await this.signTyped(vaultInvestTypedData(draft, currencies, mainAccountId), signature) };
  }

  async signVaultRedeem(
    req: GrvtVaultRedeemRequest,
    currencies: Record<string, CurrencyMeta>,
    mainAccountId: string,
    opts: SignOptions = {},
  ): Promise<GrvtVaultRedeemRequest> {
    const signature = this.prepareSignature(req.signature, opts.ttlMs ?? 24 * 3600 * 1000);
    const draft = { ...req, signature };
    return { ...draft, signature: await this.signTyped(vaultRedeemTypedData(draft, currencies, mainAccountId), signature) };
  }

  async signVaultBurn(req: GrvtVaultBurnRequest, mainAccountId: string, opts: SignOptions = {}): Promise<GrvtVaultBurnRequest> {
    const signature = this.prepareSignature(req.signature, opts.ttlMs ?? 24 * 3600 * 1000);
    const draft = { ...req, signature };
    return { ...draft, signature: await this.signTyped(vaultBurnTypedData(draft, mainAccountId), signature) };
  }

  /** WalletLogin for this signer's own address (expiration ≤ 5 minutes ahead of server time). */
  async signWalletLogin(req: Partial<GrvtWalletLoginRequest> = {}, opts: SignOptions = {}): Promise<GrvtWalletLoginRequest> {
    const signature = this.prepareSignature(req.signature, opts.ttlMs ?? 4 * 60 * 1000);
    const draft = { address: req.address ?? this.address, signature };
    return { ...draft, signature: await this.signTyped(walletLoginTypedData(draft), signature) };
  }
}

export type { GrvtPositionMarginType, GrvtWalletType };
