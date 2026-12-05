/**
 * Every transaction type of the official signer, byte for byte.
 *
 * fixtures/sdk-vectors.json was produced by calling the official lighter-go signer library that ships in
 * lighter-python (lighter/signers/lighter-signer-darwin-arm64.dylib, lighter-python 5cf8b48 = lighter-go
 * 2d0bde5 "ECDSA api keys") through ctypes, with two fixed throwaway keys (one Schnorr, one ECDSA), on
 * chain 304 (master account 123456) and chain 300 (sub-account 281474976710600). The generator script is
 * reproduced in COVERAGE.md → Verification.
 *
 * For each vector we re-sign the same inputs (nonce and ExpiredAt read back from the official tx_info) and
 * require: identical tx type, identical tx_info except the signature (Schnorr signatures are randomized),
 * identical signed hash, identical L1 message, the official signature verifying under OUR derived public key
 * (so key derivation and the signature scheme match), and hashLighterTxInfo re-deriving the hash from the
 * official tx_info alone.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import {
  hashLighterTxInfo,
  LighterSigner,
  lighterPublicKeyFromPrivateKey,
  parseLighterTxInfo,
  verifyLighterAuthToken,
  verifyLighterSignature,
} from '../signing';
import type { LighterSignedTx, LighterTxOptions } from '../types';

interface Vector {
  name: string;
  key: 'schnorr' | 'ecdsa';
  chainId: number;
  accountIndex: number;
  apiKeyIndex: number;
  fn: string;
  txType?: number;
  txInfo?: string;
  txHash?: string;
  messageToSign?: string;
  token?: string;
  args?: Record<string, number | string>;
}

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'sdk-vectors.json'), 'utf8')) as {
  keys: Record<'schnorr' | 'ecdsa', { priv: string; pub: string }>;
  vectors: Vector[];
};

const ATTR: Record<string, keyof LighterTxOptions> = {
  '1': 'integratorAccountIndex',
  '2': 'integratorTakerFee',
  '3': 'integratorMakerFee',
  '4': 'skipNonce',
  '5': 'cancelAllMarketIndex',
  '6': 'selfTradeBehaviorMode',
  '7': 'selfTradeEqualityMode',
  '8': 'orderVersion',
};

function optsFrom(info: Record<string, any>): LighterTxOptions {
  const o: Record<string, unknown> = { nonce: info.Nonce, expiredAt: info.ExpiredAt };
  for (const [k, v] of Object.entries((info.L2TxAttributes ?? {}) as Record<string, bigint>)) {
    const name = ATTR[k];
    if (!name) throw new Error(`unexpected attribute ${k}`);
    o[name] = name === 'skipNonce' ? v === 1n : ['integratorTakerFee', 'integratorMakerFee', 'selfTradeBehaviorMode', 'selfTradeEqualityMode'].includes(name) ? Number(v) : v;
  }
  return o as LighterTxOptions;
}

const bytesHex = (arr: bigint[]) => Buffer.from(arr.map(Number)).toString('hex');
const order = (o: Record<string, bigint>) => ({
  marketIndex: o.MarketIndex,
  clientOrderIndex: o.ClientOrderIndex,
  baseAmount: o.BaseAmount,
  price: o.Price,
  isAsk: o.IsAsk === 1n,
  type: Number(o.Type) as 0,
  timeInForce: Number(o.TimeInForce) as 0,
  reduceOnly: o.ReduceOnly === 1n,
  triggerPrice: o.TriggerPrice,
  orderExpiry: o.OrderExpiry,
});

/** Our signer, fed the same inputs the official library was called with. */
function resign(s: LighterSigner, v: Vector, i: Record<string, any>): LighterSignedTx {
  const o = optsFrom(i);
  switch (v.fn) {
    case 'SignChangePubKey':
      return s.signChangePubKey(bytesHex(i.PubKey), o);
    case 'SignChangeECDSAPubKey':
      return s.signChangeECDSAPubKey(bytesHex(i.PubKey), o);
    case 'SignCreateOrder':
      return s.signCreateOrder(order(i), o);
    case 'SignCreateGroupedOrders':
      return s.signCreateGroupedOrders(Number(i.GroupingType), i.Orders.map(order), o);
    case 'SignCancelOrder':
      return s.signCancelOrder({ marketIndex: i.MarketIndex, index: i.Index }, o);
    case 'SignWithdraw':
      return s.signWithdraw({ assetIndex: Number(i.AssetIndex), routeType: Number(i.RouteType), amount: i.Amount }, o);
    case 'SignCreateSubAccount':
      return s.signCreateSubAccount(o);
    case 'SignCancelAllOrders':
      return s.signCancelAllOrders({ timeInForce: Number(i.TimeInForce), time: i.Time }, o);
    case 'SignModifyOrder':
      return s.signModifyOrder({ marketIndex: i.MarketIndex, index: i.Index, baseAmount: i.BaseAmount, price: i.Price, triggerPrice: i.TriggerPrice }, o);
    case 'SignTransfer':
      return s.signTransfer(
        {
          toAccountIndex: i.ToAccountIndex,
          assetIndex: Number(i.AssetIndex),
          fromRouteType: Number(i.FromRouteType),
          toRouteType: Number(i.ToRouteType),
          amount: i.Amount,
          usdcFee: i.USDCFee,
          memo: bytesHex(i.Memo),
        },
        o,
      );
    case 'SignCreatePublicPool':
      return s.signCreatePublicPool({ operatorFee: i.OperatorFee, initialTotalShares: i.InitialTotalShares, minOperatorShareRate: Number(i.MinOperatorShareRate) }, o);
    case 'SignUpdatePublicPool':
      return s.signUpdatePublicPool(
        { publicPoolIndex: i.PublicPoolIndex, status: Number(i.Status), operatorFee: i.OperatorFee, minOperatorShareRate: Number(i.MinOperatorShareRate) },
        o,
      );
    case 'SignMintShares':
      return s.signMintShares({ publicPoolIndex: i.PublicPoolIndex, shareAmount: i.ShareAmount }, o);
    case 'SignBurnShares':
      return s.signBurnShares({ publicPoolIndex: i.PublicPoolIndex, shareAmount: i.ShareAmount }, o);
    case 'SignStakeAssets':
      return s.signStakeAssets({ stakingPoolIndex: i.StakingPoolIndex, shareAmount: i.ShareAmount }, o);
    case 'SignUnstakeAssets':
      return s.signUnstakeAssets({ stakingPoolIndex: i.StakingPoolIndex, shareAmount: i.ShareAmount }, o);
    case 'SignUpdateLeverage':
      return s.signUpdateLeverage({ marketIndex: i.MarketIndex, initialMarginFraction: Number(i.InitialMarginFraction), marginMode: Number(i.MarginMode) as 0 }, o);
    case 'SignUpdateMargin':
      return s.signUpdateMargin({ marketIndex: i.MarketIndex, usdcAmount: i.USDCAmount, direction: Number(i.Direction) }, o);
    case 'SignApproveIntegrator':
      return s.signApproveIntegrator(
        {
          integratorAccountIndex: i.IntegratorAccountIndex,
          maxPerpsTakerFee: Number(i.MaxPerpsTakerFee),
          maxPerpsMakerFee: Number(i.MaxPerpsMakerFee),
          maxSpotTakerFee: Number(i.MaxSpotTakerFee),
          maxSpotMakerFee: Number(i.MaxSpotMakerFee),
          approvalExpiry: i.ApprovalExpiry,
        },
        o,
      );
    case 'SignUpdateAccountConfig':
      return s.signUpdateAccountConfig(Number(i.AccountTradingMode), o);
    case 'SignUpdateAccountAssetConfig':
      return s.signUpdateAccountAssetConfig(Number(i.AssetIndex), Number(i.AssetMarginMode), o);
    case 'SignBinaryOptionsOperatorCreateMarket': {
      const a = v.args as Record<string, any>;
      return s.signBinaryOptionsCreateMarket(
        {
          marketSlot: a.MarketSlot,
          startTimestamp: a.StartTimestampMs,
          endTimestamp: a.EndTimestampMs,
          settlementCap: a.SettlementCap,
          settlementType: a.SettlementType,
          defaultPrice: a.DefaultPrice,
          takerFee: a.TakerFee,
          makerFee: a.MakerFee,
          minBaseAmount: a.MinBaseAmount,
          minQuoteAmount: a.MinQuoteAmount,
          orderQuoteLimit: a.OrderQuoteLimit,
          openInterestLimit: a.OpenInterestLimit,
          isFrozen: a.IsFrozen === 1,
          symbol: a.Symbol,
          sizeDecimals: a.SizeDecimals,
          priceDecimals: a.PriceDecimals,
        },
        o,
      );
    }
    case 'SignBinaryOptionsOperatorUpdateMarket':
      return s.signBinaryOptionsUpdateMarket(
        {
          marketSlot: Number(i.MarketIndex),
          marketIndex: i.PublicMarketIndex,
          startTimestamp: i.StartTimestamp,
          endTimestamp: i.EndTimestamp,
          takerFee: Number(i.TakerFee),
          makerFee: Number(i.MakerFee),
          liquidationFee: Number(i.LiquidationFee),
          minBaseAmount: i.MinBaseAmount,
          minQuoteAmount: i.MinQuoteAmount,
          orderQuoteLimit: i.OrderQuoteLimit,
          openInterestLimit: i.OpenInterestLimit,
          isFrozen: i.IsFrozen === 1n,
        },
        o,
      );
    case 'SignBinaryOptionsOperatorSettleMarket':
      return s.signBinaryOptionsSettleMarket(
        { marketSlot: Number(i.MarketIndex), marketIndex: i.PublicMarketIndex, settlementPrice: Number(i.SettlementPrice), isRefund: i.IsRefund === 1n },
        o,
      );
    default:
      throw new Error(`no re-sign mapping for ${v.fn}`);
  }
}

const withoutSig = (txInfo: string) => txInfo.replace(/"Sig":"[^"]*"/, '"Sig":"<sig>"');
const sigOf = (txInfo: string) => Buffer.from(/"Sig":"([^"]*)"/.exec(txInfo)![1], 'base64');

describe('lighter signer vs the official lighter-go signer library (fixed vectors)', () => {
  const txVectors = fixture.vectors.filter((v) => v.fn !== 'CreateAuthToken');

  it('covers every tx type the official library signs (except nothing)', () => {
    const types = new Set(txVectors.map((v) => v.txType));
    // 8 9 10 11 12 13 14 15 16 17 18 19 20 28 29 35 36 41 42 45 49 50 52 54
    expect([...types].sort((a, b) => a! - b!)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 28, 29, 35, 36, 41, 42, 45, 49, 50, 52, 54]);
    expect(txVectors.length).toBeGreaterThan(150);
  });

  it('derives the same public keys (Schnorr 40 bytes, ECDSA 33-byte compressed)', () => {
    for (const k of ['schnorr', 'ecdsa'] as const) {
      expect('0x' + lighterPublicKeyFromPrivateKey(fixture.keys[k].priv)).toBe(fixture.keys[k].pub);
    }
  });

  for (const v of txVectors) {
    it(`${v.key} ${v.name} (chain ${v.chainId}, account ${v.accountIndex})`, () => {
      const signer = new LighterSigner({ privateKey: fixture.keys[v.key].priv, chainId: v.chainId, accountIndex: v.accountIndex, apiKeyIndex: v.apiKeyIndex });
      const official = parseLighterTxInfo(v.txInfo!);
      const ours = resign(signer, v, official);
      expect(ours.txType).toBe(v.txType);
      expect(withoutSig(ours.txInfo)).toBe(withoutSig(v.txInfo!));
      expect(ours.txHash).toBe(v.txHash);
      expect(ours.messageToSign ?? null).toBe(v.messageToSign ?? null);
      // the official signature verifies under the key we derive, ours verifies too
      const officialSig = sigOf(v.txInfo!);
      expect(officialSig.length).toBe(v.key === 'ecdsa' ? 64 : 80);
      expect(verifyLighterSignature(signer.publicKey, v.txHash!, officialSig)).toBe(true);
      expect(verifyLighterSignature(signer.publicKey, v.txHash!, sigOf(ours.txInfo))).toBe(true);
      // hash re-derived from the official tx_info alone
      expect(hashLighterTxInfo(v.chainId, v.txType!, official)).toBe(v.txHash);
    });
  }

  it('ECDSA signatures are deterministic (RFC 6979) and equal the official ones byte for byte', () => {
    for (const v of txVectors.filter((x) => x.key === 'ecdsa')) {
      const signer = new LighterSigner({ privateKey: fixture.keys.ecdsa.priv, chainId: v.chainId, accountIndex: v.accountIndex, apiKeyIndex: v.apiKeyIndex });
      const ours = resign(signer, v, parseLighterTxInfo(v.txInfo!));
      expect(ours.txInfo).toBe(v.txInfo);
    }
  });

  it('auth tokens: same message, official signature verifies under our key, ECDSA token identical', () => {
    for (const v of fixture.vectors.filter((x) => x.fn === 'CreateAuthToken')) {
      const signer = new LighterSigner({ privateKey: fixture.keys[v.key].priv, chainId: v.chainId, accountIndex: v.accountIndex, apiKeyIndex: v.apiKeyIndex });
      const ours = signer.createAuthToken(1767225600);
      const prefix = `1767225600:${v.accountIndex}:${v.apiKeyIndex}:`;
      expect(v.token!.startsWith(prefix)).toBe(true);
      expect(ours.startsWith(prefix)).toBe(true);
      expect(verifyLighterAuthToken(signer.publicKey, v.token!)).toBe(true);
      expect(verifyLighterAuthToken(signer.publicKey, ours)).toBe(true);
      if (v.key === 'ecdsa') expect(ours).toBe(v.token);
      // tampering breaks it
      expect(verifyLighterAuthToken(signer.publicKey, v.token!.replace(prefix, `1767225601:${v.accountIndex}:${v.apiKeyIndex}:`))).toBe(false);
    }
  });
});
