// Port of elliottech/lighter-go types/txtypes.
// Additions are marked "added:": public-pool tx types 10/11/18/19, staking 35/36, binary-options operator
// txs 49/50/52, ECDSA API keys (ChangeECDSAPubKey 54 + secp256k1 tx/auth signatures), API-key restriction
// message, fast-withdraw memo. Every tx type is pinned byte for byte against the official lighter-go
// signer library (lighter-python 5cf8b48 / lighter-go 2d0bde5) in __tests__/sdk-vectors.test.ts.

import { randomBytes } from 'crypto';
import { getBytes, hashMessage, Signature, SigningKey } from 'ethers';
import { hexPrivateKey } from '../../core/keys';
import {
  assertCryptoSelfTest,
  EC_ORDER,
  Fp5,
  fp5FromBytes,
  fp5ToBytes,
  poseidon2HashNoPad,
  poseidon2HashToFp5,
  poseidon2HashTwoToOne,
  randomScalar,
  scalarFromBytes,
  scalarToBytes,
  schnorrPublicKey,
  schnorrSign,
  schnorrVerify,
  signatureFromBytes,
  signatureToBytes,
} from './crypto';
import {
  LIGHTER_CANCEL_ALL_TIF,
  LIGHTER_GROUPING_TYPE,
  LIGHTER_LIMITS,
  LIGHTER_MARGIN_DIRECTION,
  LIGHTER_MARGIN_MODE,
  LIGHTER_ORDER_TYPE,
  LIGHTER_ROUTE_TYPE,
  LIGHTER_SELF_TRADE_BEHAVIOR,
  LIGHTER_SELF_TRADE_EQUALITY,
  LIGHTER_TIME_IN_FORCE,
  LIGHTER_TX_ATTRIBUTE,
  LIGHTER_TX_TYPE,
  LighterApproveIntegratorParams,
  LighterBoCreateMarketParams,
  LighterBoSettleMarketParams,
  LighterBoUpdateMarketParams,
  LighterCancelAllParams,
  LighterKeyType,
  LighterCancelOrderParams,
  LighterCreatePublicPoolParams,
  LighterInt,
  LighterModifyOrderParams,
  LighterOrderParams,
  LighterPoolSharesParams,
  LighterSignedTx,
  LighterStakingParams,
  LighterTransferParams,
  LighterTxAttributes,
  LighterTxOptions,
  LighterUpdateLeverageParams,
  LighterUpdateMarginParams,
  LighterUpdatePublicPoolParams,
  LighterWithdrawParams,
} from './types';

/**
 * Lighter 트랜잭션 해시·서명·직렬화.
 * 공식 서명기(github.com/elliottech/lighter-go 의 types/txtypes)를 옮긴 것이다.
 *
 *   서명 대상 = Poseidon2( chainId, txType, nonce, expiredAt, accountIndex, apiKeyIndex, …타입별 필드 )
 *   속성(L2TxAttributes)이 있으면 Poseidon2( 위 해시 ‖ 속성 해시 ) 를 서명한다.
 *   tx_info = Go 구조체 필드명 그대로의 JSON (Sig 는 80바이트 서명의 base64)
 *
 * 해시 배치(HASH_BODY)와 JSON 필드 순서(JSON_FIELDS)는 한 곳에만 정의하고, 서명 경로와
 * 체인 데이터 대조(hashLighterTxInfo)가 **같은 표**를 쓴다 — 표가 틀리면 대조에서 바로 드러난다.
 */

type TxInfo = Record<string, any>;

// ─── 정수 정규화 ──────────────────────────────────────────────────────

/** number/bigint/문자열 정수를 bigint 로. 범위를 벗어나거나 정수가 아니면 던진다 */
export function toLighterInt(
  name: string,
  value: LighterInt | boolean | undefined | null,
  min: bigint,
  max: bigint,
): bigint {
  let v: bigint;
  if (typeof value === 'bigint') {
    v = value;
  } else if (typeof value === 'boolean') {
    v = value ? 1n : 0n;
  } else if (typeof value === 'number') {
    // 2^53 을 넘는 값이 number 로 들어오면 이미 정밀도가 깨진 상태다 — 조용히 틀린 값에 서명하지 않는다
    if (!Number.isSafeInteger(value)) {
      throw new Error(
        `❌ Lighter ${name} must be a safe integer (pass large values as string or bigint): ${value}`,
      );
    }
    v = BigInt(value);
  } else if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    v = BigInt(value);
  } else {
    throw new Error(`❌ Lighter ${name} must be an integer: ${String(value)}`);
  }
  if (v < min || v > max) {
    throw new Error(`❌ Lighter ${name} out of range [${min}, ${max}]: ${v}`);
  }
  return v;
}

const L = LIGHTER_LIMITS;
const U8_MAX = 255n;

// ─── 타입별 해시 배치 · JSON 필드 순서 ────────────────────────────────

const ORDER_FIELDS = [
  'MarketIndex',
  'ClientOrderIndex',
  'BaseAmount',
  'Price',
  'IsAsk',
  'Type',
  'TimeInForce',
  'ReduceOnly',
  'TriggerPrice',
  'OrderExpiry',
] as const;

// 64비트 금액은 32비트 두 조각(하위, 상위)으로 나눠 해시에 넣는다
const lo32 = (v: bigint): bigint => v & 0xffffffffn;
const hi32 = (v: bigint): bigint => v >> 32n;

// 공통 머리(chainId, txType, nonce, expiredAt, 계정, API 키) 뒤에 붙는 타입별 필드
const HASH_BODY: Record<number, (i: TxInfo) => bigint[]> = {
  [LIGHTER_TX_TYPE.CHANGE_PUB_KEY]: (i) => [...(i.PubKeyElems as bigint[])],
  [LIGHTER_TX_TYPE.CREATE_SUB_ACCOUNT]: () => [],
  [LIGHTER_TX_TYPE.TRANSFER]: (i) => [
    i.ToAccountIndex,
    i.AssetIndex,
    i.FromRouteType,
    i.ToRouteType,
    lo32(i.Amount),
    hi32(i.Amount),
    lo32(i.USDCFee),
    hi32(i.USDCFee),
  ],
  [LIGHTER_TX_TYPE.WITHDRAW]: (i) => [
    i.AssetIndex,
    i.RouteType,
    lo32(i.Amount),
    hi32(i.Amount),
  ],
  [LIGHTER_TX_TYPE.CREATE_ORDER]: (i) => ORDER_FIELDS.map((f) => i[f]),
  [LIGHTER_TX_TYPE.CANCEL_ORDER]: (i) => [i.MarketIndex, i.Index],
  [LIGHTER_TX_TYPE.CANCEL_ALL_ORDERS]: (i) => [i.TimeInForce, i.Time],
  [LIGHTER_TX_TYPE.MODIFY_ORDER]: (i) => [
    i.MarketIndex,
    i.Index,
    i.BaseAmount,
    i.Price,
    i.TriggerPrice,
  ],
  [LIGHTER_TX_TYPE.UPDATE_LEVERAGE]: (i) => [
    i.MarketIndex,
    i.InitialMarginFraction,
    i.MarginMode,
  ],
  [LIGHTER_TX_TYPE.CREATE_GROUPED_ORDERS]: (i) => {
    // 주문마다 4원소 해시를 만들고 앞에서부터 둘씩 접는다
    let aggregated: bigint[] = [0n, 0n, 0n, 0n];
    (i.Orders as TxInfo[]).forEach((order, idx) => {
      const orderHash = poseidon2HashNoPad(ORDER_FIELDS.map((f) => order[f]));
      aggregated =
        idx === 0 ? orderHash : poseidon2HashTwoToOne(aggregated, orderHash);
    });
    return [i.GroupingType, ...aggregated];
  },
  [LIGHTER_TX_TYPE.UPDATE_MARGIN]: (i) => [
    i.MarketIndex,
    lo32(i.USDCAmount),
    hi32(i.USDCAmount),
    i.Direction,
  ],
  [LIGHTER_TX_TYPE.UPDATE_ACCOUNT_CONFIG]: (i) => [i.AccountTradingMode],
  [LIGHTER_TX_TYPE.UPDATE_ACCOUNT_ASSET_CONFIG]: (i) => [
    i.AssetIndex,
    i.AssetMarginMode,
  ],
  [LIGHTER_TX_TYPE.APPROVE_INTEGRATOR]: (i) => [
    i.IntegratorAccountIndex,
    i.MaxPerpsTakerFee,
    i.MaxPerpsMakerFee,
    i.MaxSpotTakerFee,
    i.MaxSpotMakerFee,
    i.ApprovalExpiry,
  ],
  // added: public pools (lighter-go create_public_pool.go / update_public_pool.go / mint_shares.go / burn_shares.go)
  [LIGHTER_TX_TYPE.CREATE_PUBLIC_POOL]: (i) => [
    i.OperatorFee,
    i.InitialTotalShares,
    i.MinOperatorShareRate,
  ],
  [LIGHTER_TX_TYPE.UPDATE_PUBLIC_POOL]: (i) => [
    i.PublicPoolIndex,
    i.Status,
    i.OperatorFee,
    i.MinOperatorShareRate,
  ],
  [LIGHTER_TX_TYPE.MINT_SHARES]: (i) => [i.PublicPoolIndex, i.ShareAmount],
  [LIGHTER_TX_TYPE.BURN_SHARES]: (i) => [i.PublicPoolIndex, i.ShareAmount],
  // added: LIT staking (lighter-go stake_assets.go / unstake_assets.go)
  [LIGHTER_TX_TYPE.STAKE_ASSETS]: (i) => [i.StakingPoolIndex, i.ShareAmount],
  [LIGHTER_TX_TYPE.UNSTAKE_ASSETS]: (i) => [i.StakingPoolIndex, i.ShareAmount],
  // added: ECDSA key registration (lighter-go change_ecdsa_pub_key.go, ECDSAPubKeyFieldElements)
  [LIGHTER_TX_TYPE.CHANGE_ECDSA_PUB_KEY]: (i) => ecdsaPubKeyElems(i.PubKey as Buffer),
  // added: binary-options operator txs (lighter-go binary_options_operator_*.go). MarketIndex = slot.
  [LIGHTER_TX_TYPE.BINARY_OPTIONS_CREATE_MARKET]: (i) => [
    i.MarketIndex,
    i.MarketType,
    i.BaseAssetId,
    i.QuoteAssetId,
    i.StartTimestamp,
    i.EndTimestamp,
    i.SizeExtensionMultiplier,
    i.QuoteExtensionMultiplier,
    i.SettlementCap,
    i.SettlementType,
    i.DefaultPrice,
    i.TakerFee,
    i.MakerFee,
    i.MinBaseAmount,
    i.MinQuoteAmount,
    i.OrderQuoteLimit,
    i.OpenInterestLimit,
    i.IsFrozen,
  ],
  [LIGHTER_TX_TYPE.BINARY_OPTIONS_UPDATE_MARKET]: (i) => [
    i.MarketIndex,
    i.PublicMarketIndex,
    i.StartTimestamp,
    i.EndTimestamp,
    i.TakerFee,
    i.MakerFee,
    i.LiquidationFee,
    i.MinBaseAmount,
    i.MinQuoteAmount,
    i.OrderQuoteLimit,
    i.OpenInterestLimit,
    i.IsFrozen,
  ],
  [LIGHTER_TX_TYPE.BINARY_OPTIONS_SETTLE_MARKET]: (i) => [i.MarketIndex, i.PublicMarketIndex, i.SettlementPrice, i.IsRefund],
};

/**
 * Compressed secp256k1 key as the circuit hashes it: x as 8 u32 limbs, least significant first
 * (limb k = big-endian bytes [29−4k, 33−4k)), then the y parity bit (prefix 0x03).
 */
function ecdsaPubKeyElems(pubKey: Buffer): bigint[] {
  const elems: bigint[] = [];
  for (let k = 0; k < 8; k++) elems.push(BigInt(pubKey.readUInt32BE(29 - 4 * k)));
  elems.push(pubKey[0] === 0x03 ? 1n : 0n);
  return elems;
}

const TAIL = ['ExpiredAt', 'Nonce', 'Sig', 'L2TxAttributes'];
const TAIL_L1 = ['ExpiredAt', 'Nonce', 'Sig', 'L1Sig', 'L2TxAttributes'];

// Go 구조체 선언 순서 그대로 (서버는 필드명으로 읽으므로 순서는 무관하지만 공식 서명기와 같게 맞춘다)
const JSON_FIELDS: Record<number, string[]> = {
  [LIGHTER_TX_TYPE.CHANGE_PUB_KEY]: [
    'AccountIndex',
    'ApiKeyIndex',
    'PubKey',
    'L1Sig',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.CREATE_SUB_ACCOUNT]: [
    'AccountIndex',
    'ApiKeyIndex',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.TRANSFER]: [
    'FromAccountIndex',
    'ApiKeyIndex',
    'ToAccountIndex',
    'AssetIndex',
    'FromRouteType',
    'ToRouteType',
    'Amount',
    'USDCFee',
    'Memo',
    ...TAIL_L1,
  ],
  [LIGHTER_TX_TYPE.WITHDRAW]: [
    'FromAccountIndex',
    'ApiKeyIndex',
    'AssetIndex',
    'RouteType',
    'Amount',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.CREATE_ORDER]: [
    'AccountIndex',
    'ApiKeyIndex',
    ...ORDER_FIELDS,
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.CANCEL_ORDER]: [
    'AccountIndex',
    'ApiKeyIndex',
    'MarketIndex',
    'Index',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.CANCEL_ALL_ORDERS]: [
    'AccountIndex',
    'ApiKeyIndex',
    'TimeInForce',
    'Time',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.MODIFY_ORDER]: [
    'AccountIndex',
    'ApiKeyIndex',
    'MarketIndex',
    'Index',
    'BaseAmount',
    'Price',
    'TriggerPrice',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.UPDATE_LEVERAGE]: [
    'AccountIndex',
    'ApiKeyIndex',
    'MarketIndex',
    'InitialMarginFraction',
    'MarginMode',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.CREATE_GROUPED_ORDERS]: [
    'AccountIndex',
    'ApiKeyIndex',
    'GroupingType',
    'Orders',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.UPDATE_MARGIN]: [
    'AccountIndex',
    'ApiKeyIndex',
    'MarketIndex',
    'USDCAmount',
    'Direction',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.UPDATE_ACCOUNT_CONFIG]: [
    'AccountIndex',
    'ApiKeyIndex',
    'AccountTradingMode',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.UPDATE_ACCOUNT_ASSET_CONFIG]: [
    'AccountIndex',
    'ApiKeyIndex',
    'AssetIndex',
    'AssetMarginMode',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.APPROVE_INTEGRATOR]: [
    'AccountIndex',
    'ApiKeyIndex',
    'IntegratorAccountIndex',
    'MaxPerpsTakerFee',
    'MaxPerpsMakerFee',
    'MaxSpotTakerFee',
    'MaxSpotMakerFee',
    'ApprovalExpiry',
    ...TAIL_L1,
  ],
  // added: public pools (Go struct field order)
  [LIGHTER_TX_TYPE.CREATE_PUBLIC_POOL]: [
    'AccountIndex',
    'ApiKeyIndex',
    'OperatorFee',
    'InitialTotalShares',
    'MinOperatorShareRate',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.UPDATE_PUBLIC_POOL]: [
    'AccountIndex',
    'ApiKeyIndex',
    'PublicPoolIndex',
    'Status',
    'OperatorFee',
    'MinOperatorShareRate',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.MINT_SHARES]: [
    'AccountIndex',
    'ApiKeyIndex',
    'PublicPoolIndex',
    'ShareAmount',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.BURN_SHARES]: [
    'AccountIndex',
    'ApiKeyIndex',
    'PublicPoolIndex',
    'ShareAmount',
    ...TAIL,
  ],
  // added (Go struct field order / json tags)
  [LIGHTER_TX_TYPE.STAKE_ASSETS]: ['AccountIndex', 'ApiKeyIndex', 'StakingPoolIndex', 'ShareAmount', ...TAIL],
  [LIGHTER_TX_TYPE.UNSTAKE_ASSETS]: ['AccountIndex', 'ApiKeyIndex', 'StakingPoolIndex', 'ShareAmount', ...TAIL],
  [LIGHTER_TX_TYPE.CHANGE_ECDSA_PUB_KEY]: ['AccountIndex', 'ApiKeyIndex', 'PubKey', 'L1Sig', ...TAIL],
  [LIGHTER_TX_TYPE.BINARY_OPTIONS_CREATE_MARKET]: [
    'AccountIndex',
    'ApiKeyIndex',
    'MarketIndex',
    'MarketType',
    'BaseAssetId',
    'QuoteAssetId',
    'StartTimestamp',
    'EndTimestamp',
    'SizeExtensionMultiplier',
    'QuoteExtensionMultiplier',
    'SettlementCap',
    'SettlementType',
    'DefaultPrice',
    'TakerFee',
    'MakerFee',
    'MinBaseAmount',
    'MinQuoteAmount',
    'OrderQuoteLimit',
    'OpenInterestLimit',
    'IsFrozen',
    'Symbol',
    'SizeDecimals',
    'PriceDecimals',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.BINARY_OPTIONS_UPDATE_MARKET]: [
    'AccountIndex',
    'ApiKeyIndex',
    'MarketIndex',
    'PublicMarketIndex',
    'StartTimestamp',
    'EndTimestamp',
    'TakerFee',
    'MakerFee',
    'LiquidationFee',
    'MinBaseAmount',
    'MinQuoteAmount',
    'OrderQuoteLimit',
    'OpenInterestLimit',
    'IsFrozen',
    ...TAIL,
  ],
  [LIGHTER_TX_TYPE.BINARY_OPTIONS_SETTLE_MARKET]: [
    'AccountIndex',
    'ApiKeyIndex',
    'MarketIndex',
    'PublicMarketIndex',
    'SettlementPrice',
    'IsRefund',
    ...TAIL,
  ],
};

// Go fixed-size byte arrays ([32]byte Memo/Symbol, [40]byte / [33]byte PubKey) serialize as JSON number
// arrays; []byte (Sig) as base64. lighter-go 2d0bde5 changed PubKey from []byte to [40]byte.
const FIXED_BYTE_ARRAYS = new Set(['Memo', 'PubKey', 'Symbol']);

// 계정 인덱스 필드명이 이체·출금만 다르다
const accountIndexOf = (info: TxInfo): bigint =>
  info.AccountIndex !== undefined ? info.AccountIndex : info.FromAccountIndex;

// ─── 속성 (L2TxAttributes) ────────────────────────────────────────────

// 속성 타입 → 기본값. 기본값과 같으면 "없음"으로 취급돼 해시에 들어가지 않는다
const ATTRIBUTE_NIL: Record<number, bigint> = {
  [LIGHTER_TX_ATTRIBUTE.INTEGRATOR_ACCOUNT_INDEX]: 0n,
  [LIGHTER_TX_ATTRIBUTE.INTEGRATOR_TAKER_FEE]: 0n,
  [LIGHTER_TX_ATTRIBUTE.INTEGRATOR_MAKER_FEE]: 0n,
  [LIGHTER_TX_ATTRIBUTE.SKIP_NONCE]: 0n,
  [LIGHTER_TX_ATTRIBUTE.CANCEL_ALL_MARKET_INDEX]: L.NIL_MARKET_INDEX,
  [LIGHTER_TX_ATTRIBUTE.SELF_TRADE_BEHAVIOR_MODE]: 0n,
  [LIGHTER_TX_ATTRIBUTE.SELF_TRADE_EQUALITY_MODE]: 0n,
  [LIGHTER_TX_ATTRIBUTE.ORDER_VERSION]: 0n,
};

const MAX_ATTRIBUTES = 4;

type AttributeMap = Map<number, bigint>;

type AttributeScope = 'order' | 'modify' | 'cancelAll' | 'basic';

/**
 * 옵션에서 이 트랜잭션 종류에 의미가 있는 속성만 골라 담는다.
 * (예: 주문에 cancelAllMarketIndex 가 섞이면 해시만 달라지고 서버가 거부한다)
 */
function buildAttributes(
  opts: LighterTxAttributes,
  scope: AttributeScope,
): AttributeMap {
  const attrs: AttributeMap = new Map();
  const put = (type: number, value: bigint) => {
    if (value !== ATTRIBUTE_NIL[type]) attrs.set(type, value);
  };
  const A = LIGHTER_TX_ATTRIBUTE;

  if (opts.skipNonce) put(A.SKIP_NONCE, 1n);

  if (scope === 'order' || scope === 'modify') {
    if (opts.integratorAccountIndex !== undefined) {
      put(
        A.INTEGRATOR_ACCOUNT_INDEX,
        toLighterInt(
          'integratorAccountIndex',
          opts.integratorAccountIndex,
          0n,
          L.MAX_ACCOUNT_INDEX,
        ),
      );
    }
    const fee = (name: string, v?: number) =>
      toLighterInt(name, v ?? 0, 0n, BigInt(L.FEE_TICK));
    put(
      A.INTEGRATOR_TAKER_FEE,
      fee('integratorTakerFee', opts.integratorTakerFee),
    );
    put(
      A.INTEGRATOR_MAKER_FEE,
      fee('integratorMakerFee', opts.integratorMakerFee),
    );
    put(
      A.SELF_TRADE_BEHAVIOR_MODE,
      toLighterInt(
        'selfTradeBehaviorMode',
        opts.selfTradeBehaviorMode ?? 0,
        0n,
        BigInt(LIGHTER_SELF_TRADE_BEHAVIOR.REDUCE),
      ),
    );
    put(
      A.SELF_TRADE_EQUALITY_MODE,
      toLighterInt(
        'selfTradeEqualityMode',
        opts.selfTradeEqualityMode ?? 0,
        0n,
        BigInt(LIGHTER_SELF_TRADE_EQUALITY.MASTER_ACCOUNT_INDEX),
      ),
    );
  }
  if (scope === 'modify' && opts.orderVersion !== undefined) {
    put(
      A.ORDER_VERSION,
      toLighterInt('orderVersion', opts.orderVersion, 0n, L.MAX_TIMESTAMP),
    );
  }
  if (scope === 'cancelAll' && opts.cancelAllMarketIndex !== undefined) {
    put(
      A.CANCEL_ALL_MARKET_INDEX,
      toLighterInt(
        'cancelAllMarketIndex',
        opts.cancelAllMarketIndex,
        0n,
        L.MAX_MARKET_INDEX,
      ),
    );
  }

  validateAttributes(attrs);
  return attrs;
}

function validateAttributes(attrs: AttributeMap): void {
  if (attrs.size > MAX_ATTRIBUTES) {
    throw new Error(
      `❌ Lighter tx can carry at most ${MAX_ATTRIBUTES} attributes`,
    );
  }
  const A = LIGHTER_TX_ATTRIBUTE;
  const hasFees =
    attrs.has(A.INTEGRATOR_TAKER_FEE) || attrs.has(A.INTEGRATOR_MAKER_FEE);
  if (hasFees && !attrs.has(A.INTEGRATOR_ACCOUNT_INDEX)) {
    throw new Error(
      '❌ Lighter integrator fees require integratorAccountIndex',
    );
  }
  const hasSelfTrade =
    attrs.has(A.SELF_TRADE_BEHAVIOR_MODE) ||
    attrs.has(A.SELF_TRADE_EQUALITY_MODE);
  if (hasSelfTrade && hasFees) {
    throw new Error(
      '❌ Lighter self-trade modes cannot be combined with integrator fees',
    );
  }
  if (
    attrs.get(A.SELF_TRADE_BEHAVIOR_MODE) ===
      BigInt(LIGHTER_SELF_TRADE_BEHAVIOR.REDUCE) &&
    attrs.get(A.SELF_TRADE_EQUALITY_MODE) ===
      BigInt(LIGHTER_SELF_TRADE_EQUALITY.MASTER_ACCOUNT_INDEX)
  ) {
    throw new Error(
      '❌ Lighter self-trade reduce mode is not allowed with master-account equality',
    );
  }
}

// 기본값이 아닌 속성만, 타입 오름차순으로
const activeAttributes = (attrs: AttributeMap): [number, bigint][] =>
  [...attrs.entries()]
    .filter(([type, value]) => value !== ATTRIBUTE_NIL[type])
    .sort((a, b) => a[0] - b[0]);

// 속성이 있으면 (트랜잭션 해시 ‖ 속성 해시) 를 한 번 더 해시한다
function aggregateAttributes(txHash: Fp5, attrs: AttributeMap): Fp5 {
  const active = activeAttributes(attrs);
  if (active.length === 0) return txHash;
  const elems: bigint[] = [];
  for (let i = 0; i < MAX_ATTRIBUTES; i++) {
    const [type, value] = active[i] ?? [0, 0n];
    elems.push(BigInt(type), value);
  }
  return poseidon2HashToFp5([...txHash, ...poseidon2HashToFp5(elems)]);
}

// ─── 해시 · 직렬화 ────────────────────────────────────────────────────

function hashTxInfo(chainId: number, txType: number, info: TxInfo): Fp5 {
  const body = HASH_BODY[txType];
  if (!body) throw new Error(`❌ Unsupported Lighter tx type: ${txType}`);
  const elems: bigint[] = [
    BigInt(chainId),
    BigInt(txType),
    info.Nonce,
    info.ExpiredAt,
    accountIndexOf(info),
    info.ApiKeyIndex,
    ...body(info),
  ];
  for (const e of elems) {
    if (typeof e !== 'bigint' || e < 0n) {
      throw new Error(
        `❌ Lighter tx hash input is not a non-negative integer (tx type ${txType})`,
      );
    }
  }
  return aggregateAttributes(
    poseidon2HashToFp5(elems),
    info.L2TxAttributes ?? new Map(),
  );
}

function jsonValue(key: string, value: any): string {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return JSON.stringify(value);
  if (Buffer.isBuffer(value)) {
    // Go 의 []byte 는 base64, 고정 길이 배열([32]byte Memo·Symbol, [40]/[33]byte PubKey)은 숫자 배열로 직렬화된다
    return FIXED_BYTE_ARRAYS.has(key)
      ? `[${[...value].join(',')}]`
      : JSON.stringify(value.toString('base64'));
  }
  if (key === 'Orders') {
    return `[${(value as TxInfo[])
      .map(
        (o) =>
          `{${ORDER_FIELDS.map((f) => `"${f}":${jsonValue(f, o[f])}`).join(
            ',',
          )}}`,
      )
      .join(',')}]`;
  }
  if (key === 'L2TxAttributes') {
    const active = activeAttributes(value ?? new Map());
    if (active.length === 0) return 'null';
    return `{${active.map(([t, v]) => `"${t}":${v}`).join(',')}}`;
  }
  throw new Error(`❌ Cannot serialize Lighter tx field ${key}`);
}

function serializeTxInfo(txType: number, info: TxInfo): string {
  const fields = JSON_FIELDS[txType];
  if (!fields) throw new Error(`❌ Unsupported Lighter tx type: ${txType}`);
  return `{${fields
    .map((key) => `"${key}":${jsonValue(key, info[key])}`)
    .join(',')}}`;
}

/**
 * tx_info JSON 을 64비트 정수를 잃지 않고 읽는다 (모든 정수 → bigint).
 * 서버가 돌려주는 tx.info 를 다시 해시해 볼 때 쓴다.
 */
export function parseLighterTxInfo(json: string): TxInfo {
  // 값 자리에 있는 맨 정수만 문자열로 감싼다 (문자열 안의 숫자는 앞이 따옴표라 걸리지 않는다)
  const quoted = json.replace(
    /([:[,]\s*)(-?\d+)(?=\s*[,}\]])/g,
    (_m, pre, num) => `${pre}"#${num}"`,
  );
  const revive = (v: any): any => {
    if (typeof v === 'string') {
      return v.startsWith('#') && /^#-?\d+$/.test(v) ? BigInt(v.slice(1)) : v;
    }
    if (Array.isArray(v)) return v.map(revive);
    if (v && typeof v === 'object') {
      const out: TxInfo = {};
      for (const [k, val] of Object.entries(v)) out[k] = revive(val);
      return out;
    }
    return v;
  };
  return revive(JSON.parse(quoted));
}

/**
 * 파싱된 tx_info(필드명은 Go 구조체 그대로)로부터 서명 대상 해시(hex 80자)를 다시 계산한다.
 * 체인에 올라간 실제 트랜잭션의 hash 와 대조해 해시 배치가 서버와 같은지 검증하는 데 쓴다.
 */
export function hashLighterTxInfo(
  chainId: number,
  txType: number,
  parsed: TxInfo,
): string {
  const info: TxInfo = { ...parsed };
  // PubKey arrives as a number array (lighter-go ≥ 2d0bde5) or base64 (older signers / stored txs)
  const bytesOf = (v: unknown): Buffer =>
    Array.isArray(v) ? Buffer.from(v.map(Number)) : Buffer.from(String(v), 'base64');
  if (txType === LIGHTER_TX_TYPE.CHANGE_PUB_KEY) {
    info.PubKeyElems = [...fp5FromBytes(bytesOf(parsed.PubKey))];
  }
  if (txType === LIGHTER_TX_TYPE.CHANGE_ECDSA_PUB_KEY) {
    info.PubKey = bytesOf(parsed.PubKey);
  }
  const attrs: AttributeMap = new Map();
  for (const [k, v] of Object.entries(parsed.L2TxAttributes ?? {})) {
    attrs.set(Number(k), v as bigint);
  }
  info.L2TxAttributes = attrs;
  return fp5ToBytes(hashTxInfo(chainId, txType, info)).toString('hex');
}

// ─── 주문 정규화 · 검증 ───────────────────────────────────────────────

function normalizeOrder(o: LighterOrderParams): TxInfo {
  const marketIndex = toLighterInt(
    'marketIndex',
    o.marketIndex,
    0n,
    L.MAX_MARKET_INDEX,
  );
  if (marketIndex === L.NIL_MARKET_INDEX) {
    throw new Error('❌ Lighter marketIndex 255 is reserved (nil market)');
  }
  const reduceOnly = o.reduceOnly ? 1n : 0n;
  const baseAmount = toLighterInt(
    'baseAmount',
    o.baseAmount,
    0n,
    L.MAX_ORDER_BASE_AMOUNT,
  );
  // 수량 0 은 "포지션 전량"을 뜻하며 reduce-only 에서만 허용된다
  if (baseAmount === 0n && reduceOnly !== 1n) {
    throw new Error(
      '❌ Lighter baseAmount must be positive (0 needs reduceOnly)',
    );
  }
  return {
    MarketIndex: marketIndex,
    ClientOrderIndex: toLighterInt(
      'clientOrderIndex',
      o.clientOrderIndex ?? 0,
      0n,
      L.MAX_CLIENT_ORDER_INDEX,
    ),
    BaseAmount: baseAmount,
    Price: toLighterInt('price', o.price, 1n, L.MAX_ORDER_PRICE),
    IsAsk: o.isAsk ? 1n : 0n,
    Type: toLighterInt('type', o.type, 0n, BigInt(LIGHTER_ORDER_TYPE.TWAP)),
    TimeInForce: toLighterInt(
      'timeInForce',
      o.timeInForce,
      0n,
      BigInt(LIGHTER_TIME_IN_FORCE.POST_ONLY),
    ),
    ReduceOnly: reduceOnly,
    TriggerPrice: toLighterInt(
      'triggerPrice',
      o.triggerPrice ?? 0,
      0n,
      L.MAX_ORDER_PRICE,
    ),
    OrderExpiry: toLighterInt(
      'orderExpiry',
      o.orderExpiry ?? 0,
      0n,
      L.MAX_INT64,
    ),
  };
}

const T = LIGHTER_ORDER_TYPE;
const IOC = BigInt(LIGHTER_TIME_IN_FORCE.IMMEDIATE_OR_CANCEL);
const GTT = BigInt(LIGHTER_TIME_IN_FORCE.GOOD_TILL_TIME);

// 주문 종류별 TIF·만료·트리거 조합 규칙 (공식 서명기의 Validate 와 동일)
function assertOrderShape(
  o: TxInfo,
  allowed: 'any' | 'parent' | 'child',
): void {
  const type = Number(o.Type);
  const fail = (what: string) => {
    throw new Error(`❌ Lighter order rejected locally: ${what}`);
  };
  const isParentType = type === T.MARKET || type === T.LIMIT;
  const isChildType =
    type === T.STOP_LOSS ||
    type === T.TAKE_PROFIT ||
    type === T.STOP_LOSS_LIMIT ||
    type === T.TAKE_PROFIT_LIMIT;
  if (allowed === 'parent' && !isParentType)
    fail('parent must be limit/market');
  if (allowed === 'child' && !isChildType) fail('child must be TP/SL');

  switch (type) {
    case T.MARKET:
      if (o.TimeInForce !== IOC) fail('market order must be IOC');
      if (o.OrderExpiry !== 0n) fail('market order expiry must be 0');
      if (o.TriggerPrice !== 0n) fail('market order cannot have triggerPrice');
      break;
    case T.LIMIT:
      if (o.TriggerPrice !== 0n) fail('limit order cannot have triggerPrice');
      if (o.TimeInForce === IOC && o.OrderExpiry !== 0n) {
        fail('IOC limit order expiry must be 0');
      }
      if (o.TimeInForce !== IOC && o.OrderExpiry === 0n) {
        fail('resting limit order needs orderExpiry');
      }
      break;
    case T.STOP_LOSS:
    case T.TAKE_PROFIT:
      if (o.TimeInForce !== IOC) fail('TP/SL market order must be IOC');
      if (o.TriggerPrice === 0n) fail('TP/SL order needs triggerPrice');
      if (o.OrderExpiry === 0n) fail('TP/SL order needs orderExpiry');
      break;
    case T.STOP_LOSS_LIMIT:
    case T.TAKE_PROFIT_LIMIT:
      if (o.TriggerPrice === 0n) fail('TP/SL limit order needs triggerPrice');
      if (o.OrderExpiry === 0n) fail('TP/SL limit order needs orderExpiry');
      break;
    case T.TWAP:
      if (o.TimeInForce !== GTT) fail('TWAP order must be good-till-time');
      if (o.TriggerPrice !== 0n) fail('TWAP order cannot have triggerPrice');
      if (o.OrderExpiry === 0n) fail('TWAP order needs orderExpiry');
      break;
    default:
      fail(`unknown order type ${type}`);
  }
}

const isStopLoss = (o: TxInfo) =>
  Number(o.Type) === T.STOP_LOSS || Number(o.Type) === T.STOP_LOSS_LIMIT;
const isTakeProfit = (o: TxInfo) =>
  Number(o.Type) === T.TAKE_PROFIT || Number(o.Type) === T.TAKE_PROFIT_LIMIT;

function assertGroupedOrders(groupingType: number, orders: TxInfo[]): void {
  const fail = (what: string) => {
    throw new Error(`❌ Lighter grouped order rejected locally: ${what}`);
  };
  if (orders.length === 0 || orders.length > L.MAX_GROUPED_ORDERS) {
    fail('group must have 1-3 orders');
  }
  const seen = new Set<bigint>();
  for (const o of orders) {
    if (o.MarketIndex !== orders[0].MarketIndex) {
      fail('all orders must be on the same market');
    }
    if (o.ClientOrderIndex !== 0n) {
      if (seen.has(o.ClientOrderIndex)) fail('duplicate clientOrderIndex');
      seen.add(o.ClientOrderIndex);
    }
  }
  // TP 하나 + SL 하나
  const assertSiblings = (pair: TxInfo[]) => {
    if (pair.length !== 2) fail('expected exactly one TP and one SL');
    pair.forEach((o) => assertOrderShape(o, 'child'));
    if (!pair.some(isStopLoss) || !pair.some(isTakeProfit)) {
      fail('expected exactly one TP and one SL');
    }
  };

  switch (groupingType) {
    case LIGHTER_GROUPING_TYPE.ONE_CANCELS_THE_OTHER:
      if (orders.length !== 2) fail('OCO needs 2 orders');
      if (orders[0].BaseAmount !== orders[1].BaseAmount) {
        fail('OCO orders must have the same baseAmount');
      }
      if (orders[0].IsAsk !== orders[1].IsAsk) {
        fail('OCO orders must be on the same side');
      }
      if (orders[0].ReduceOnly !== 1n || orders[1].ReduceOnly !== 1n) {
        fail('OCO orders must be reduce-only');
      }
      if (orders[0].OrderExpiry !== orders[1].OrderExpiry) {
        fail('OCO orders must share orderExpiry');
      }
      assertSiblings(orders);
      break;
    case LIGHTER_GROUPING_TYPE.ONE_TRIGGERS_THE_OTHER:
      if (orders.length !== 2) fail('OTO needs 2 orders');
      if (orders[1].BaseAmount !== 0n) fail('OTO child baseAmount must be 0');
      if (orders[0].IsAsk === orders[1].IsAsk) {
        fail('OTO child must be on the opposite side');
      }
      if (
        orders[0].OrderExpiry !== 0n &&
        orders[0].OrderExpiry !== orders[1].OrderExpiry
      ) {
        fail('OTO orders must share orderExpiry');
      }
      assertOrderShape(orders[0], 'parent');
      assertOrderShape(orders[1], 'child');
      break;
    case LIGHTER_GROUPING_TYPE.ONE_TRIGGERS_A_ONE_CANCELS_THE_OTHER:
      if (orders.length !== 3) fail('OTOCO needs 3 orders');
      if (orders[1].BaseAmount !== 0n || orders[2].BaseAmount !== 0n) {
        fail('OTOCO child baseAmount must be 0');
      }
      if (
        orders[0].IsAsk === orders[1].IsAsk ||
        orders[0].IsAsk === orders[2].IsAsk
      ) {
        fail('OTOCO children must be on the opposite side');
      }
      if (orders[1].OrderExpiry !== orders[2].OrderExpiry) {
        fail('OTOCO children must share orderExpiry');
      }
      if (
        orders[0].OrderExpiry !== 0n &&
        orders[0].OrderExpiry !== orders[1].OrderExpiry
      ) {
        fail('OTOCO orders must share orderExpiry');
      }
      assertOrderShape(orders[0], 'parent');
      assertSiblings(orders.slice(1));
      break;
    default:
      fail(`unknown grouping type ${groupingType}`);
  }
}

// cancel/modify 의 Index 는 clientOrderIndex(1 ~ 2^48−1) 또는 서버 order_index(2^48 ~ 2^60−1)
const toOrderRef = (value: LighterInt): bigint =>
  toLighterInt('order index', value, 1n, L.MAX_ORDER_INDEX);

const toMarketIndex = (value: LighterInt): bigint => {
  const v = toLighterInt('marketIndex', value, 0n, L.MAX_MARKET_INDEX);
  if (v === L.NIL_MARKET_INDEX) {
    throw new Error('❌ Lighter marketIndex 255 is reserved (nil market)');
  }
  return v;
};

// added: binary-options operator helpers (lighter-go binary_options_operator_*.go Validate)
const boSlot = (value: number): bigint =>
  toLighterInt(
    'marketSlot',
    value,
    BigInt(L.MIN_BINARY_OPTIONS_MARKET_SLOT),
    BigInt(L.MAX_BINARY_OPTIONS_MARKET_SLOT),
  );

function boLimits(
  p: { minBaseAmount: LighterInt; minQuoteAmount: LighterInt; orderQuoteLimit: LighterInt; openInterestLimit: LighterInt },
  fail: (what: string) => never | void,
): TxInfo {
  const minBase = toLighterInt('minBaseAmount', p.minBaseAmount, 1n, L.MAX_ORDER_BASE_AMOUNT);
  const minQuote = toLighterInt('minQuoteAmount', p.minQuoteAmount, 1n, L.MAX_ORDER_QUOTE_AMOUNT);
  const orderQuoteLimit = toLighterInt('orderQuoteLimit', p.orderQuoteLimit, 0n, L.MAX_ORDER_QUOTE_AMOUNT);
  if (orderQuoteLimit < minQuote) fail('orderQuoteLimit must be ≥ minQuoteAmount');
  const openInterestLimit = toLighterInt('openInterestLimit', p.openInterestLimit, 0n, L.MAX_OPEN_INTEREST);
  if (openInterestLimit < orderQuoteLimit) fail('openInterestLimit must be ≥ orderQuoteLimit');
  return {
    MinBaseAmount: minBase,
    MinQuoteAmount: minQuote,
    OrderQuoteLimit: orderQuoteLimit,
    OpenInterestLimit: openInterestLimit,
  };
}

// ─── 키 유틸 ──────────────────────────────────────────────────────────

const strip0x = (hex: string): string =>
  hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;

function hexToBytes(name: string, hex: string, length: number): Buffer {
  const clean = strip0x(String(hex ?? '').trim());
  if (clean.length !== length * 2 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error(`❌ Lighter ${name} must be ${length} bytes of hex`);
  }
  return Buffer.from(clean, 'hex');
}

/** Key type from the private key length: 32 bytes = secp256k1 ECDSA, 40 bytes = Schnorr (lighter-go NewTxClient). */
export function lighterKeyTypeOf(privateKey: string): LighterKeyType {
  const len = strip0x(String(privateKey ?? '').trim()).length;
  if (len === 64) return 'ecdsa';
  if (len === 80) return 'schnorr';
  throw new Error('❌ Lighter API private key must be 32 bytes (ECDSA) or 40 bytes (Schnorr) of hex');
}

/**
 * API private key → public key as `apikeys` returns it (hex, no 0x): 40 bytes for Schnorr keys,
 * 33-byte compressed secp256k1 point for ECDSA keys.
 */
export function lighterPublicKeyFromPrivateKey(privateKey: string): string {
  if (lighterKeyTypeOf(privateKey) === 'ecdsa') {
    return strip0x(SigningKey.computePublicKey(hexPrivateKey(privateKey, 'Lighter API private key'), true));
  }
  const sk = scalarFromBytes(hexToBytes('API private key', privateKey, 40));
  if (sk === 0n) throw new Error('❌ Lighter API private key is zero');
  return fp5ToBytes(schnorrPublicKey(sk)).toString('hex');
}

/**
 * New API key pair (registration needs ChangePubKey / ChangeECDSAPubKey + the L1 wallet signature).
 * Default Schnorr: the docs say mainnet accepts only Schnorr keys until ECDSA support ships there
 * (developers/integration-guides/ecdsa-api-keys, "Testnet only for now"); the SDKs default to ECDSA.
 */
export function generateLighterApiKey(type: LighterKeyType = 'schnorr'): {
  privateKey: string;
  publicKey: string;
  keyType: LighterKeyType;
} {
  if (type === 'ecdsa') {
    for (;;) {
      const candidate = randomBytes(32);
      try {
        const key = new SigningKey(`0x${candidate.toString('hex')}`);
        const publicKey = key.compressedPublicKey; // throws for 0 / ≥ n
        return { privateKey: key.privateKey, publicKey, keyType: 'ecdsa' };
      } catch {
        // zero or ≥ curve order (probability ~2^-128): draw again
      }
    }
  }
  const sk = randomScalar();
  return {
    privateKey: `0x${scalarToBytes(sk).toString('hex')}`,
    publicKey: `0x${fp5ToBytes(schnorrPublicKey(sk)).toString('hex')}`,
    keyType: 'schnorr',
  };
}

/** secp256k1 digest an ECDSA API key signs: personal_sign (EIP-191) over the raw bytes / ASCII message. */
export function lighterEcdsaDigest(message: Uint8Array | string): string {
  return hashMessage(message);
}

/**
 * Verify a tx / auth signature. Schnorr: 40-byte public key, 80-byte signature over the hash.
 * ECDSA: 33-byte compressed key, 64-byte r‖s (or 80 bytes = 64 + 16 zero bytes, which the server also
 * accepts) over personal_sign(hash bytes).
 */
export function verifyLighterSignature(
  publicKeyHex: string,
  hashHex: string,
  signature: Uint8Array,
): boolean {
  const pkLen = strip0x(String(publicKeyHex ?? '').trim()).length;
  if (pkLen === 66) {
    const sig = Buffer.from(signature);
    if (sig.length === 80 && sig.subarray(64).some((b) => b !== 0)) return false;
    if (sig.length !== 64 && sig.length !== 80) return false;
    return ecdsaVerify(
      hexToBytes('public key', publicKeyHex, 33),
      lighterEcdsaDigest(hexToBytes('tx hash', hashHex, 40)),
      sig.subarray(0, 64),
    );
  }
  const pk = fp5FromBytes(hexToBytes('public key', publicKeyHex, 40));
  const msg = fp5FromBytes(hexToBytes('tx hash', hashHex, 40));
  return schnorrVerify(pk, msg, signatureFromBytes(signature));
}

/** Bytes of an auth-token message as Schnorr keys hash them: 8-byte little-endian chunks → Poseidon2. */
function authMessageHash(message: string): Fp5 {
  const bytes = Buffer.from(message, 'utf8');
  const elems: bigint[] = [];
  for (let i = 0; i < bytes.length; i += 8) {
    const chunk = Buffer.alloc(8);
    bytes.copy(chunk, 0, i, Math.min(i + 8, bytes.length));
    elems.push(chunk.readBigUInt64LE(0));
  }
  return poseidon2HashToFp5(elems);
}

/**
 * added: verify an auth token `{deadline}:{account}:{apiKeyIndex}:{sigHex}` against a public key
 * (Schnorr: Poseidon2 of the message bytes; ECDSA: personal_sign of the ASCII message).
 */
export function verifyLighterAuthToken(publicKeyHex: string, token: string): boolean {
  const i = token.lastIndexOf(':');
  if (i < 0) return false;
  const message = token.slice(0, i);
  const sig = Buffer.from(token.slice(i + 1), 'hex');
  if (!/^\d+:\d+:\d+$/.test(message)) return false;
  const pkLen = strip0x(String(publicKeyHex ?? '').trim()).length;
  if (pkLen === 66) {
    return sig.length === 64 && ecdsaVerify(hexToBytes('public key', publicKeyHex, 33), lighterEcdsaDigest(message), sig);
  }
  if (sig.length !== 80) return false;
  const pk = fp5FromBytes(hexToBytes('public key', publicKeyHex, 40));
  return schnorrVerify(pk, authMessageHash(message), signatureFromBytes(sig));
}

const SECP256K1_HALF_N = BigInt('0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0');

/** r‖s (low-s) against a compressed key: recover with both parities and compare. */
function ecdsaVerify(pubKey: Buffer, digest: string, rs: Buffer): boolean {
  const r = `0x${rs.subarray(0, 32).toString('hex')}`;
  const sv = BigInt(`0x${rs.subarray(32, 64).toString('hex')}`);
  if (sv === 0n || sv > SECP256K1_HALF_N) return false; // the circuit only takes low-s
  const want = `0x${pubKey.toString('hex')}`.toLowerCase();
  for (const v of [27, 28]) {
    try {
      const rec = SigningKey.recoverPublicKey(digest, Signature.from({ r, s: `0x${rs.subarray(32, 64).toString('hex')}`, v }));
      if (SigningKey.computePublicKey(rec, true).toLowerCase() === want) return true;
    } catch {
      // not a valid point for this parity
    }
  }
  return false;
}

// ─── L1(이더리움 지갑) 서명 본문 ──────────────────────────────────────

const hex16 = (v: bigint): string => `0x${v.toString(16).padStart(16, '0')}`;

const L1_FOOTER = 'Only sign this message for a trusted client!';

function l1MessageFor(
  chainId: number,
  txType: number,
  info: TxInfo,
): string | undefined {
  if (txType === LIGHTER_TX_TYPE.CHANGE_PUB_KEY) {
    return [
      'Register Lighter Account',
      '',
      `pubkey: 0x${(info.PubKey as Buffer).toString('hex')}`,
      `nonce: ${hex16(info.Nonce)}`,
      `account index: ${hex16(info.AccountIndex)}`,
      `api key index: ${hex16(info.ApiKeyIndex)}`,
      L1_FOOTER,
    ].join('\n');
  }
  if (txType === LIGHTER_TX_TYPE.CHANGE_ECDSA_PUB_KEY) {
    // added: lighter-go TemplateChangeECDSAPubKey — expiry and chain id, and no trusted-client footer
    return [
      'Register Lighter Account',
      '',
      `pubkey: 0x${(info.PubKey as Buffer).toString('hex')}`,
      `nonce: ${hex16(info.Nonce)}`,
      `account index: ${hex16(info.AccountIndex)}`,
      `api key index: ${hex16(info.ApiKeyIndex)}`,
      `expired at: ${hex16(info.ExpiredAt)}`,
      `chainId: ${hex16(BigInt(chainId))}`,
    ].join('\n');
  }
  if (txType === LIGHTER_TX_TYPE.TRANSFER) {
    return [
      'Transfer',
      '',
      `nonce: ${hex16(info.Nonce)}`,
      `from: ${hex16(info.FromAccountIndex)} (route ${hex16(
        info.FromRouteType,
      )})`,
      `api key: ${hex16(info.ApiKeyIndex)}`,
      `to: ${hex16(info.ToAccountIndex)} (route ${hex16(info.ToRouteType)})`,
      `asset: ${hex16(info.AssetIndex)}`,
      `amount: ${hex16(info.Amount)}`,
      `fee: ${hex16(info.USDCFee)}`,
      `chainId: ${hex16(BigInt(chainId))}`,
      `memo: ${(info.Memo as Buffer).toString('hex')}`,
      L1_FOOTER,
    ].join('\n');
  }
  if (txType === LIGHTER_TX_TYPE.APPROVE_INTEGRATOR) {
    return [
      'Approve Integrator',
      '',
      `nonce: ${hex16(info.Nonce)}`,
      `account index: ${hex16(info.AccountIndex)}`,
      `api key index: ${hex16(info.ApiKeyIndex)}`,
      `integrator account index: ${hex16(info.IntegratorAccountIndex)}`,
      `max perps taker fee: ${hex16(info.MaxPerpsTakerFee)}`,
      `max perps maker fee: ${hex16(info.MaxPerpsMakerFee)}`,
      `max spot taker fee: ${hex16(info.MaxSpotTakerFee)}`,
      `max spot maker fee: ${hex16(info.MaxSpotMakerFee)}`,
      `approval expiry: ${hex16(info.ApprovalExpiry)}`,
      `chainId: ${hex16(BigInt(chainId))}`,
      L1_FOOTER,
    ].join('\n');
  }
  return undefined;
}

/**
 * L1 지갑 서명(personal_sign, 0x + 130자)을 tx_info 에 끼워 넣는다.
 * tx_info 는 이 모듈이 고정 형식으로 만든 것이므로 빈 자리표시자를 정확히 한 번 치환한다.
 */
export function attachLighterL1Signature(
  tx: LighterSignedTx,
  l1Signature: string,
): LighterSignedTx {
  if (!/^0x[0-9a-fA-F]{130}$/.test(l1Signature)) {
    throw new Error('❌ Lighter L1 signature must be 65 bytes of 0x-hex');
  }
  const placeholder = '"L1Sig":""';
  const first = tx.txInfo.indexOf(placeholder);
  if (first < 0 || tx.txInfo.indexOf(placeholder, first + 1) >= 0) {
    throw new Error('❌ Lighter tx has no empty L1Sig slot to fill');
  }
  return {
    ...tx,
    txInfo: tx.txInfo.replace(placeholder, `"L1Sig":"${l1Signature}"`),
  };
}

// ─── 서명기 ───────────────────────────────────────────────────────────

/** 기본 유효 시한: 10분 − 1초 (공식 SDK 와 동일) */
const DEFAULT_TX_TTL_MS = 10 * 60_000 - 1000;

export interface LighterSignerConfig {
  /**
   * API private key (hex, 0x allowed). Not the Ethereum wallet key. 40 bytes = Schnorr key,
   * 32 bytes = secp256k1 ECDSA key (picked by length, as lighter-go NewTxClient does).
   */
  privateKey: string;
  chainId: number;
  accountIndex: LighterInt;
  apiKeyIndex: number;
}

/** (계정, API 키) 한 쌍에 묶인 서명기. 네트워크를 쓰지 않는다 — 논스는 호출자가 넘긴다 */
export class LighterSigner {
  // #private 이라 JSON.stringify·console.log 로 새지 않는다
  readonly #sk?: bigint;
  readonly #ecdsa?: SigningKey;
  /** 'schnorr' (80-byte signatures) or 'ecdsa' (64-byte r‖s over personal_sign of the 40-byte hash) */
  readonly keyType: LighterKeyType;
  /** hex without 0x, as apikeys returns it: 80 chars (Schnorr) or 66 chars (compressed ECDSA) */
  readonly publicKey: string;
  readonly chainId: number;
  readonly accountIndex: bigint;
  readonly apiKeyIndex: number;

  constructor(config: LighterSignerConfig) {
    // 연산이 레퍼런스 벡터와 어긋난 상태로는 어떤 서명도 만들지 않는다 (Poseidon2 해시는 두 키 종류 모두 쓴다)
    assertCryptoSelfTest();
    this.keyType = lighterKeyTypeOf(config.privateKey);
    if (this.keyType === 'ecdsa') {
      const hex = `0x${hexToBytes('API private key', config.privateKey, 32).toString('hex')}`;
      let key: SigningKey;
      let pub: string;
      try {
        key = new SigningKey(hex);
        pub = key.compressedPublicKey; // ethers validates 0 < key < n lazily, here
      } catch {
        throw new Error('❌ Lighter API private key is not a valid secp256k1 scalar');
      }
      this.#ecdsa = key;
      this.publicKey = strip0x(pub);
    } else {
      const sk = scalarFromBytes(hexToBytes('API private key', config.privateKey, 40));
      if (sk === 0n || sk >= EC_ORDER) {
        throw new Error('❌ Lighter API private key is not a valid scalar');
      }
      this.#sk = sk;
      this.publicKey = fp5ToBytes(schnorrPublicKey(sk)).toString('hex');
    }
    if (!Number.isInteger(config.chainId) || config.chainId <= 0) {
      throw new Error(`❌ Lighter chainId is invalid: ${config.chainId}`);
    }
    this.chainId = config.chainId;
    // 0 은 트레저리 시스템 계정 — 사용자 계정 인덱스가 될 수 없다.
    // 잘못된 값을 오류에 그대로 싣지 않는다 (키를 엉뚱한 자리에 넣었을 때 로그로 새지 않게)
    const identity = (
      name: string,
      value: LighterInt,
      min: bigint,
      max: bigint,
    ): bigint => {
      try {
        return toLighterInt(name, value, min, max);
      } catch {
        throw new Error(`❌ Lighter ${name} must be an integer ${min}-${max}`);
      }
    };
    this.accountIndex = identity(
      'accountIndex',
      config.accountIndex,
      1n,
      L.MAX_ACCOUNT_INDEX,
    );
    this.apiKeyIndex = Number(
      identity(
        'apiKeyIndex',
        config.apiKeyIndex,
        0n,
        BigInt(L.MAX_API_KEY_INDEX),
      ),
    );
  }

  /** 직렬화해도 개인키는 나가지 않는다 (bigint 필드 때문에 JSON.stringify 가 터지는 것도 막는다) */
  toJSON(): Record<string, unknown> {
    return {
      keyType: this.keyType,
      publicKey: this.publicKey,
      chainId: this.chainId,
      accountIndex: this.accountIndex.toString(),
      apiKeyIndex: this.apiKeyIndex,
    };
  }

  /** Signature over a 40-byte Poseidon2 tx hash: Schnorr (80 bytes) or ECDSA r‖s (64 bytes, low-s). */
  private signHash(hash: Fp5): Buffer {
    if (this.#ecdsa) return this.ecdsaSign(lighterEcdsaDigest(fp5ToBytes(hash)));
    return signatureToBytes(schnorrSign(hash, this.#sk as bigint));
  }

  private ecdsaSign(digest: string): Buffer {
    const sig = (this.#ecdsa as SigningKey).sign(digest);
    // ethers signs low-s (canonical); the circuit rejects high-s and the server rejects 65-byte signatures
    return Buffer.concat([Buffer.from(getBytes(sig.r)), Buffer.from(getBytes(sig.s))]);
  }

  private head(opts: LighterTxOptions, accountKey = 'AccountIndex'): TxInfo {
    if (opts.nonce === undefined || opts.nonce === null) {
      throw new Error('❌ Lighter tx needs an explicit nonce');
    }
    return {
      [accountKey]: this.accountIndex,
      ApiKeyIndex: BigInt(this.apiKeyIndex),
      Nonce: toLighterInt('nonce', opts.nonce, 0n, L.MAX_TIMESTAMP),
      ExpiredAt: toLighterInt(
        'expiredAt',
        opts.expiredAt ?? Date.now() + DEFAULT_TX_TTL_MS,
        0n,
        L.MAX_TIMESTAMP,
      ),
    };
  }

  private finalize(txType: number, info: TxInfo): LighterSignedTx {
    const hash = hashTxInfo(this.chainId, txType, info);
    info.Sig = this.signHash(hash);
    return {
      txType,
      txInfo: serializeTxInfo(txType, info),
      txHash: fp5ToBytes(hash).toString('hex'),
      nonce: info.Nonce,
      messageToSign: l1MessageFor(this.chainId, txType, info),
    };
  }

  // ── 주문 ──

  signCreateOrder(
    order: LighterOrderParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    const o = normalizeOrder(order);
    assertOrderShape(o, 'any');
    return this.finalize(LIGHTER_TX_TYPE.CREATE_ORDER, {
      ...this.head(opts),
      ...o,
      L2TxAttributes: buildAttributes(opts, 'order'),
    });
  }

  /** OTO / OCO / OTOCO — 진입과 TP·SL 을 한 트랜잭션으로 */
  signCreateGroupedOrders(
    groupingType: number,
    orders: LighterOrderParams[],
    opts: LighterTxOptions,
  ): LighterSignedTx {
    const normalized = orders.map(normalizeOrder);
    assertGroupedOrders(groupingType, normalized);
    return this.finalize(LIGHTER_TX_TYPE.CREATE_GROUPED_ORDERS, {
      ...this.head(opts),
      GroupingType: BigInt(groupingType),
      Orders: normalized,
      L2TxAttributes: buildAttributes(opts, 'order'),
    });
  }

  signCancelOrder(
    params: LighterCancelOrderParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.CANCEL_ORDER, {
      ...this.head(opts),
      MarketIndex: toMarketIndex(params.marketIndex),
      Index: toOrderRef(params.index),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /** 전량 취소. 마켓을 한정하려면 opts.cancelAllMarketIndex (즉시 취소에서만) */
  signCancelAllOrders(
    params: LighterCancelAllParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    const tif = Number(
      toLighterInt(
        'cancel-all timeInForce',
        params.timeInForce,
        0n,
        BigInt(LIGHTER_CANCEL_ALL_TIF.ABORT),
      ),
    );
    const time = toLighterInt(
      'cancel-all time',
      params.time ?? 0,
      0n,
      L.MAX_INT64,
    );
    if (tif === LIGHTER_CANCEL_ALL_TIF.SCHEDULED) {
      if (time === 0n) {
        throw new Error('❌ Lighter scheduled cancel-all needs a future time');
      }
    } else if (time !== 0n) {
      throw new Error('❌ Lighter cancel-all time must be 0 unless scheduled');
    }
    const attrs = buildAttributes(opts, 'cancelAll');
    if (
      attrs.has(LIGHTER_TX_ATTRIBUTE.CANCEL_ALL_MARKET_INDEX) &&
      tif !== LIGHTER_CANCEL_ALL_TIF.IMMEDIATE
    ) {
      throw new Error(
        '❌ Lighter per-market cancel-all cannot be scheduled (immediate only)',
      );
    }
    return this.finalize(LIGHTER_TX_TYPE.CANCEL_ALL_ORDERS, {
      ...this.head(opts),
      TimeInForce: BigInt(tif),
      Time: time,
      L2TxAttributes: attrs,
    });
  }

  signModifyOrder(
    params: LighterModifyOrderParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.MODIFY_ORDER, {
      ...this.head(opts),
      MarketIndex: toMarketIndex(params.marketIndex),
      Index: toOrderRef(params.index),
      BaseAmount: toLighterInt(
        'baseAmount',
        params.baseAmount,
        0n,
        L.MAX_ORDER_BASE_AMOUNT,
      ),
      Price: toLighterInt('price', params.price, 1n, L.MAX_ORDER_PRICE),
      TriggerPrice: toLighterInt(
        'triggerPrice',
        params.triggerPrice ?? 0,
        0n,
        L.MAX_ORDER_PRICE,
      ),
      L2TxAttributes: buildAttributes(opts, 'modify'),
    });
  }

  // ── 레버리지 · 증거금 ──

  signUpdateLeverage(
    params: LighterUpdateLeverageParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.UPDATE_LEVERAGE, {
      ...this.head(opts),
      MarketIndex: toMarketIndex(params.marketIndex),
      InitialMarginFraction: toLighterInt(
        'initialMarginFraction',
        params.initialMarginFraction,
        1n,
        BigInt(L.MARGIN_FRACTION_TICK),
      ),
      MarginMode: toLighterInt(
        'marginMode',
        params.marginMode,
        0n,
        BigInt(LIGHTER_MARGIN_MODE.ISOLATED),
      ),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  signUpdateMargin(
    params: LighterUpdateMarginParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.UPDATE_MARGIN, {
      ...this.head(opts),
      MarketIndex: toMarketIndex(params.marketIndex),
      USDCAmount: toLighterInt(
        'usdcAmount',
        params.usdcAmount,
        1n,
        L.MAX_EXCHANGE_USDC,
      ),
      Direction: toLighterInt(
        'margin direction',
        params.direction,
        0n,
        BigInt(LIGHTER_MARGIN_DIRECTION.ADD),
      ),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  // ── 자금 이동 ──

  /**
   * 계정 간 이체. 같은 L1 주인의 계정끼리는 API 키 서명만으로 되고,
   * 다른 주인에게 보낼 때는 messageToSign 에 L1 지갑 서명을 붙여야 한다 (attachLighterL1Signature).
   */
  signTransfer(
    params: LighterTransferParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    const route = (name: string, v: number) =>
      toLighterInt(name, v, 0n, BigInt(LIGHTER_ROUTE_TYPE.SPOT));
    return this.finalize(LIGHTER_TX_TYPE.TRANSFER, {
      ...this.head(opts, 'FromAccountIndex'),
      ToAccountIndex: toLighterInt(
        'toAccountIndex',
        params.toAccountIndex,
        0n,
        L.MAX_ACCOUNT_INDEX,
      ),
      AssetIndex: toLighterInt(
        'assetIndex',
        params.assetIndex,
        1n,
        BigInt(L.MAX_ASSET_INDEX),
      ),
      FromRouteType: route('fromRouteType', params.fromRouteType),
      ToRouteType: route('toRouteType', params.toRouteType),
      Amount: toLighterInt('amount', params.amount, 1n, L.MAX_EXCHANGE_USDC),
      USDCFee: toLighterInt('usdcFee', params.usdcFee, 0n, L.MAX_EXCHANGE_USDC),
      Memo: params.memo
        ? hexToBytes('transfer memo', params.memo, 32)
        : Buffer.alloc(32),
      L1Sig: '',
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /** 출금 (계정을 만든 L1 주소로만 나가는 일반 출금 — API 키 서명만 필요) */
  signWithdraw(
    params: LighterWithdrawParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.WITHDRAW, {
      ...this.head(opts, 'FromAccountIndex'),
      AssetIndex: toLighterInt(
        'assetIndex',
        params.assetIndex,
        1n,
        BigInt(L.MAX_ASSET_INDEX),
      ),
      RouteType: toLighterInt(
        'routeType',
        params.routeType,
        0n,
        BigInt(LIGHTER_ROUTE_TYPE.SPOT),
      ),
      Amount: toLighterInt('amount', params.amount, 1n, L.MAX_EXCHANGE_USDC),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  // ── 계정 ──

  /** 서브계정 생성 (마스터 계정에서만) */
  signCreateSubAccount(opts: LighterTxOptions): LighterSignedTx {
    if (this.accountIndex > L.MAX_MASTER_ACCOUNT_INDEX) {
      throw new Error(
        '❌ Lighter sub-accounts can only be created by a master',
      );
    }
    return this.finalize(LIGHTER_TX_TYPE.CREATE_SUB_ACCOUNT, {
      ...this.head(opts),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /**
   * API 키 등록/교체. 등록하려는 **새 키로** 서명하고, messageToSign 에 L1 지갑 서명을 붙여 보낸다.
   * @param newPublicKey 등록할 공개키 (hex 80자). 보통 이 서명기 자신의 publicKey
   */
  signChangePubKey(
    newPublicKey: string,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    // lighter-go ConstructChangePubKeyTx: "key must be of type Schnorr to sign ChangePubKeyTx"
    if (this.keyType !== 'schnorr') {
      throw new Error('❌ Lighter ChangePubKey registers Schnorr keys — use signChangeECDSAPubKey for an ECDSA key');
    }
    const pubKey = hexToBytes('public key', newPublicKey, 40);
    return this.finalize(LIGHTER_TX_TYPE.CHANGE_PUB_KEY, {
      ...this.head(opts),
      PubKey: pubKey,
      PubKeyElems: [...fp5FromBytes(pubKey)],
      L1Sig: '',
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /**
   * added: ChangeECDSAPubKey (54) — registers a 33-byte compressed secp256k1 key. Signed by the **new**
   * ECDSA key (this signer) plus the L1 wallet over messageToSign. `02` + 32 zero bytes revokes the slot.
   */
  signChangeECDSAPubKey(newPublicKey: string, opts: LighterTxOptions): LighterSignedTx {
    if (this.keyType !== 'ecdsa') {
      throw new Error('❌ Lighter ChangeECDSAPubKey must be signed by an ECDSA key (lighter-go ConstructChangeECDSAPubKeyTx)');
    }
    const pubKey = hexToBytes('ECDSA public key', newPublicKey, 33);
    const isZero = pubKey[0] === 0x02 && pubKey.subarray(1).every((b) => b === 0);
    if (!isZero) {
      try {
        SigningKey.computePublicKey(`0x${pubKey.toString('hex')}`, true);
      } catch {
        throw new Error('❌ Lighter ECDSA public key is not a compressed secp256k1 point');
      }
    }
    return this.finalize(LIGHTER_TX_TYPE.CHANGE_ECDSA_PUB_KEY, {
      ...this.head(opts),
      PubKey: pubKey,
      L1Sig: '',
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /** 계정 거래 모드 (0 = Classic, 1 = Unified) */
  signUpdateAccountConfig(
    accountTradingMode: number,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.UPDATE_ACCOUNT_CONFIG, {
      ...this.head(opts),
      AccountTradingMode: toLighterInt('accountTradingMode', accountTradingMode, 0n, 1n),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /** 자산을 증거금으로 쓸지 (Unified 모드. 0 = 끔, 1 = 켬) */
  signUpdateAccountAssetConfig(
    assetIndex: number,
    assetMarginMode: number,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.UPDATE_ACCOUNT_ASSET_CONFIG, {
      ...this.head(opts),
      AssetIndex: toLighterInt(
        'assetIndex',
        assetIndex,
        1n,
        BigInt(L.MAX_ASSET_INDEX),
      ),
      AssetMarginMode: toLighterInt('assetMarginMode', assetMarginMode, 0n, 1n),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /** 파트너(빌더) 수수료 승인. 수수료가 0 이 아니면 L1 지갑 서명도 필요하다 */
  signApproveIntegrator(
    params: LighterApproveIntegratorParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    const fee = (name: string, v: number) =>
      toLighterInt(name, v, 0n, BigInt(L.FEE_TICK));
    // lighter-go: ApprovalExpiry 0 is only valid for a revocation (all max fees 0)
    const allFeesZero = [params.maxPerpsTakerFee, params.maxPerpsMakerFee, params.maxSpotTakerFee, params.maxSpotMakerFee].every(
      (f) => BigInt(f) === 0n,
    );
    if (!allFeesZero && BigInt(params.approvalExpiry) === 0n) {
      throw new Error('❌ Lighter integrator approval with fees needs an approvalExpiry (0 only revokes)');
    }
    return this.finalize(LIGHTER_TX_TYPE.APPROVE_INTEGRATOR, {
      ...this.head(opts),
      IntegratorAccountIndex: toLighterInt(
        'integratorAccountIndex',
        params.integratorAccountIndex,
        0n,
        L.MAX_ACCOUNT_INDEX,
      ),
      MaxPerpsTakerFee: fee('maxPerpsTakerFee', params.maxPerpsTakerFee),
      MaxPerpsMakerFee: fee('maxPerpsMakerFee', params.maxPerpsMakerFee),
      MaxSpotTakerFee: fee('maxSpotTakerFee', params.maxSpotTakerFee),
      MaxSpotMakerFee: fee('maxSpotMakerFee', params.maxSpotMakerFee),
      ApprovalExpiry: toLighterInt(
        'approvalExpiry',
        params.approvalExpiry,
        0n,
        L.MAX_TIMESTAMP,
      ),
      L1Sig: '',
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  // ── added: public pools (lighter-go Validate rules) ──

  /** CreatePublicPool (10) — master accounts only; creation is whitelisted by Lighter */
  signCreatePublicPool(
    params: LighterCreatePublicPoolParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    if (this.accountIndex > L.MAX_MASTER_ACCOUNT_INDEX) {
      throw new Error('❌ Lighter public pools can only be created by a master account');
    }
    return this.finalize(LIGHTER_TX_TYPE.CREATE_PUBLIC_POOL, {
      ...this.head(opts),
      OperatorFee: toLighterInt('operatorFee', params.operatorFee, 0n, BigInt(L.FEE_TICK)),
      InitialTotalShares: toLighterInt(
        'initialTotalShares',
        params.initialTotalShares,
        1n,
        L.MAX_INITIAL_TOTAL_SHARES,
      ),
      MinOperatorShareRate: toLighterInt(
        'minOperatorShareRate',
        params.minOperatorShareRate,
        0n,
        BigInt(L.SHARE_TICK),
      ),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /** UpdatePublicPool (11) — status 0 active / 1 frozen, operator fee, min operator share */
  signUpdatePublicPool(
    params: LighterUpdatePublicPoolParams,
    opts: LighterTxOptions,
  ): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.UPDATE_PUBLIC_POOL, {
      ...this.head(opts),
      PublicPoolIndex: toLighterInt('publicPoolIndex', params.publicPoolIndex, 0n, L.MAX_ACCOUNT_INDEX),
      Status: toLighterInt('pool status', params.status, 0n, 1n),
      OperatorFee: toLighterInt('operatorFee', params.operatorFee, 0n, BigInt(L.FEE_TICK)),
      MinOperatorShareRate: toLighterInt(
        'minOperatorShareRate',
        params.minOperatorShareRate,
        0n,
        BigInt(L.SHARE_TICK),
      ),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /** MintShares (18) — deposit USDC into a public pool (incl. LLP) for shares */
  signMintShares(params: LighterPoolSharesParams, opts: LighterTxOptions): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.MINT_SHARES, this.poolSharesInfo(params, opts));
  }

  /** BurnShares (19) — redeem pool shares */
  signBurnShares(params: LighterPoolSharesParams, opts: LighterTxOptions): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.BURN_SHARES, this.poolSharesInfo(params, opts));
  }

  private poolSharesInfo(params: LighterPoolSharesParams, opts: LighterTxOptions): TxInfo {
    return {
      ...this.head(opts),
      // pools are sub-accounts: lighter-go rejects PublicPoolIndex < MinSubAccountIndex (2^47)
      PublicPoolIndex: toLighterInt('publicPoolIndex', params.publicPoolIndex, L.MIN_SUB_ACCOUNT_INDEX, L.MAX_ACCOUNT_INDEX),
      ShareAmount: toLighterInt('shareAmount', params.shareAmount, 1n, L.MAX_POOL_SHARES_TO_MINT_OR_BURN),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    };
  }

  // ── added: LIT staking (lighter-go stake_assets.go / unstake_assets.go) ──

  /** StakeAssets (35) — stake into a staking pool (publicPoolsMetadata filter=stake) for shares */
  signStakeAssets(params: LighterStakingParams, opts: LighterTxOptions): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.STAKE_ASSETS, this.stakingInfo(params, opts));
  }

  /** UnstakeAssets (36) — redeem staking-pool shares */
  signUnstakeAssets(params: LighterStakingParams, opts: LighterTxOptions): LighterSignedTx {
    return this.finalize(LIGHTER_TX_TYPE.UNSTAKE_ASSETS, this.stakingInfo(params, opts));
  }

  private stakingInfo(params: LighterStakingParams, opts: LighterTxOptions): TxInfo {
    return {
      ...this.head(opts),
      StakingPoolIndex: toLighterInt('stakingPoolIndex', params.stakingPoolIndex, L.MIN_SUB_ACCOUNT_INDEX, L.MAX_ACCOUNT_INDEX),
      ShareAmount: toLighterInt('shareAmount', params.shareAmount, 1n, L.MAX_STAKING_SHARES_TO_MINT_OR_BURN),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    };
  }

  // ── added: binary-options market operators (lighter-go binary_options_operator_*.go Validate) ──

  /** L2CreateMarket (49) on an assigned slot (1000–2000). Multipliers derived as the SDK does. */
  signBinaryOptionsCreateMarket(p: LighterBoCreateMarketParams, opts: LighterTxOptions): LighterSignedTx {
    const fail = (what: string) => {
      throw new Error(`❌ Lighter binary options market rejected locally: ${what}`);
    };
    const slot = boSlot(p.marketSlot);
    const sizeDecimals = Number(toLighterInt('sizeDecimals', p.sizeDecimals, 0n, U8_MAX));
    const priceDecimals = Number(toLighterInt('priceDecimals', p.priceDecimals, 0n, U8_MAX));
    // 10^(12 − size − price): quote amounts are USDC (6 decimals) × the collateral multiplier (6 decimals)
    const exp = 12 - sizeDecimals - priceDecimals;
    const quoteMul = exp < 0 ? 0n : 10n ** BigInt(exp);
    const settlementCap = toLighterInt('settlementCap', p.settlementCap, 1n, L.MAX_ORDER_PRICE);
    const sizeMul = settlementCap * quoteMul;
    const FT = BigInt(L.FEE_TICK);
    if (quoteMul === 0n || quoteMul > L.MAX_EXTENSION_MULTIPLIER || quoteMul % FT !== 0n) {
      fail('sizeDecimals + priceDecimals must be ≤ 6 (quote extension multiplier is 10^(12 − size − price), a multiple of 1e6)');
    }
    if (sizeMul > L.MAX_EXTENSION_MULTIPLIER || sizeMul % FT !== 0n) fail('settlementCap × quote multiplier is out of range');
    const start = toLighterInt('startTimestamp', p.startTimestamp, 0n, L.MAX_TIMESTAMP);
    const end = toLighterInt('endTimestamp', p.endTimestamp, 0n, L.MAX_TIMESTAMP);
    if (start >= end) fail('startTimestamp must be before endTimestamp');
    const settlementType = toLighterInt('settlementType', p.settlementType, 0n, 1n);
    const defaultPrice = toLighterInt('defaultPrice', p.defaultPrice, 0n, L.MAX_ORDER_PRICE);
    if (defaultPrice > settlementCap) fail('defaultPrice must be ≤ settlementCap');
    const limits = boLimits(p, fail);
    const symbol = Buffer.from(String(p.symbol ?? ''), 'utf8');
    // lighter-go ConstructBinaryOptionsOperatorCreateMarketTx: len(symbol) < 32 bytes (NUL-padded [32]byte)
    if (symbol.length >= 32) fail('symbol must be at most 31 bytes');
    const symbolBytes = Buffer.alloc(32);
    symbol.copy(symbolBytes);
    return this.finalize(LIGHTER_TX_TYPE.BINARY_OPTIONS_CREATE_MARKET, {
      ...this.head(opts),
      MarketIndex: slot,
      MarketType: 2n, // MarketTypeBinaryOptions
      BaseAssetId: 3n, // USDC
      QuoteAssetId: 3n,
      StartTimestamp: start,
      EndTimestamp: end,
      SizeExtensionMultiplier: sizeMul,
      QuoteExtensionMultiplier: quoteMul,
      SettlementCap: settlementCap,
      SettlementType: settlementType,
      DefaultPrice: defaultPrice,
      TakerFee: toLighterInt('takerFee', p.takerFee, 0n, FT),
      MakerFee: toLighterInt('makerFee', p.makerFee, 0n, FT),
      ...limits,
      IsFrozen: p.isFrozen ? 1n : 0n,
      Symbol: symbolBytes,
      SizeDecimals: BigInt(sizeDecimals),
      PriceDecimals: BigInt(priceDecimals),
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /** L2UpdateMarket (52): fees, limits, trading window (before start), freeze. Binary-options slots only here. */
  signBinaryOptionsUpdateMarket(p: LighterBoUpdateMarketParams, opts: LighterTxOptions): LighterSignedTx {
    const fail = (what: string) => {
      throw new Error(`❌ Lighter binary options market update rejected locally: ${what}`);
    };
    const start = toLighterInt('startTimestamp', p.startTimestamp, 0n, L.MAX_TIMESTAMP);
    const end = toLighterInt('endTimestamp', p.endTimestamp, 0n, L.MAX_TIMESTAMP);
    if (start >= end) fail('startTimestamp must be before endTimestamp');
    const FT = BigInt(L.FEE_TICK);
    const liquidationFee = toLighterInt('liquidationFee', p.liquidationFee ?? 0, 0n, 0n); // must be 0 off perps
    return this.finalize(LIGHTER_TX_TYPE.BINARY_OPTIONS_UPDATE_MARKET, {
      ...this.head(opts),
      MarketIndex: boSlot(p.marketSlot),
      PublicMarketIndex: toMarketIndex(p.marketIndex),
      StartTimestamp: start,
      EndTimestamp: end,
      TakerFee: toLighterInt('takerFee', p.takerFee, 0n, FT),
      MakerFee: toLighterInt('makerFee', p.makerFee, 0n, FT),
      LiquidationFee: liquidationFee,
      ...boLimits(p, fail),
      IsFrozen: p.isFrozen ? 1n : 0n,
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  /** L2SettleMarket (50): settlement price in ticks, or a refund at the default price (price must be 0). */
  signBinaryOptionsSettleMarket(p: LighterBoSettleMarketParams, opts: LighterTxOptions): LighterSignedTx {
    const settlementPrice = toLighterInt('settlementPrice', p.settlementPrice, 0n, L.MAX_ORDER_PRICE);
    if (p.isRefund && settlementPrice !== 0n) {
      throw new Error('❌ Lighter binary options refund needs settlementPrice 0');
    }
    return this.finalize(LIGHTER_TX_TYPE.BINARY_OPTIONS_SETTLE_MARKET, {
      ...this.head(opts),
      MarketIndex: boSlot(p.marketSlot),
      PublicMarketIndex: toMarketIndex(p.marketIndex),
      SettlementPrice: settlementPrice,
      IsRefund: p.isRefund ? 1n : 0n,
      L2TxAttributes: buildAttributes(opts, 'basic'),
    });
  }

  // ── 인증 토큰 ──

  /**
   * 조회용 인증 토큰: "{만료초}:{계정}:{API키}:{서명hex}". REST 는 Authorization 헤더,
   * WebSocket 은 구독 메시지의 auth 필드에 넣는다. 서버가 받는 최대 유효 기간은 8시간.
   * @param deadlineSec 만료 시각 (유닉스 **초**)
   */
  createAuthToken(deadlineSec: number): string {
    if (!Number.isSafeInteger(deadlineSec) || deadlineSec <= 0) {
      throw new Error(
        `❌ Lighter auth token deadline is invalid: ${deadlineSec}`,
      );
    }
    const message = `${deadlineSec}:${this.accountIndex}:${this.apiKeyIndex}`;
    if (this.#ecdsa) {
      // ECDSA key: personal_sign of the ASCII message, 64-byte r‖s in hex without 0x (docs: ecdsa-api-keys#auth-tokens)
      return `${message}:${this.ecdsaSign(lighterEcdsaDigest(message)).toString('hex')}`;
    }
    // 메시지 바이트를 8바이트씩 리틀엔디언 체 원소로 (마지막 조각은 0 으로 채움)
    const sig = schnorrSign(authMessageHash(message), this.#sk as bigint);
    return `${message}:${signatureToBytes(sig).toString('hex')}`;
  }
}

// ─── added: L1-signed REST helpers ────────────────────────────────────

/**
 * setApiKeyRestrictions message (personal_sign, EIP-191). market_ids / series / allowed_ips must be the
 * exact JSON strings sent in the form. Docs: developers/integration-guides/api-keys#signing-message
 */
export function buildApiKeyRestrictionsMessage(p: {
  accountIndex: LighterInt;
  apiKeyIndex: number;
  publicKey: string;
  marketIds: string;
  series: string;
  allowedIps: string;
  validUntil: LighterInt;
  timestamp: LighterInt;
  chainId: number;
}): string {
  const h = (name: string, v: LighterInt) => hex16(toLighterInt(name, v, 0n, L.MAX_INT64));
  return [
    'Set API Key Restrictions',
    '',
    `account index: ${h('accountIndex', p.accountIndex)}`,
    `api key index: ${h('apiKeyIndex', p.apiKeyIndex)}`,
    `pubkey: 0x${strip0x(p.publicKey).toLowerCase()}`,
    `market ids: ${p.marketIds}`,
    `series: ${p.series || '[]'}`,
    `allowed ips: ${p.allowedIps || '[]'}`,
    `valid until: ${h('validUntil', p.validUntil)}`,
    `timestamp: ${h('timestamp', p.timestamp)}`,
    `chainId: ${h('chainId', p.chainId)}`,
    L1_FOOTER,
  ].join('\n');
}

/** Fast-withdraw memo: 20-byte destination address + 12 zero bytes, as 64 hex chars */
export function fastWithdrawMemo(address: string): string {
  const clean = strip0x(String(address ?? '').trim()).toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(clean)) {
    throw new Error('❌ Lighter fast-withdraw address must be a 20-byte 0x address');
  }
  return clean + '00'.repeat(12);
}
