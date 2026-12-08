import { describe, expect, it } from 'vitest';
import {
  actionHash,
  addressFromPrivateKey,
  constructPhantomAgent,
  recoverL1Signer,
  recoverUserSignedSigner,
  signL1Action,
  signUserSignedAction,
  toScaledInt,
  toWire,
} from '../signing';
import { buildOrderWire, orderAction } from '../actions';

/**
 * Fixed vectors from the official Python SDK test-suite (hyperliquid-python-sdk/tests/signing_test.py).
 * eth_utils.to_hex drops leading zeros, so compare r/s as integers.
 */
const PK = '0x0123456789012345678901234567890123456789012345678901234567890123';
const big = (h: string) => BigInt(h);

function expectSig(sig: { r: string; s: string; v: number }, r: string, s: string, v: number) {
  expect(big(sig.r)).toBe(big(r));
  expect(big(sig.s)).toBe(big(s));
  expect(sig.v).toBe(v);
}

describe('hyperliquid L1 signing (Python SDK vectors)', () => {
  it('phantom agent connectionId matches the SDK vector', () => {
    const wire = buildOrderWire({ asset: 4, isBuy: true, price: '1670.1', size: '0.0147', reduceOnly: false, orderType: { limit: { tif: 'Ioc' } } });
    const hash = actionHash(orderAction([wire]), 1677777606040, null, null);
    expect(constructPhantomAgent(hash, true).connectionId).toBe('0x0fcbeda5ae3c4950a548021552a4fea2226858c4453571bf3f24ba017eac2908');
  });

  it('signs a dummy action (mainnet / testnet)', () => {
    const action = { type: 'dummy', num: 100000000000 }; // float_to_int_for_hashing(1000)
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: true }),
      '0x53749d5b30552aeb2fca34b530185976545bb22d0b3ce6f62e31be961a59298',
      '0x755c40ba9bf05223521753995abb2f73ab3229be8ec921f350cb447e384d8ed8',
      27,
    );
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: false }),
      '0x542af61ef1f429707e3c76c5293c80d01f74ef853e34b76efffcb57e574f9510',
      '0x17b8b32f086e8cdede991f1e2c529f5dd5297cbe8128500e00cbaf766204a613',
      28,
    );
  });

  it('signs a dummy action on behalf of a vault', () => {
    const action = { type: 'dummy', num: 100000000000 };
    const vaultAddress = '0x1719884eb866cb12b2287399b15f7db5e7d775ea';
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: true, vaultAddress }),
      '0x3c548db75e479f8012acf3000ca3a6b05606bc2ec0c29c50c515066a326239',
      '0x4d402be7396ce74fbba3795769cda45aec00dc3125a984f2a9f23177b190da2c',
      28,
    );
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: false, vaultAddress }),
      '0xe281d2fb5c6e25ca01601f878e4d69c965bb598b88fac58e475dd1f5e56c362b',
      '0x7ddad27e9a238d045c035bc606349d075d5c5cd00a6cd1da23ab5c39d4ef0f60',
      27,
    );
  });

  it('signs a limit order', () => {
    const action = orderAction([buildOrderWire({ asset: 1, isBuy: true, price: '100', size: '100', reduceOnly: false, orderType: { limit: { tif: 'Gtc' } } })]);
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: true }),
      '0xd65369825a9df5d80099e513cce430311d7d26ddf477f5b3a33d2806b100d78e',
      '0x2b54116ff64054968aa237c20ca9ff68000f977c93289157748a3162b6ea940e',
      28,
    );
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: false }),
      '0x82b2ba28e76b3d761093aaded1b1cdad4960b3af30212b343fb2e6cdfa4e3d54',
      '0x6b53878fc99d26047f4d7e8c90eb98955a109f44209163f52d8dc4278cbbd9f5',
      27,
    );
  });

  it('signs a limit order with cloid', () => {
    const action = orderAction([
      buildOrderWire({ asset: 1, isBuy: true, price: '100', size: '100', reduceOnly: false, orderType: { limit: { tif: 'Gtc' } }, cloid: '0x00000000000000000000000000000001' }),
    ]);
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: true }),
      '0x41ae18e8239a56cacbc5dad94d45d0b747e5da11ad564077fcac71277a946e3',
      '0x3c61f667e747404fe7eea8f90ab0e76cc12ce60270438b2058324681a00116da',
      27,
    );
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: false }),
      '0xeba0664bed2676fc4e5a743bf89e5c7501aa6d870bdb9446e122c9466c5cd16d',
      '0x7f3e74825c9114bc59086f1eebea2928c190fdfbfde144827cb02b85bbe90988',
      28,
    );
  });

  it('signs a trigger (TP/SL) order', () => {
    const action = orderAction([
      buildOrderWire({ asset: 1, isBuy: true, price: '100', size: '100', reduceOnly: false, orderType: { trigger: { triggerPx: '103', isMarket: true, tpsl: 'sl' } } }),
    ]);
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: true }),
      '0x98343f2b5ae8e26bb2587daad3863bc70d8792b09af1841b6fdd530a2065a3f9',
      '0x6b5bb6bb0633b710aa22b721dd9dee6d083646a5f8e581a20b545be6c1feb405',
      27,
    );
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: false }),
      '0x971c554d917c44e0e1b6cc45d8f9404f32172a9d3b3566262347d0302896a2e4',
      '0x206257b104788f80450f8e786c329daa589aa0b32ba96948201ae556d5637eac',
      28,
    );
  });

  it('signs createSubAccount', () => {
    const action = { type: 'createSubAccount', name: 'example' };
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: true }),
      '0x51096fe3239421d16b671e192f574ae24ae14329099b6db28e479b86cdd6caa7',
      '0xb71f7d293af92d3772572afb8b102d167a7cef7473388286bc01f52a5c5b423',
      27,
    );
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: false }),
      '0xa699e3ed5c2b89628c746d3298b5dc1cca604694c2c855da8bb8250ec8014a5b',
      '0x53f1b8153a301c72ecc655b1c315d64e1dcea3ee58921fd7507e35818fcc1584',
      28,
    );
  });

  it('signs subAccountTransfer', () => {
    const action = { type: 'subAccountTransfer', subAccountUser: '0x1d9470d4b963f552e6f671a81619d395877bf409', isDeposit: true, usd: 10 };
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: true }),
      '0x43592d7c6c7d816ece2e206f174be61249d651944932b13343f4d13f306ae602',
      '0x71a926cb5c9a7c01c3359ec4c4c34c16ff8107d610994d4de0e6430e5cc0f4c9',
      28,
    );
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 0, isMainnet: false }),
      '0xe26574013395ad55ee2f4e0575310f003c5bb3351b5425482e2969fa51543927',
      '0xefb08999196366871f919fd0e138b3a7f30ee33e678df7cfaf203e25f0a4278',
      28,
    );
  });

  it('signs scheduleCancel with and without time', () => {
    expectSig(
      signL1Action({ privateKey: PK, action: { type: 'scheduleCancel' }, nonce: 0, isMainnet: true }),
      '0x6cdfb286702f5917e76cd9b3b8bf678fcc49aec194c02a73e6d4f16891195df9',
      '0x6557ac307fa05d25b8d61f21fb8a938e703b3d9bf575f6717ba21ec61261b2a0',
      27,
    );
    expectSig(
      signL1Action({ privateKey: PK, action: { type: 'scheduleCancel' }, nonce: 0, isMainnet: false }),
      '0xc75bb195c3f6a4e06b7d395acc20bbb224f6d23ccff7c6a26d327304e6efaeed',
      '0x342f8ede109a29f2c0723bd5efb9e9100e3bbb493f8fb5164ee3d385908233df',
      28,
    );
    expectSig(
      signL1Action({ privateKey: PK, action: { type: 'scheduleCancel', time: 123456789 }, nonce: 0, isMainnet: true }),
      '0x609cb20c737945d070716dcc696ba030e9976fcf5edad87afa7d877493109d55',
      '0x16c685d63b5c7a04512d73f183b3d7a00da5406ff1f8aad33f8ae2163bab758b',
      28,
    );
    expectSig(
      signL1Action({ privateKey: PK, action: { type: 'scheduleCancel', time: 123456789 }, nonce: 0, isMainnet: false }),
      '0x4e4f2dbd4107c69783e251b7e1057d9f2b9d11cee213441ccfa2be63516dc5bc',
      '0x706c656b23428c8ba356d68db207e11139ede1670481a9e01ae2dfcdb0e1a678',
      27,
    );
  });

  it('expiresAfter changes the hash and still recovers the signer', () => {
    const action = { type: 'noop' };
    const a = actionHash(action, 1, null, null);
    const b = actionHash(action, 1, null, 1700000000000);
    expect(a).not.toBe(b);
    const sig = signL1Action({ privateKey: PK, action, nonce: 1, isMainnet: true, expiresAfter: 1700000000000 });
    expect(recoverL1Signer({ action, nonce: 1, isMainnet: true, expiresAfter: 1700000000000 }, sig)).toBe(addressFromPrivateKey(PK));
  });

  it('skips undefined fields when hashing (optional flags omitted, not nil)', () => {
    expect(actionHash({ type: 'cancel', cancels: [{ a: 0, o: 1 }], f: undefined }, 5)).toBe(actionHash({ type: 'cancel', cancels: [{ a: 0, o: 1 }] }, 5));
  });
});

describe('hyperliquid user-signed actions (Python SDK vectors)', () => {
  it('signs usdSend (testnet, signatureChainId 0x66eee)', () => {
    const action = {
      type: 'usdSend',
      signatureChainId: '0x66eee',
      hyperliquidChain: 'Testnet',
      destination: '0x5e9ee1089755c3435139848e47e6635505d5a13a',
      amount: '1',
      time: 1687816341423,
    };
    expectSig(
      signUserSignedAction(PK, action),
      '0x637b37dd731507cdd24f46532ca8ba6eec616952c56218baeff04144e4a77073',
      '0x11a6a24900e6e314136d2592e2f8d502cd89b7c15b198e1bee043c9589f9fad7',
      27,
    );
  });

  it('signs withdraw3 (testnet, signatureChainId 0x66eee)', () => {
    const action = {
      type: 'withdraw3',
      signatureChainId: '0x66eee',
      hyperliquidChain: 'Testnet',
      destination: '0x5e9ee1089755c3435139848e47e6635505d5a13a',
      amount: '1',
      time: 1687816341423,
    };
    expectSig(
      signUserSignedAction(PK, action),
      '0x8363524c799e90ce9bc41022f7c39b4e9bdba786e5f9c72b20e43e1462c37cf9',
      '0x58b1411a775938b83e29182e8ef74975f9054c8e97ebf5ec2dc8d51bfc893881',
      28,
    );
  });

  it('recovers the signer for every registered user-signed type', () => {
    const base = { signatureChainId: '0xa4b1', hyperliquidChain: 'Mainnet' };
    const dest = '0x5e9ee1089755c3435139848e47e6635505d5a13a';
    const actions: Record<string, unknown>[] = [
      { type: 'spotSend', ...base, destination: dest, token: 'PURR:0xc4bf3f870c0e9465323c0b6ed28096c2', amount: '1', time: 1 },
      { type: 'usdClassTransfer', ...base, amount: '1', toPerp: true, nonce: 1 },
      { type: 'sendAsset', ...base, destination: dest, sourceDex: '', destinationDex: 'spot', token: 'USDC:0x6d1e7cde53ba9467b783cb7c530ce054', amount: '1', fromSubAccount: '', nonce: 1 },
      { type: 'approveAgent', ...base, agentAddress: dest, agentName: 'bot', nonce: 1 },
      { type: 'approveBuilderFee', ...base, maxFeeRate: '0.1%', builder: dest, nonce: 1 },
      { type: 'userDexAbstraction', ...base, user: dest, enabled: true, nonce: 1 },
      { type: 'userSetAbstraction', ...base, user: dest, abstraction: 'unifiedAccount', nonce: 1 },
    ];
    for (const action of actions) {
      expect(recoverUserSignedSigner(action, signUserSignedAction(PK, action))).toBe(addressFromPrivateKey(PK));
    }
  });
});

describe('hyperliquid number formatting', () => {
  it('trims trailing zeros like float_to_wire', () => {
    expect(toWire('30000.00')).toBe('30000');
    expect(toWire('0.10')).toBe('0.1');
    expect(toWire('1670.1')).toBe('1670.1');
    expect(toWire('-0')).toBe('0');
    expect(toWire('0.00000001')).toBe('0.00000001');
    expect(() => toWire('0.000000001')).toThrow(/8 decimals/);
  });
  it('scales USD to 6-decimal integers', () => {
    expect(toScaledInt('1', 6)).toBe(1_000_000);
    expect(toScaledInt('-2.5', 6)).toBe(-2_500_000);
    expect(() => toScaledInt('0.0000001', 6)).toThrow(/6 decimals/);
  });
});
