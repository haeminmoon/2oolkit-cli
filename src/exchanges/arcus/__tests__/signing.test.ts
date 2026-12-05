import { verifyTypedData } from 'ethers';
import { describe, expect, it } from 'vitest';
import {
  apiKeyFromSecret,
  canonicalJson,
  cancelOrderPayload,
  createApiKeyTypedData,
  deriveApiKeyPair,
  generateApiKeyPair,
  legacyMessage,
  modifyOrderPayload,
  NsClock,
  placeOrderPayload,
  revokeApiKeyTypedData,
  signEd25519,
  signTypedData,
  splitEthSignature,
  toEngineInt,
  transferPayload,
  transferTypedData,
  validateClientId,
  verifyEd25519,
  walletAddress,
  withdrawPayload,
  withdrawTypedData,
  actionFromPath,
} from '../signing';

/**
 * Vectors:
 *  - RFC 8032 §7.1 TEST 1 (official Ed25519 vector) for seed → public key → signature.
 *  - Arcus doc examples for the TransferV1 / WithdrawV1 payload strings.
 *  - REF_*: captured outputs for
 *    the same fixed inputs (seed = RFC 8032 TEST 1 secret, wallet = WALLET, ct = 1713825891591000000 + n).
 */
const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const PUB = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
const WALLET = '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318';
const ADDRESS = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const GTT = '4102444800000000';

describe('arcus Ed25519 keys', () => {
  it('matches RFC 8032 TEST 1 (public key and signature of the empty message)', () => {
    expect(apiKeyFromSecret(SEED)).toBe(PUB);
    expect(signEd25519(SEED, '')).toBe(
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    );
    expect(apiKeyFromSecret(`0x${SEED.toUpperCase()}`)).toBe(PUB);
  });

  it('derives the wallet key pair matching the fixed vector (HMAC-SHA256(wallet, label))', () => {
    expect(deriveApiKeyPair(WALLET)).toEqual({
      publicKey: 'bf9ffbadbb20f8934d225bada08433174db44dcd1dc5bd5f7b1abc964ac4f857',
      secretKey: '8a2da7d9cb4b2c1c72354bff31660c5d9c909a06c5ae6f17e0966011c7a4de8d',
    });
    expect(deriveApiKeyPair(WALLET, 'arcus-api-key-v2').publicKey).toBe('0976eaf378312f33afa879691408cfef615e2c9cd7b4ec480fbe225f0529572b');
    expect(walletAddress(WALLET)).toBe(ADDRESS);
  });

  it('generates usable random pairs and verifies signatures', () => {
    const pair = generateApiKeyPair();
    expect(pair.publicKey).toMatch(/^[0-9a-f]{64}$/);
    expect(apiKeyFromSecret(pair.secretKey)).toBe(pair.publicKey);
    const sig = signEd25519(pair.secretKey, 'hello');
    expect(verifyEd25519(pair.publicKey, 'hello', sig)).toBe(true);
    expect(verifyEd25519(pair.publicKey, 'hellp', sig)).toBe(false);
  });

  it('rejects malformed seeds', () => {
    expect(() => apiKeyFromSecret('abc')).toThrow(/64 hex/);
  });
});

describe('arcus Scheme 1 payloads', () => {
  const base = { address: ADDRESS, accountIndex: 2, marketId: 1 };

  it('builds the place payload in fixed key order and matches the fixed vector', () => {
    const payload = placeOrderPayload({
      ...base,
      clientId: 'my-order-1',
      ct: '1713825891591000000',
      goodTilTimeUs: GTT,
      op: 1,
      priceTicks: toEngineInt('60000.5', '0.1', 'price'),
      quantityQuantums: toEngineInt('0.001', '0.00000001', 'quantity'),
      reduceOnly: false,
      side: 'BUY',
      timeInForce: 'GTT',
    });
    expect(payload).toBe(
      '{"ad":"0x2c7536e3605d9c16a7a3d7b1898e529396a65c23","ai":2,"c":"my-order-1","ct":1713825891591000000,"g":4102444800000000000,"m":1,"op":1,"p":600005,"q":100000,"r":0,"s":0,"t":0,"v":1}',
    );
    expect(signEd25519(SEED, payload)).toBe(
      '599edda82e6842d2b98afe704780c58bcaf75e2fadd355b0111e748d82cc8166873c5d9cb902407260b4dc76a4907f20881609354aae618df9e8673420063007',
    );
  });

  it('signs a reduce-only market IOC (fixed vector)', () => {
    const payload = placeOrderPayload({
      ...base,
      ct: '1713825891591000001',
      goodTilTimeUs: GTT,
      op: 1,
      priceTicks: '550000',
      quantityQuantums: '25000000',
      reduceOnly: true,
      side: 'SELL',
      timeInForce: 'IOC',
    });
    expect(payload).not.toContain('"c"');
    expect(signEd25519(SEED, payload)).toBe(
      'a82201f6855d379b5de8e70af5aa2f9f6f5343955227eb325dab9812284131b54b667789ccd698228df456481b246f98cbcfcc28e83188f149aae8670016b700',
    );
  });

  it('signs TPSL legs with op 4 (fixed batch vector)', () => {
    const payload = placeOrderPayload({
      ...base,
      ct: '1713825891591000005',
      goodTilTimeUs: GTT,
      op: 4,
      priceTicks: '630000',
      quantityQuantums: '0',
      reduceOnly: true,
      side: 'SELL',
      timeInForce: 'IOC',
    });
    expect(payload).toContain('"op":4');
    expect(signEd25519(SEED, payload)).toBe(
      '926b32e67fa8536936f9be70833e071c6e8055c049c7cfe0c1903eb9e0d88847aa6df3ac0903ba5fcbf1800354326a0e01c10c0b324dd16d6d7bf2832cbf6e08',
    );
  });

  it('builds cancel payloads by id and by client id', () => {
    const byId = cancelOrderPayload({ ...base, ct: '1713825891591000002', orderId: 'a1b2c3d4e5f67890' });
    expect(byId).toBe('{"ad":"0x2c7536e3605d9c16a7a3d7b1898e529396a65c23","ai":2,"ct":1713825891591000002,"id":"a1b2c3d4e5f67890","m":1,"op":2,"v":1}');
    expect(signEd25519(SEED, byId)).toBe(
      'ab863b643f45b847020c12dbd41645e5d186fd90a316520bdc2bc00fe93e75c6b2da7494ad5bbc476699467eb1baed741aac0253bb41a27e59c902b99bc19207',
    );
    const byClient = cancelOrderPayload({ ...base, ct: '1713825891591000003', clientId: 'my-order-1' });
    expect(byClient).toBe('{"ad":"0x2c7536e3605d9c16a7a3d7b1898e529396a65c23","ai":2,"c":"my-order-1","ct":1713825891591000003,"m":1,"op":2,"v":1}');
    expect(signEd25519(SEED, byClient)).toBe(
      '54185193f386e01bd75e714c695928b3e25d01c880f2acda6f00cd86fee25f27aaf62fba8b1bb599b0a8ae40c6a89333b06ad61e24596a721bed478a33cbea02',
    );
  });

  it('builds the modify payload (op 3) matching the fixed vector', () => {
    const payload = modifyOrderPayload({
      ...base,
      ct: '1713825891591000004',
      goodTilTimeUs: GTT,
      orderId: 'a1b2c3d4e5f67890',
      priceTicks: '601000',
      quantityQuantums: '200000',
      reduceOnly: false,
      side: 'BUY',
      timeInForce: 'ALO',
    });
    expect(payload).toBe(
      '{"ad":"0x2c7536e3605d9c16a7a3d7b1898e529396a65c23","ai":2,"ct":1713825891591000004,"g":4102444800000000000,"id":"a1b2c3d4e5f67890","m":1,"op":3,"p":601000,"q":200000,"r":0,"s":0,"t":3,"v":1}',
    );
    expect(signEd25519(SEED, payload)).toBe(
      '6e7ddd985420606eae33c16d053417457daabd794841e56fb1ca3b9814d1c7e2ebe2240d6a9b3caf35aafac2b9158c7d05f5f685c1f0daa75cbec9e4df93d401',
    );
  });

  it('matches the documented TransferV1 and WithdrawV1 examples byte for byte', () => {
    expect(
      transferPayload({ address: '0x1234123412341234123412341234123412341234', fromAccountIndex: 0, toAccountIndex: 1, ct: '1718644999000000000', nonce: '1718644999000', amount: '100000000000' }),
    ).toBe('{"ad":"0x1234123412341234123412341234123412341234","af":0,"at":1,"ct":1718644999000000000,"n":"1718644999000","op":6,"q":100000000000,"v":1}');
    const w = { address: '0x1111111111111111111111111111111111111111', accountIndex: 0, ct: '1718644999000000000', nonce: '1718644999000', amount: '2000000000000' };
    expect(withdrawPayload(w)).toBe('{"ad":"0x1111111111111111111111111111111111111111","ai":0,"ct":1718644999000000000,"n":"1718644999000","op":5,"q":2000000000000,"v":1}');
    expect(withdrawPayload({ ...w, spotAssetId: 1 })).toBe(
      '{"ad":"0x1111111111111111111111111111111111111111","ai":0,"ct":1718644999000000000,"n":"1718644999000","op":5,"q":2000000000000,"sa":1,"v":1}',
    );
    expect(withdrawPayload({ ...w, spotAssetId: 0 })).not.toContain('"sa"');
  });

  it('converts decimals to engine integers exactly', () => {
    expect(toEngineInt('60000.5', '0.1', 'price')).toBe('600005');
    expect(toEngineInt('0.00000001', '0.00000001', 'q')).toBe('1');
    expect(toEngineInt('0', '0.1', 'q')).toBe('0');
    expect(() => toEngineInt('60000.55', '0.1', 'price')).toThrow(/not a multiple/);
  });

  it('validates client ids per the docs charset (case preserved)', () => {
    expect(validateClientId('MyOrder_1-x')).toBe('MyOrder_1-x');
    expect(() => validateClientId('bad id')).toThrow();
    expect(() => validateClientId('x'.repeat(37))).toThrow();
  });

  it('NsClock is monotonic within a millisecond', () => {
    const clock = new NsClock(() => 1713825891591);
    expect([clock.next(), clock.next(), clock.next()]).toEqual(['1713825891591000000', '1713825891591000001', '1713825891591000002']);
  });
});

describe('arcus Scheme 2 legacy message', () => {
  it('sorts keys at every level with no whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: 'x' } })).toBe('{"a":{"c":"x","d":[{"y":2,"z":1}]},"b":1}');
  });

  it('reproduces the fixed cancelAll / setLeverage / adjustIsolatedMargin / scheduleCancel signatures', () => {
    const addr = '0x2c7536e3605d9c16a7a3d7b1898e529396a65c23';
    const cases: Array<[string, string, Record<string, unknown>, string]> = [
      ['1713825891591000007', 'cancelAllOrders', { address: addr, accountIndex: 2, marketId: 1 }, 'e9492bc844a44d89ede4a4afb5e629986123fc8f6e2103645c19a9829b0261178da76c667503ee04f29a63ed72228d0ea4f199406ced102f55a1e47ffb568a0c'],
      ['1713825891591000008', 'cancelAllOrders', { address: addr, accountIndex: 2 }, 'ef45fa55f6176bb179d5e61a610a68b3e4c17b8cf6b0e31bea0af2e2f0cc5dcc768989549f7869f1c9f88e62e8d892f99dd60a7437569d4393f44269761f7803'],
      ['1713825891591000009', 'setLeverage', { address: addr, accountIndex: 2, marketId: 1, leverage: 10, isolated: true }, '434c12799a4097cad58fd7a316ae471b77bb04a1856c8e194b4f2b05f4935312c46a4e545f3546969173b88812eb1069a020975453439c31366b04899a765e09'],
      ['1713825891591000010', 'adjustIsolatedMargin', { address: addr, accountIndex: 2, marketId: 1, amount: '-40.5' }, 'ae5b9fd56a698869a3fa51e82f70478338047a34e9920569c82832c2af91e396c0a2f76bde67a2ba48dd8686720eaaa955230a651a7f5ec9ec8bf3a2da1b8f0f'],
      ['1713825891591000011', 'scheduleCancel', { address: addr, accountIndex: 2, time: 1734567890123000 }, '6d9cf626bf60c850fe479cb49da521f4a65a5e6e1d47a2eeb68c068b0a47f9d4f9ff3b74ddd80aee4cff768a185a10fe33daffff48141defecaaf9bbf454fe05'],
    ];
    for (const [ts, act, body, sig] of cases) expect(signEd25519(SEED, legacyMessage(ts, act, body))).toBe(sig);
  });

  it('signs body-less GETs as timestamp + action and derives the action from the path', () => {
    expect(legacyMessage('1', 'inviteCodes')).toBe('1inviteCodes');
    expect(actionFromPath('/v1/affiliate/claimStatus?x=1')).toBe('claimStatus');
    expect(actionFromPath('/v1/cancelAllOrders')).toBe('cancelAllOrders');
  });
});

describe('arcus wallet EIP-712 signatures', () => {
  const pub = 'bf9ffbadbb20f8934d225bada08433174db44dcd1dc5bd5f7b1abc964ac4f857';

  it('createApiKey without nonce equals the fixed vector (index 255 and the index-less type for 0)', async () => {
    expect(await signTypedData(WALLET, createApiKeyTypedData({ chainId: 4663, apiWalletName: '2oolkit', publicKey: pub, validUntil: 1800000000000, accountIndex: 255 }))).toEqual({
      r: '0xcf8c7e79719923447d631fb262fa8f62d3f7725f62f0a508cbdfbbc0d62b8431',
      s: '0x6ead1a64a713a0a35f8a89d346bdd6b2c14a365a7b8f0c9ff9f0ad217128e2d6',
      v: '0x1b',
    });
    expect(await signTypedData(WALLET, createApiKeyTypedData({ chainId: 4663, apiWalletName: '2oolkit', publicKey: pub, validUntil: 1800000000000, accountIndex: 0 }))).toEqual({
      r: '0xbd4d0708d420ece2c376838e2cb0f4c20fb1ea90f84921945c7a500224b185bb',
      s: '0x7a1853fad8812581cf674de589d40d2e8a000160e3d524bd8d4d4a2b6bf8e74e',
      v: '0x1c',
    });
  });

  it('createApiKey with nonce signs the documented combined type and recovers to the wallet', async () => {
    const td = createApiKeyTypedData({ chainId: 46630, apiWalletName: 'quickstart', publicKey: pub, validUntil: 1800000000000, accountIndex: 0, nonce: '1730000000000000000' });
    expect(td.types.CreateApiKey.map((f) => `${f.type} ${f.name}`)).toEqual([
      'string apiWalletName',
      'string apiWalletPublicKey',
      'uint256 validUntil',
      'string nonce',
      'uint8 accountIndex',
    ]);
    expect(td.domain).toEqual({ name: 'Arcus API Key', version: '1', chainId: 46630 });
    const sig = await signTypedData(WALLET, td);
    const joined = sig.r + sig.s.slice(2) + sig.v.slice(2);
    expect(verifyTypedData(td.domain, td.types, td.message, joined)).toBe(ADDRESS);
  });

  it('revokeApiKey equals the fixed vector (255 and index-less 0)', async () => {
    expect(await signTypedData(WALLET, revokeApiKeyTypedData({ chainId: 4663, apiWalletName: '2oolkit', publicKey: pub, accountIndex: 255 }))).toEqual({
      r: '0x609db300f03b0afd23a6c76197a0e8e2ee185943869acd8001b46aa34b0750d9',
      s: '0x01a462a113d9cef8a516006fce2827fa9368d7fe73d16cff9eb1dc244ae3bbfb',
      v: '0x1c',
    });
    expect(await signTypedData(WALLET, revokeApiKeyTypedData({ chainId: 4663, apiWalletName: '2oolkit', publicKey: pub, accountIndex: 0 }))).toEqual({
      r: '0x5a8895774376e5a29c83e036d3709d20be82eda30c6c4835e7ac71dc2af1f9cb',
      s: '0x1056046520132eb3e222a4740ad38e2a2ccd1f43b56107334a1b9b661a299b98',
      v: '0x1c',
    });
  });

  it('withdraw and transfer equal the fixed vectors', async () => {
    const vault = '0x14b107cf534239c59571b066cb6497a321da897c';
    expect(
      await signTypedData(WALLET, withdrawTypedData({ chainId: 4663, verifyingContract: vault, ethereumAddress: ADDRESS, accountIndex: 0, amount: '5000000000', nonce: '1730000000000000000' })),
    ).toEqual({ r: '0x5663dd677d9b2c4f3b21398faeb0b36a03d579c0efce0042f63553f27c850c40', s: '0x47d69db0c24441b36f6eeb3df782132c9ef4424d648b6fe1ab7e7e1bc96e2580', v: '0x1b' });
    expect(
      await signTypedData(
        WALLET,
        transferTypedData({ chainId: 4663, verifyingContract: vault, ethereumAddress: ADDRESS, fromAccountIndex: 0, toAccountIndex: 1, amount: '100000000000', nonce: '1730000000000000000' }),
      ),
    ).toEqual({ r: '0xadde6f0bc5062d076d60acac841278e1aaf23360902ee118a34c6648f517aa13', s: '0x1245d7385fd1b3f8721eea915010e5e10c4f045a6f2dd9a46986d73690a0ddcc', v: '0x1b' });
  });

  it('spot withdraw uses the SpotAssetWithdraw type under its own domain', async () => {
    const td = withdrawTypedData({ chainId: 4663, verifyingContract: '0x14b107cf534239c59571b066cb6497a321da897c', ethereumAddress: ADDRESS, accountIndex: 0, amount: '70000000', nonce: '1', spotAssetId: 1 });
    expect(td.domain.name).toBe('Arcus Spot Withdraw');
    expect(td.primaryType).toBe('SpotAssetWithdraw');
    expect(td.types.SpotAssetWithdraw.find((f) => f.name === 'spotAssetId')?.type).toBe('uint16');
    const sig = await signTypedData(WALLET, td);
    expect(verifyTypedData(td.domain, td.types, td.message, sig.r + sig.s.slice(2) + sig.v.slice(2))).toBe(ADDRESS);
  });

  it('normalizes v to 27/28', () => {
    expect(splitEthSignature(`0x${'11'.repeat(32)}${'22'.repeat(32)}00`).v).toBe('0x1b');
    expect(splitEthSignature(`0x${'11'.repeat(32)}${'22'.repeat(32)}1c`).v).toBe('0x1c');
  });
});
