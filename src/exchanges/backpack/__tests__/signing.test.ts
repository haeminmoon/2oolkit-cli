import { createPrivateKey, sign as nodeSign } from 'crypto';
import { describe, expect, it } from 'vitest';
import {
  bodyPairs,
  buildBatchSigningString,
  buildSigningString,
  buildWsSigningString,
  publicKeyFromSecret,
  queryPairs,
  queryString,
  secretKeyFromBase64,
  signMessage,
  verifySignature,
} from '../signing';
import { BackpackWebSocket, buildWsPing, buildWsRequest } from '../ws';

// RFC 8032 §7.1 TEST 1 key (seed / public key / signature of the empty message).
const RFC_SEED_HEX = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const RFC_PUB_HEX = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
const RFC_SIG_EMPTY_HEX =
  'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b';
const SEED = Buffer.from(RFC_SEED_HEX, 'hex').toString('base64'); // nWGxne/9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A=
const PUB = Buffer.from(RFC_PUB_HEX, 'hex').toString('base64'); // 11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=

/** Independent signer: PKCS#8 DER prefix + Node crypto Ed25519. */
function nodeCryptoSign(seedB64: string, message: string): string {
  const raw = Buffer.from(seedB64, 'base64').subarray(0, 32);
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw]);
  return nodeSign(null, Buffer.from(message), createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })).toString('base64');
}

describe('backpack signing string (doc examples)', () => {
  it('cancel order example', () => {
    const s = buildSigningString('orderCancel', bodyPairs({ orderId: '28', symbol: 'SOL_USDC' }), 1614550000000, 5000);
    expect(s).toBe('instruction=orderCancel&orderId=28&symbol=SOL_USDC&timestamp=1614550000000&window=5000');
  });

  it('request without params signs only instruction, timestamp, window', () => {
    expect(buildSigningString('balanceQuery', [], 1614550000000)).toBe('instruction=balanceQuery&timestamp=1614550000000&window=5000');
  });

  it('batch orders example', () => {
    const orders = [
      { symbol: 'SOL_USDC_PERP', side: 'Bid', orderType: 'Limit', price: '141', quantity: '12' },
      { symbol: 'SOL_USDC_PERP', side: 'Bid', orderType: 'Limit', price: '140', quantity: '11' },
    ];
    expect(buildBatchSigningString(orders, 1750793021519, 5000)).toBe(
      'instruction=orderExecute&orderType=Limit&price=141&quantity=12&side=Bid&symbol=SOL_USDC_PERP' +
        '&instruction=orderExecute&orderType=Limit&price=140&quantity=11&side=Bid&symbol=SOL_USDC_PERP' +
        '&timestamp=1750793021519&window=5000',
    );
  });

  it('websocket subscribe string', () => {
    expect(buildWsSigningString(1614550000000)).toBe('instruction=subscribe&timestamp=1614550000000&window=5000');
  });

  it('sorts keys, formats booleans/ints, drops null/undefined/objects/arrays from bodies', () => {
    const pairs = bodyPairs({
      symbol: 'SOL_USDC',
      side: 'Bid',
      orderType: 'Limit',
      postOnly: true,
      reduceOnly: false,
      clientId: 7,
      price: '140.10',
      quantity: undefined,
      triggerPrice: null,
      recipientInformation: { withdrawal_address_id: 1 },
      list: ['a'],
    });
    expect(buildSigningString('orderExecute', pairs, 1, 60000)).toBe(
      'instruction=orderExecute&clientId=7&orderType=Limit&postOnly=true&price=140.10&reduceOnly=false&side=Bid&symbol=SOL_USDC&timestamp=1&window=60000',
    );
  });

  it('expands multi-valued query params in query order after sorting by key', () => {
    const pairs = queryPairs({ symbol: 'SOL_USDC', marketType: ['SPOT', 'PERP'], limit: 10, from: 1700000000000 });
    expect(buildSigningString('fillHistoryQueryAll', pairs, 2, 5000)).toBe(
      'instruction=fillHistoryQueryAll&from=1700000000000&limit=10&marketType=SPOT&marketType=PERP&symbol=SOL_USDC&timestamp=2&window=5000',
    );
  });

  it('batch: nested objects/arrays in an order are left out of its block; booleans/ints formatted; batch order kept', () => {
    const orders = [
      {
        symbol: 'SOL_USDC_PERP',
        side: 'Bid',
        orderType: 'Limit',
        price: '141',
        quantity: '12',
        postOnly: true,
        clientId: 7,
        meta: { note: 'a,b' },
        tags: ['x', 'y'],
        triggerPrice: null,
      },
      { symbol: 'SOL_USDC_PERP', side: 'Ask', orderType: 'Market', quantity: '0.5', reduceOnly: false, legs: [{ q: '1' }] },
    ];
    expect(buildBatchSigningString(orders, 1750793021519, 5000)).toBe(
      'instruction=orderExecute&clientId=7&orderType=Limit&postOnly=true&price=141&quantity=12&side=Bid&symbol=SOL_USDC_PERP' +
        '&instruction=orderExecute&orderType=Market&quantity=0.5&reduceOnly=false&side=Ask&symbol=SOL_USDC_PERP' +
        '&timestamp=1750793021519&window=5000',
    );
  });

  it('body string values are signed as the JSON values, commas included (docs: sign the exact string you send)', () => {
    const pairs = bodyPairs({ symbol: 'USDC', quantity: '1.5', clientId: 'payout,2026', address: 'addr', blockchain: 'Solana' });
    expect(buildSigningString('withdraw', pairs, 1614550000000)).toBe(
      'instruction=withdraw&address=addr&blockchain=Solana&clientId=payout,2026&quantity=1.5&symbol=USDC&timestamp=1614550000000&window=5000',
    );
  });

  it('rejects float numbers (decimals must be strings)', () => {
    expect(() => bodyPairs({ price: 1.5 })).toThrow(/decimal string/);
  });
});

/**
 * The server signs query values exactly as they appear in the URL (live probes 2026-12-05, COVERAGE.md
 * ## Verification P3/P4/P9/P10): the URL query and the signed `key=value` part must be the same bytes.
 */
describe('backpack query signing: signed bytes = sent bytes', () => {
  it('keeps a comma literal in both (borrow history `sources`; the probe-accepted P9 string)', () => {
    const pairs = queryPairs({ sources: 'Manual,AutoLend', limit: 5 });
    expect(queryString(pairs)).toBe('limit=5&sources=Manual,AutoLend');
    expect(buildSigningString('borrowHistoryQueryAll', pairs, 1796416073487, 5000)).toBe(
      'instruction=borrowHistoryQueryAll&limit=5&sources=Manual,AutoLend&timestamp=1796416073487&window=5000',
    );
  });

  it('percent-encodes reserved characters the same way in the URL and the signing string (P10)', () => {
    const pairs = queryPairs({ sources: 'Manual,AutoLend', positionId: 'a b&c+d', limit: 5 });
    const qs = queryString(pairs);
    expect(qs).toBe('limit=5&positionId=a%20b%26c%2Bd&sources=Manual,AutoLend');
    expect(buildSigningString('borrowHistoryQueryAll', pairs, 1796416282654, 5000)).toBe(
      `instruction=borrowHistoryQueryAll&${qs}&timestamp=1796416282654&window=5000`,
    );
  });

  it('a URLSearchParams string differs from ours only by the encoded comma', () => {
    const ours = queryString(queryPairs({ limit: 5, sources: 'Manual,AutoLend' }));
    const urlEncoded = new URLSearchParams({ limit: '5', sources: 'Manual,AutoLend' }).toString();
    expect(urlEncoded).toBe('limit=5&sources=Manual%2CAutoLend');
    expect(ours).toBe(urlEncoded.replace('%2C', ','));
  });
});

describe('backpack ed25519 keys and signatures', () => {
  it('derives the RFC 8032 public key from the base64 seed', () => {
    expect(publicKeyFromSecret(SEED)).toBe(PUB);
  });

  it('accepts a 64-byte seed‖pubkey secret', () => {
    const full = Buffer.concat([Buffer.from(RFC_SEED_HEX, 'hex'), Buffer.from(RFC_PUB_HEX, 'hex')]).toString('base64');
    expect(publicKeyFromSecret(full)).toBe(PUB);
  });

  it('rejects secrets of the wrong length', () => {
    expect(() => secretKeyFromBase64(Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/);
  });

  it('matches the RFC 8032 signature of the empty message', () => {
    expect(Buffer.from(signMessage('', SEED), 'base64').toString('hex')).toBe(RFC_SIG_EMPTY_HEX);
  });

  it('matches fixed vectors computed with an independent signer (Node crypto, PKCS#8)', () => {
    const vectors: Array<[string, string]> = [
      [
        'instruction=orderCancel&orderId=28&symbol=SOL_USDC&timestamp=1614550000000&window=5000',
        'CqlR1Dt/2GQq1X7E138yI1J0vI5dls1zl7UBPt0VoajleSZsvnM6DlfJ4TJE8HoAVa6el6o0xuTveyBeK7SACw==',
      ],
      [
        'instruction=balanceQuery&timestamp=1614550000000&window=5000',
        '0Xe7TkJWz9DGQ5TNj1mBNbiF5PTPIVch/B+5PzBZ0QdWQq/pmWAyP+AluwN5pPyKjz3SUaeL78eiy+TCcakEAQ==',
      ],
      [
        'instruction=subscribe&timestamp=1614550000000&window=5000',
        'nnH9lOoIF3v72vbmeopqLLUggbPuhAuXgYbQc6qJnYSsFW0ZM3hUVK4feOAmIHQA02vH16oz+C3+6HQmPkggDA==',
      ],
    ];
    for (const [msg, sig] of vectors) {
      expect(signMessage(msg, SEED)).toBe(sig);
      expect(nodeCryptoSign(SEED, msg)).toBe(sig);
      expect(verifySignature(msg, sig, PUB)).toBe(true);
    }
  });
});

describe('backpack websocket request', () => {
  it('public subscribe has no signature', () => {
    expect(buildWsRequest('SUBSCRIBE', ['depth.SOL_USDC', 'trade.SOL_USDC'], { id: '1' })).toEqual({
      method: 'SUBSCRIBE',
      params: ['depth.SOL_USDC', 'trade.SOL_USDC'],
      id: '1',
    });
  });

  it('private subscribe signs instruction=subscribe', () => {
    const msg = buildWsRequest('SUBSCRIBE', ['account.orderUpdate'], {
      signer: { apiKey: PUB, secretKey: SEED, timestamp: 1614550000000, window: 5000 },
    });
    expect(msg.signature).toEqual([
      PUB,
      'nnH9lOoIF3v72vbmeopqLLUggbPuhAuXgYbQc6qJnYSsFW0ZM3hUVK4feOAmIHQA02vH16oz+C3+6HQmPkggDA==',
      '1614550000000',
      '5000',
    ]);
  });

  it('includeVerifyingKey adds the query flag', () => {
    expect(new BackpackWebSocket().url).toBe('wss://ws.backpack.exchange');
    expect(new BackpackWebSocket({ includeVerifyingKey: true }).url).toBe('wss://ws.backpack.exchange/?includeVerifyingKey=true');
  });

  it('PING frame carries the required empty params', () => {
    expect(buildWsPing()).toEqual({ method: 'PING', params: [] });
    expect(buildWsPing('7')).toEqual({ method: 'PING', params: [], id: '7' });
  });

  it('private unsubscribe sends only the verifying key; private without credentials fails', () => {
    expect(buildWsRequest('UNSUBSCRIBE', ['account.orderUpdate'], { signer: { apiKey: PUB, secretKey: SEED } }).signature).toEqual([PUB]);
    expect(() => buildWsRequest('SUBSCRIBE', ['account.balanceUpdate'])).toThrow(/apiKey/);
  });
});
