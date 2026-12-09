// On-chain and signer-behaviour vectors, plus vectors for the public-pool tx types
// (official lighter-go WASM signer + mainnet txs).
import { inspect } from 'util';
import { describe, expect, it } from 'vitest';
import { LighterClient } from '../client';
import * as c from '../crypto';
import {
  attachLighterL1Signature,
  buildApiKeyRestrictionsMessage,
  fastWithdrawMemo,
  generateLighterApiKey,
  hashLighterTxInfo,
  LighterSigner,
  lighterPublicKeyFromPrivateKey,
  parseLighterTxInfo,
  verifyLighterSignature,
} from '../signing';
import {
  LIGHTER_CANCEL_ALL_TIF,
  LIGHTER_GROUPING_TYPE,
  LIGHTER_ORDER_TYPE,
  LIGHTER_TIME_IN_FORCE,
  LIGHTER_TX_TYPE,
  type LighterOrderParams,
} from '../types';

const sigOf = (txInfo: string): Buffer =>
  Buffer.from(/"Sig":"([^"]*)"/.exec(txInfo)?.[1] ?? '', 'base64');
const blankSig = (txInfo: string): string =>
  txInfo.replace(/"Sig":"[^"]*"/, '"Sig":""');

// ─── Signing (checked against real chain transactions) ────────────────

// Transactions executed on mainnet (chain ID 304) on 2026-12-03. hash = the signed hash, info = tx_info as
// stored by the server (Sig comes back empty)
const CHAIN_TXS = {
  updateLeverage: {
    type: 20,
    hash: '0fd83cfd41c910e1bdfdb1083ade2e5187339ab49b0662a07a820923eebee229eb982becdea0cf17',
    info: '{"AccountIndex":766311,"ApiKeyIndex":0,"MarketIndex":93,"InitialMarginFraction":1666,"MarginMode":0,"ExpiredAt":1796288175377,"Nonce":1793654507734,"Sig":"","L2TxAttributes":null}',
  },
  orderWithIntegrator: {
    type: 14,
    hash: 'f9f81c92508e8851ddfb4b12393531142d8419280b31af957749d25f7eae57977e384846e6b37d62',
    info: '{"AccountIndex":719528,"ApiKeyIndex":10,"MarketIndex":2,"ClientOrderIndex":81984483406392,"BaseAmount":29829,"Price":67041,"IsAsk":1,"Type":0,"TimeInForce":0,"ReduceOnly":1,"TriggerPrice":0,"OrderExpiry":0,"ExpiredAt":1796288175646,"Nonce":117918,"Sig":"","L2TxAttributes":{"1":713138}}',
  },
  spotOrder: {
    type: 14,
    hash: 'f7d26e639e45294954b0e1b718d84565775bf76a1a054c37938a28148f041e2634315963f1de768b',
    info: '{"AccountIndex":771351,"ApiKeyIndex":9,"MarketIndex":2049,"ClientOrderIndex":44645757362649,"BaseAmount":10000,"Price":24542,"IsAsk":0,"Type":0,"TimeInForce":0,"ReduceOnly":0,"TriggerPrice":0,"OrderExpiry":0,"ExpiredAt":1796288168789,"Nonce":33304,"Sig":"","L2TxAttributes":null}',
  },
  orderWithSkipNonce: {
    type: 14,
    hash: '7de5b3c7f5ead52d6d0e05028a652c26b94dfee65986d4a455817e22b0196a981812b1c6e51e2ca6',
    info: '{"AccountIndex":68785,"ApiKeyIndex":55,"MarketIndex":120,"ClientOrderIndex":19833726595793,"BaseAmount":40477,"Price":24705,"IsAsk":0,"Type":0,"TimeInForce":0,"ReduceOnly":0,"TriggerPrice":0,"OrderExpiry":0,"ExpiredAt":1796288142487,"Nonce":5609427,"Sig":"","L2TxAttributes":{"4":1}}',
  },
  transfer: {
    type: 12,
    hash: '08006ed170d34ebd102e6c03aab3a71b289061e8ac91aa3c64ce13f0dca37d1932b18d01171cee95',
    info: '{"FromAccountIndex":281474976500659,"ApiKeyIndex":8,"ToAccountIndex":716898,"AssetIndex":3,"FromRouteType":0,"ToRouteType":0,"Amount":10480610,"USDCFee":0,"Memo":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"ExpiredAt":1796288174470,"Nonce":273,"Sig":"","L1Sig":"","L2TxAttributes":null}',
  },
};
const MAINNET = 304;

const signerFor = (accountIndex: number | string, apiKeyIndex: number) =>
  new LighterSigner({
    privateKey: generateLighterApiKey('schnorr').privateKey,
    chainId: MAINNET,
    accountIndex,
    apiKeyIndex,
  });

describe('lighter.signing — on-chain transactions', () => {
  it.each(Object.entries(CHAIN_TXS))(
    're-hashes %s to the on-chain hash',
    (_name, tx) => {
      expect(
        hashLighterTxInfo(MAINNET, tx.type, parseLighterTxInfo(tx.info)),
      ).toBe(tx.hash);
    },
  );

  it('chain id and every field feed the hash', () => {
    const tx = CHAIN_TXS.spotOrder;
    const info = parseLighterTxInfo(tx.info);
    expect(hashLighterTxInfo(300, tx.type, info)).not.toBe(tx.hash);
    for (const key of Object.keys(info)) {
      if (typeof info[key] !== 'bigint') continue;
      const mutated = { ...info, [key]: info[key] + 1n };
      expect(hashLighterTxInfo(MAINNET, tx.type, mutated)).not.toBe(tx.hash);
    }
  });

  // The hash does not depend on the key, so signing the same input with any key must give the chain's hash
  // and info exactly
  it('signer reproduces the on-chain order (integrator attribute) byte for byte', () => {
    const tx = CHAIN_TXS.orderWithIntegrator;
    const signer = signerFor(719528, 10);
    const signed = signer.signCreateOrder(
      {
        marketIndex: 2,
        clientOrderIndex: 81984483406392,
        baseAmount: 29829,
        price: 67041,
        isAsk: true,
        type: LIGHTER_ORDER_TYPE.LIMIT,
        timeInForce: LIGHTER_TIME_IN_FORCE.IMMEDIATE_OR_CANCEL,
        reduceOnly: true,
      },
      {
        nonce: 117918,
        expiredAt: 1796288175646,
        integratorAccountIndex: 713138,
      },
    );
    expect(signed.txType).toBe(LIGHTER_TX_TYPE.CREATE_ORDER);
    expect(signed.txHash).toBe(tx.hash);
    expect(blankSig(signed.txInfo)).toBe(tx.info);
    expect(signed.nonce).toBe(117918n);
    expect(
      verifyLighterSignature(
        signer.publicKey,
        signed.txHash,
        sigOf(signed.txInfo),
      ),
    ).toBe(true);
  });

  it('signer reproduces the on-chain order with skipNonce', () => {
    const tx = CHAIN_TXS.orderWithSkipNonce;
    const signed = signerFor(68785, 55).signCreateOrder(
      {
        marketIndex: 120,
        clientOrderIndex: 19833726595793,
        baseAmount: 40477,
        price: 24705,
        isAsk: false,
        type: LIGHTER_ORDER_TYPE.LIMIT,
        timeInForce: LIGHTER_TIME_IN_FORCE.IMMEDIATE_OR_CANCEL,
      },
      { nonce: 5609427, expiredAt: 1796288142487, skipNonce: true },
    );
    expect(signed.txHash).toBe(tx.hash);
    expect(blankSig(signed.txInfo)).toBe(tx.info);
  });

  it('signer reproduces the on-chain leverage update', () => {
    const tx = CHAIN_TXS.updateLeverage;
    const signed = signerFor(766311, 0).signUpdateLeverage(
      { marketIndex: 93, initialMarginFraction: 1666, marginMode: 0 },
      { nonce: '1793654507734', expiredAt: 1796288175377 },
    );
    expect(signed.txHash).toBe(tx.hash);
    expect(blankSig(signed.txInfo)).toBe(tx.info);
  });

  it('signer reproduces the on-chain transfer (sub-account index beyond 2^47)', () => {
    const tx = CHAIN_TXS.transfer;
    const signed = signerFor('281474976500659', 8).signTransfer(
      {
        toAccountIndex: 716898,
        assetIndex: 3,
        fromRouteType: 0,
        toRouteType: 0,
        amount: 10480610,
        usdcFee: 0,
      },
      { nonce: 273, expiredAt: 1796288174470 },
    );
    expect(signed.txHash).toBe(tx.hash);
    expect(blankSig(signed.txInfo)).toBe(tx.info);
    // The message the L1 wallet signs for a transfer to another owner
    expect(signed.messageToSign).toBe(
      [
        'Transfer',
        '',
        'nonce: 0x0000000000000111',
        'from: 0x0000fffffffccbb3 (route 0x0000000000000000)',
        'api key: 0x0000000000000008',
        'to: 0x00000000000af062 (route 0x0000000000000000)',
        'asset: 0x0000000000000003',
        'amount: 0x00000000009febe2',
        'fee: 0x0000000000000000',
        'chainId: 0x0000000000000130',
        `memo: ${'00'.repeat(32)}`,
        'Only sign this message for a trusted client!',
      ].join('\n'),
    );
  });
});

describe('lighter.signing — signer behaviour', () => {
  const key = generateLighterApiKey('schnorr');
  const signer = new LighterSigner({
    privateKey: key.privateKey,
    chainId: MAINNET,
    accountIndex: 12345,
    apiKeyIndex: 5,
  });
  const opts = { nonce: 7, expiredAt: 1796288175646 };
  const limitOrder: LighterOrderParams = {
    marketIndex: 120,
    clientOrderIndex: 1001,
    baseAmount: 500,
    price: 24500,
    isAsk: false,
    type: LIGHTER_ORDER_TYPE.LIMIT,
    timeInForce: LIGHTER_TIME_IN_FORCE.GOOD_TILL_TIME,
    orderExpiry: 1798000000000,
  };

  it('derives the same public key the key generator reports', () => {
    expect(`0x${signer.publicKey}`).toBe(key.publicKey);
    expect(lighterPublicKeyFromPrivateKey(key.privateKey)).toBe(
      signer.publicKey,
    );
    // The 0x prefix and letter case do not matter
    expect(
      lighterPublicKeyFromPrivateKey(key.privateKey.slice(2).toUpperCase()),
    ).toBe(signer.publicKey);
  });

  it('never exposes the private key through serialization or inspection', () => {
    const secret = key.privateKey.slice(2);
    expect(JSON.stringify(signer)).not.toContain(secret);
    expect(inspect(signer, { depth: 5, showHidden: true })).not.toContain(
      secret,
    );
    expect(Object.values(signer).join(',')).not.toContain(secret);
    expect(JSON.parse(JSON.stringify(signer))).toEqual({
      keyType: 'schnorr',
      publicKey: signer.publicKey,
      chainId: 304,
      accountIndex: '12345',
      apiKeyIndex: 5,
    });

    // the client does not keep the config object either
    const ethKey = `0x${'5a'.repeat(32)}`;
    const svc = new LighterClient({
      apiPrivateKey: key.privateKey,
      accountIndex: 12345,
      apiKeyIndex: 5,
      ethPrivateKey: ethKey,
      authToken: 'ro:12345:single:1999999999:deadbeef',
    });
    expect(JSON.stringify(svc)).not.toContain(ethKey.slice(2));
    expect(inspect(svc, { depth: 8, showHidden: true })).not.toContain(ethKey.slice(2));
    expect(JSON.stringify(svc)).not.toContain('deadbeef');
    const tokenSignature = svc.getAuthToken().split(':')[3];
    expect(inspect(svc, { depth: 8, showHidden: true })).not.toContain(
      tokenSignature,
    );
    expect(JSON.stringify(svc)).not.toContain(tokenSignature);
    expect(JSON.stringify(svc)).not.toContain(secret);
    expect(JSON.stringify({ exchange: svc })).toContain(signer.publicKey);
    expect(inspect(svc, { depth: 8, showHidden: true })).not.toContain(secret);
  });

  it('rejects malformed keys and identities', () => {
    const make = (over: Record<string, unknown>) =>
      new LighterSigner({
        privateKey: key.privateKey,
        chainId: MAINNET,
        accountIndex: 12345,
        apiKeyIndex: 5,
        ...over,
      } as any);
    expect(() => make({ privateKey: '0x1234' })).toThrow(/32 bytes \(ECDSA\) or 40 bytes \(Schnorr\)/);
    expect(() => make({ privateKey: 'zz'.repeat(40) })).toThrow(/hex/);
    // 32 bytes is an ECDSA API key now (lighter-go NewTxClient picks the scheme by length)
    expect(make({ privateKey: `0x${'ab'.repeat(32)}` }).keyType).toBe('ecdsa');
    expect(() => make({ privateKey: '00'.repeat(32) })).toThrow(/secp256k1/);
    expect(() => make({ privateKey: 'ff'.repeat(32) })).toThrow(/secp256k1/);
    expect(() => make({ privateKey: '00'.repeat(40) })).toThrow(/valid scalar/);
    expect(() => make({ accountIndex: 0 })).toThrow(/accountIndex/);
    expect(() => make({ accountIndex: -1 })).toThrow(/accountIndex/);
    expect(() => make({ accountIndex: 1.5 })).toThrow(/accountIndex/);
    expect(() => make({ apiKeyIndex: 255 })).toThrow(/apiKeyIndex/);
    expect(() => make({ chainId: 0 })).toThrow(/chainId/);
  });

  it('requires an explicit nonce and defaults expiry to ~10 minutes ahead', () => {
    expect(() => signer.signCreateOrder(limitOrder, {})).toThrow(/nonce/);
    const before = Date.now();
    const info = parseLighterTxInfo(
      signer.signCreateOrder(limitOrder, { nonce: 1 }).txInfo,
    );
    const ttl = Number(info.ExpiredAt) - before;
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000);
  });

  it('keeps 64-bit order indexes exact in tx_info', () => {
    const big = '34058472731072770'; // above 2^53 — not representable as a number
    const signed = signer.signCancelOrder(
      { marketIndex: 120, index: big },
      opts,
    );
    expect(signed.txInfo).toContain(`"Index":${big},`);
    expect(parseLighterTxInfo(signed.txInfo).Index).toBe(BigInt(big));
    // A number that has already lost precision is refused
    expect(() =>
      signer.signCancelOrder(
        { marketIndex: 120, index: 34058472731072770 },
        opts,
      ),
    ).toThrow(/safe integer/);
    expect(() =>
      signer.signCancelOrder({ marketIndex: 120, index: 0 }, opts),
    ).toThrow(/out of range/);
    expect(() =>
      signer.signCancelOrder({ marketIndex: 255, index: 1 }, opts),
    ).toThrow(/reserved/);
  });

  it('enforces order shape rules before signing', () => {
    const sign = (over: Partial<LighterOrderParams>) =>
      signer.signCreateOrder({ ...limitOrder, ...over }, opts);
    const { MARKET, STOP_LOSS, TAKE_PROFIT_LIMIT, TWAP } = LIGHTER_ORDER_TYPE;
    const { IMMEDIATE_OR_CANCEL: IOC, GOOD_TILL_TIME: GTT } =
      LIGHTER_TIME_IN_FORCE;

    expect(() => sign({})).not.toThrow();
    expect(() => sign({ orderExpiry: 0 })).toThrow(/needs orderExpiry/);
    expect(() => sign({ timeInForce: IOC })).toThrow(/expiry must be 0/);
    expect(() => sign({ triggerPrice: 5 })).toThrow(/triggerPrice/);
    expect(() => sign({ baseAmount: 0 })).toThrow(/reduceOnly/);
    expect(() => sign({ baseAmount: 0, reduceOnly: true })).not.toThrow();
    expect(() => sign({ price: 0 })).toThrow(/price/);
    expect(() => sign({ price: 2 ** 32 })).toThrow(/price/);
    expect(() => sign({ baseAmount: 1.5 })).toThrow(/integer/);
    expect(() => sign({ baseAmount: -1 })).toThrow(/out of range/);
    expect(() => sign({ clientOrderIndex: 2 ** 48 })).toThrow(/out of range/);
    expect(() => sign({ marketIndex: 255 })).toThrow(/reserved/);

    expect(() =>
      sign({ type: MARKET, timeInForce: IOC, orderExpiry: 0 }),
    ).not.toThrow();
    expect(() => sign({ type: MARKET, timeInForce: GTT })).toThrow(/IOC/);
    expect(() => sign({ type: MARKET, timeInForce: IOC })).toThrow(
      /expiry must be 0/,
    );

    expect(() =>
      sign({ type: STOP_LOSS, timeInForce: IOC, triggerPrice: 24000 }),
    ).not.toThrow();
    expect(() => sign({ type: STOP_LOSS, timeInForce: IOC })).toThrow(
      /triggerPrice/,
    );
    expect(() =>
      sign({ type: STOP_LOSS, timeInForce: GTT, triggerPrice: 24000 }),
    ).toThrow(/IOC/);
    expect(() =>
      sign({
        type: TAKE_PROFIT_LIMIT,
        triggerPrice: 26000,
        orderExpiry: 0,
      }),
    ).toThrow(/orderExpiry/);
    expect(() => sign({ type: TWAP, timeInForce: IOC })).toThrow(
      /good-till-time/,
    );
    expect(() => sign({ type: 9 as any })).toThrow(/out of range/);
  });

  it('enforces attribute rules and scopes attributes to the tx kind', () => {
    const attrsOf = (txInfo: string) =>
      parseLighterTxInfo(txInfo).L2TxAttributes;
    // A fee cannot be used without a partner account
    expect(() =>
      signer.signCreateOrder(limitOrder, { ...opts, integratorTakerFee: 10 }),
    ).toThrow(/integratorAccountIndex/);
    // Self-trade mode and a partner fee cannot be used together
    expect(() =>
      signer.signCreateOrder(limitOrder, {
        ...opts,
        integratorAccountIndex: 9,
        integratorTakerFee: 10,
        selfTradeBehaviorMode: 1,
      }),
    ).toThrow(/self-trade/);
    expect(() =>
      signer.signCreateOrder(limitOrder, {
        ...opts,
        selfTradeBehaviorMode: 3,
        selfTradeEqualityMode: 1,
      }),
    ).toThrow(/reduce mode/);
    // Default values do not count as attributes → the hash is the same as without attributes
    const plain = signer.signCreateOrder(limitOrder, opts);
    const defaults = signer.signCreateOrder(limitOrder, {
      ...opts,
      integratorAccountIndex: 0,
      integratorTakerFee: 0,
      selfTradeBehaviorMode: 0,
      skipNonce: false,
    });
    expect(attrsOf(plain.txInfo)).toBeNull();
    expect(defaults.txHash).toBe(plain.txHash);
    // Attributes that do not apply to an order are left out
    const stray = signer.signCreateOrder(limitOrder, {
      ...opts,
      cancelAllMarketIndex: 7,
      orderVersion: 3,
    });
    expect(stray.txHash).toBe(plain.txHash);
    // An attribute changes the hash and appears in tx_info
    const skip = signer.signCreateOrder(limitOrder, {
      ...opts,
      skipNonce: true,
    });
    expect(skip.txHash).not.toBe(plain.txHash);
    expect(attrsOf(skip.txInfo)).toEqual({ '4': 1n });
    const modify = signer.signModifyOrder(
      { marketIndex: 120, index: 1001, baseAmount: 5, price: 24000 },
      { ...opts, orderVersion: 3, integratorAccountIndex: 9 },
    );
    expect(attrsOf(modify.txInfo)).toEqual({ '1': 9n, '8': 3n });
  });

  it('cancel-all: market scoping and scheduling rules', () => {
    const all = signer.signCancelAllOrders(
      { timeInForce: LIGHTER_CANCEL_ALL_TIF.IMMEDIATE },
      opts,
    );
    const one = signer.signCancelAllOrders(
      { timeInForce: LIGHTER_CANCEL_ALL_TIF.IMMEDIATE },
      { ...opts, cancelAllMarketIndex: 120 },
    );
    expect(parseLighterTxInfo(all.txInfo).L2TxAttributes).toBeNull();
    expect(parseLighterTxInfo(one.txInfo).L2TxAttributes).toEqual({
      '5': 120n,
    });
    expect(one.txHash).not.toBe(all.txHash);
    // 255 marks "all markets", so it is the same as no attribute
    const nil = signer.signCancelAllOrders(
      { timeInForce: LIGHTER_CANCEL_ALL_TIF.IMMEDIATE },
      { ...opts, cancelAllMarketIndex: 255 },
    );
    expect(nil.txHash).toBe(all.txHash);

    expect(() =>
      signer.signCancelAllOrders(
        { timeInForce: LIGHTER_CANCEL_ALL_TIF.SCHEDULED },
        opts,
      ),
    ).toThrow(/future time/);
    expect(() =>
      signer.signCancelAllOrders(
        { timeInForce: LIGHTER_CANCEL_ALL_TIF.IMMEDIATE, time: 5 },
        opts,
      ),
    ).toThrow(/must be 0/);
    expect(() =>
      signer.signCancelAllOrders(
        { timeInForce: LIGHTER_CANCEL_ALL_TIF.SCHEDULED, time: 1798000000000 },
        { ...opts, cancelAllMarketIndex: 120 },
      ),
    ).toThrow(/cannot be scheduled/);
  });

  it('grouped orders: OTOCO shape and validation', () => {
    const expiry = 1798000000000;
    const entry: LighterOrderParams = { ...limitOrder, orderExpiry: expiry };
    const child = (type: number, trigger: number): LighterOrderParams => ({
      marketIndex: 120,
      clientOrderIndex: 2000 + type,
      baseAmount: 0,
      price: trigger,
      isAsk: true,
      type: type as any,
      timeInForce: LIGHTER_TIME_IN_FORCE.IMMEDIATE_OR_CANCEL,
      reduceOnly: true,
      triggerPrice: trigger,
      orderExpiry: expiry,
    });
    const tp = child(LIGHTER_ORDER_TYPE.TAKE_PROFIT, 26000);
    const sl = child(LIGHTER_ORDER_TYPE.STOP_LOSS, 23000);
    const OTOCO = LIGHTER_GROUPING_TYPE.ONE_TRIGGERS_A_ONE_CANCELS_THE_OTHER;
    const OTO = LIGHTER_GROUPING_TYPE.ONE_TRIGGERS_THE_OTHER;

    const signed = signer.signCreateGroupedOrders(OTOCO, [entry, tp, sl], opts);
    const info = parseLighterTxInfo(signed.txInfo);
    expect(info.GroupingType).toBe(3n);
    expect(info.Orders).toHaveLength(3);
    expect(info.Orders[1].TriggerPrice).toBe(26000n);
    expect(
      hashLighterTxInfo(MAINNET, LIGHTER_TX_TYPE.CREATE_GROUPED_ORDERS, info),
    ).toBe(signed.txHash);
    // Reordering the orders changes the hash
    expect(
      signer.signCreateGroupedOrders(OTOCO, [entry, sl, tp], opts).txHash,
    ).not.toBe(signed.txHash);

    expect(() =>
      signer.signCreateGroupedOrders(OTOCO, [entry, tp], opts),
    ).toThrow(/3 orders/);
    expect(() =>
      signer.signCreateGroupedOrders(OTOCO, [entry, tp, tp], opts),
    ).toThrow(/duplicate/);
    expect(() =>
      signer.signCreateGroupedOrders(
        OTOCO,
        [entry, tp, { ...sl, type: tp.type, clientOrderIndex: 9 }],
        opts,
      ),
    ).toThrow(/one TP and one SL/);
    expect(() =>
      signer.signCreateGroupedOrders(
        OTO,
        [entry, { ...sl, isAsk: false }],
        opts,
      ),
    ).toThrow(/opposite side/);
    expect(() =>
      signer.signCreateGroupedOrders(
        OTO,
        [entry, { ...sl, baseAmount: 5 }],
        opts,
      ),
    ).toThrow(/baseAmount must be 0/);
    expect(() =>
      signer.signCreateGroupedOrders(
        OTO,
        [entry, { ...sl, marketIndex: 1 }],
        opts,
      ),
    ).toThrow(/same market/);
  });

  it('64-bit amounts are split across the hash and survive serialization', () => {
    const amount = 2n ** 40n + 12345n;
    const signed = signer.signUpdateMargin(
      { marketIndex: 120, usdcAmount: amount, direction: 1 },
      opts,
    );
    const info = parseLighterTxInfo(signed.txInfo);
    expect(info.USDCAmount).toBe(amount);
    expect(
      hashLighterTxInfo(MAINNET, LIGHTER_TX_TYPE.UPDATE_MARGIN, info),
    ).toBe(signed.txHash);
    // The hash must differ from that of an amount that differs only in the upper 32 bits
    const other = signer.signUpdateMargin(
      { marketIndex: 120, usdcAmount: 12345n, direction: 1 },
      opts,
    );
    expect(other.txHash).not.toBe(signed.txHash);
    expect(() =>
      signer.signUpdateMargin(
        { marketIndex: 120, usdcAmount: 0, direction: 1 },
        opts,
      ),
    ).toThrow(/out of range/);
  });

  it('API key registration: L1 message and signature slot', () => {
    const signed = signer.signChangePubKey(signer.publicKey, {
      nonce: 0,
      expiredAt: 1796288175646,
    });
    expect(signed.txType).toBe(LIGHTER_TX_TYPE.CHANGE_PUB_KEY);
    expect(signed.messageToSign).toBe(
      [
        'Register Lighter Account',
        '',
        `pubkey: 0x${signer.publicKey}`,
        'nonce: 0x0000000000000000',
        'account index: 0x0000000000003039',
        'api key index: 0x0000000000000005',
        'Only sign this message for a trusted client!',
      ].join('\n'),
    );
    const info = parseLighterTxInfo(signed.txInfo);
    // [40]byte → JSON number array since lighter-go 2d0bde5 (was []byte/base64)
    expect(Buffer.from(info.PubKey.map(Number)).toString('hex')).toBe(signer.publicKey);
    expect(signed.txInfo).toContain(`"PubKey":[${[...Buffer.from(signer.publicKey, 'hex')].join(',')}]`);
    expect(info.L1Sig).toBe('');

    const l1Sig = `0x${'ab'.repeat(65)}`;
    const attached = attachLighterL1Signature(signed, l1Sig);
    expect(parseLighterTxInfo(attached.txInfo).L1Sig).toBe(l1Sig);
    expect(attached.txHash).toBe(signed.txHash);
    // A malformed signature, a slot that is already filled and a transaction without a slot are rejected
    expect(() => attachLighterL1Signature(signed, '0x1234')).toThrow(
      /65 bytes/,
    );
    expect(() => attachLighterL1Signature(attached, l1Sig)).toThrow(
      /no empty L1Sig/,
    );
    expect(() =>
      attachLighterL1Signature(signer.signCreateOrder(limitOrder, opts), l1Sig),
    ).toThrow(/no empty L1Sig/);
    expect(() => signer.signChangePubKey('0x1234', opts)).toThrow(/40 bytes/);
  });

  it('sub-accounts cannot create sub-accounts', () => {
    expect(() => signer.signCreateSubAccount(opts)).not.toThrow();
    expect(() =>
      signerFor('281474976500659', 8).signCreateSubAccount(opts),
    ).toThrow(/master/);
  });

  it('auth token: format and signature over the message', () => {
    const deadline = 1796300000;
    const token = signer.createAuthToken(deadline);
    const parts = token.split(':');
    expect(parts.slice(0, 3)).toEqual([String(deadline), '12345', '5']);
    expect(parts[3]).toMatch(/^[0-9a-f]{160}$/);
    // Message as little-endian field elements of 8 bytes each → Poseidon2 → signature
    const message = Buffer.from(parts.slice(0, 3).join(':'), 'utf8');
    const elems: bigint[] = [];
    for (let i = 0; i < message.length; i += 8) {
      const chunk = Buffer.alloc(8);
      message.copy(chunk, 0, i, Math.min(i + 8, message.length));
      elems.push(chunk.readBigUInt64LE(0));
    }
    const hash = c.fp5ToBytes(c.poseidon2HashToFp5(elems)).toString('hex');
    expect(
      verifyLighterSignature(
        signer.publicKey,
        hash,
        Buffer.from(parts[3], 'hex'),
      ),
    ).toBe(true);
    expect(() => signer.createAuthToken(0)).toThrow(/deadline/);
    expect(() => signer.createAuthToken(1.5)).toThrow(/deadline/);
  });

  it('parseLighterTxInfo keeps integers exact and leaves strings alone', () => {
    const parsed = parseLighterTxInfo(
      '{"A":9223372036854775807,"B":"12345","C":[1,2],"D":{"4":1},"E":null,"F":"0x77","G":-5}',
    );
    expect(parsed).toEqual({
      A: 9223372036854775807n,
      B: '12345',
      C: [1n, 2n],
      D: { '4': 1n },
      E: null,
      F: '0x77',
      G: -5n,
    });
  });
});

// ─── added: public pools, API-key restrictions, fast-withdraw memo ────

// Produced once by the official lighter-go WASM signer (web-wasm/main.wasm, source commit
// 853c964d, sha256 3308e7ac…) with a throwaway key: chain 304, account 12345, api key 7.
const OFFICIAL_POOL_TXS = {
  publicKey: '090267846333ff790f9525d5fa4f7effb4365436981680a720318c5b7a9476049b5e07cb051de38f',
  createPublicPool: {
    type: 10,
    hash: '174e5bce05ac1de71e32e1afd2e3be2a1b097ba82d7f79af910627140908489762da8c2175355f2b',
    info: '{"AccountIndex":12345,"ApiKeyIndex":7,"OperatorFee":50000,"InitialTotalShares":1000000000,"MinOperatorShareRate":1000,"ExpiredAt":1796378565953,"Nonce":41,"Sig":"BqUN20s/uG7cJRAw3Bh3hbWDAdy20Y0LIbrJGLc6T6jAYqd/lS2lHI3Do6xwMf8fb1Sy7M5/NdlxzMb0hhO/VSAC9e4PfFzJfUNS7HXjtB4=","L2TxAttributes":null}',
  },
  updatePublicPool: {
    type: 11,
    hash: '1a5f78e25b6f517bec726867cf47b9b1241a77f8772518aad80d12552a4756fcf4559320501bd0c5',
    info: '{"AccountIndex":12345,"ApiKeyIndex":7,"PublicPoolIndex":281474976710606,"Status":1,"OperatorFee":100000,"MinOperatorShareRate":500,"ExpiredAt":1796378565956,"Nonce":42,"Sig":"zvqW/4/cp26O9z+f4B8E3aqXheXecYyx+p8/6FXYLH5hb8bjAA8Jeo445ucoHdiUjNJ3QgszYvpuS7XNb43vrecUXvFWys1ocO99HBK3OmM=","L2TxAttributes":null}',
  },
  mintShares: {
    type: 18,
    hash: '6a075b4259d5f72758183ce33c31b06c753785869b614b88f3b829476033d01af726a88c281750b6',
    info: '{"AccountIndex":12345,"ApiKeyIndex":7,"PublicPoolIndex":281474976710606,"ShareAmount":123456789,"ExpiredAt":1796378565957,"Nonce":43,"Sig":"ySbbUwlw33AGFEkp5RjcRAZ7fxEXiRNuMq6odg5TSYpSdrQnSyKBEf2s/mKmEYBSc4DYbwyMtK7sco879+3DM5IY3OHAi18hqn25DC7oThw=","L2TxAttributes":null}',
  },
  burnShares: {
    type: 19,
    hash: '12f65712862bf96573d5a8dc42464ed65c32fb256c4933dd826a5e3834381b03c85b24987b31223c',
    info: '{"AccountIndex":12345,"ApiKeyIndex":7,"PublicPoolIndex":281474976710606,"ShareAmount":987654,"ExpiredAt":1796378565959,"Nonce":44,"Sig":"M2jfRoJYAuIi9hmzhVmqAo7R9lgAFc93+i0khVnclkNy4qYYAn6hNYyD2xw7V28G+6jKq+NtJ4Gvy4BcVP3AjzsxYIoIUlCkg3jLasaw43w=","L2TxAttributes":null}',
  },
};

// Executed on mainnet (chain 304) on 2026-11-30, fetched from GET /api/v1/tx (Sig comes back empty)
const CHAIN_POOL_TXS = {
  updatePublicPool: {
    type: 11,
    hash: 'e689c6665a33e8c80e72f2c08b72810a3127c1c298e17253d3ca5fdb9e2a88bdd121598eabdce907',
    info: '{"AccountIndex":4,"ApiKeyIndex":254,"PublicPoolIndex":281474976710606,"Status":1,"OperatorFee":0,"MinOperatorShareRate":0,"ExpiredAt":1796029798713,"Nonce":114,"Sig":"","L2TxAttributes":null}',
  },
  burnShares: {
    type: 19,
    hash: 'c9d497ceb56ef965911df9f84fe3ed65bbaa85c20a8c17ce2043f31f2bcb9d7dca3ddd888d216a0e',
    info: '{"AccountIndex":4,"ApiKeyIndex":254,"PublicPoolIndex":281474976710649,"ShareAmount":689283,"ExpiredAt":1796029586098,"Nonce":102,"Sig":"","L2TxAttributes":null}',
  },
};

describe('lighter.signing — public pool tx types (added)', () => {
  const { publicKey, ...official } = OFFICIAL_POOL_TXS;

  it.each(Object.entries(official))('re-hashes the official %s to the official hash and verifies its signature', (_n, tx) => {
    const info = parseLighterTxInfo(tx.info);
    expect(hashLighterTxInfo(MAINNET, tx.type, info)).toBe(tx.hash);
    expect(verifyLighterSignature(publicKey, tx.hash, sigOf(tx.info))).toBe(true);
  });

  it.each(Object.entries(CHAIN_POOL_TXS))('re-hashes the on-chain %s', (_n, tx) => {
    expect(hashLighterTxInfo(MAINNET, tx.type, parseLighterTxInfo(tx.info))).toBe(tx.hash);
  });

  it('signer reproduces the official tx_info byte for byte (except the random signature)', () => {
    const signer = signerFor(12345, 7);
    const at = (tx: { info: string }) => {
      const i = parseLighterTxInfo(tx.info);
      return { nonce: i.Nonce, expiredAt: i.ExpiredAt };
    };
    const pool = '281474976710606';
    const cases = [
      [official.createPublicPool, signer.signCreatePublicPool({ operatorFee: 50000, initialTotalShares: 1000000000, minOperatorShareRate: 1000 }, at(official.createPublicPool))],
      [official.updatePublicPool, signer.signUpdatePublicPool({ publicPoolIndex: pool, status: 1, operatorFee: 100000, minOperatorShareRate: 500 }, at(official.updatePublicPool))],
      [official.mintShares, signer.signMintShares({ publicPoolIndex: pool, shareAmount: '123456789' }, at(official.mintShares))],
      [official.burnShares, signer.signBurnShares({ publicPoolIndex: pool, shareAmount: 987654 }, at(official.burnShares))],
    ] as const;
    for (const [tx, mine] of cases) {
      expect(mine.txType).toBe(tx.type);
      expect(mine.txHash).toBe(tx.hash);
      expect(blankSig(mine.txInfo)).toBe(blankSig(tx.info));
      expect(verifyLighterSignature(signer.publicKey, mine.txHash, sigOf(mine.txInfo))).toBe(true);
    }
  });

  it('signer reproduces the on-chain update-pool and burn-shares txs', () => {
    const op = signerFor(4, 254);
    const up = parseLighterTxInfo(CHAIN_POOL_TXS.updatePublicPool.info);
    expect(
      op.signUpdatePublicPool(
        { publicPoolIndex: '281474976710606', status: 1, operatorFee: 0, minOperatorShareRate: 0 },
        { nonce: up.Nonce, expiredAt: up.ExpiredAt },
      ).txHash,
    ).toBe(CHAIN_POOL_TXS.updatePublicPool.hash);
    const burn = parseLighterTxInfo(CHAIN_POOL_TXS.burnShares.info);
    expect(
      op.signBurnShares({ publicPoolIndex: '281474976710649', shareAmount: 689283 }, { nonce: burn.Nonce, expiredAt: burn.ExpiredAt }).txHash,
    ).toBe(CHAIN_POOL_TXS.burnShares.hash);
  });

  it('enforces pool validation rules locally', () => {
    const signer = signerFor(12345, 7);
    const opts = { nonce: 1, expiredAt: 1796378565953 };
    expect(() => signer.signCreatePublicPool({ operatorFee: 1_000_001, initialTotalShares: 1, minOperatorShareRate: 0 }, opts)).toThrow(/operatorFee/);
    expect(() => signer.signCreatePublicPool({ operatorFee: 0, initialTotalShares: 0, minOperatorShareRate: 0 }, opts)).toThrow(/initialTotalShares/);
    expect(() => signer.signCreatePublicPool({ operatorFee: 0, initialTotalShares: 1, minOperatorShareRate: 10_001 }, opts)).toThrow(/minOperatorShareRate/);
    expect(() => signerFor('281474976500659', 8).signCreatePublicPool({ operatorFee: 0, initialTotalShares: 1, minOperatorShareRate: 0 }, opts)).toThrow(/master/);
    expect(() => signer.signUpdatePublicPool({ publicPoolIndex: 1, status: 2, operatorFee: 0, minOperatorShareRate: 0 }, opts)).toThrow(/status/);
    const pool = 281474976710000n;
    expect(() => signer.signMintShares({ publicPoolIndex: pool, shareAmount: 0 }, opts)).toThrow(/shareAmount/);
    expect(() => signer.signBurnShares({ publicPoolIndex: pool, shareAmount: 2n ** 60n }, opts)).toThrow(/shareAmount/);
    // pools are sub-accounts (lighter-go MinSubAccountIndex = 2^47)
    expect(() => signer.signMintShares({ publicPoolIndex: 1, shareAmount: 1 }, opts)).toThrow(/publicPoolIndex/);
    expect(() => signer.signStakeAssets({ stakingPoolIndex: 2n ** 47n - 1n, shareAmount: 1 }, opts)).toThrow(/stakingPoolIndex/);
    expect(() => signer.signUnstakeAssets({ stakingPoolIndex: pool, shareAmount: 0 }, opts)).toThrow(/shareAmount/);
  });
});

describe('lighter.signing — L1-signed REST helpers (added)', () => {
  it('builds the setApiKeyRestrictions message exactly as documented', () => {
    const msg = buildApiKeyRestrictionsMessage({
      accountIndex: 123,
      apiKeyIndex: 4,
      publicKey: '0xABCDEF',
      marketIds: '[0,1]',
      series: '',
      allowedIps: '["203.0.113.7"]',
      validUntil: 1767139200,
      timestamp: 1767000000,
      chainId: 304,
    });
    expect(msg).toBe(
      [
        'Set API Key Restrictions',
        '',
        'account index: 0x000000000000007b',
        'api key index: 0x0000000000000004',
        'pubkey: 0xabcdef',
        'market ids: [0,1]',
        'series: []',
        'allowed ips: ["203.0.113.7"]',
        'valid until: 0x0000000069546780',
        'timestamp: 0x00000000695247c0',
        'chainId: 0x0000000000000130',
        'Only sign this message for a trusted client!',
      ].join('\n'),
    );
  });

  it('builds the fast-withdraw memo: 20-byte address + 12 zero bytes', () => {
    expect(fastWithdrawMemo('0x00000000000000000000000000000000000000AB')).toBe('00'.repeat(19) + 'ab' + '00'.repeat(12));
    expect(() => fastWithdrawMemo('0x1234')).toThrow(/20-byte/);
  });
});
