import * as util from 'util';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';
import * as lib from '../lib';

/**
 * A program that uses the clients as a library logs objects now and then. Printing a client — `console.log(client)`,
 * an error handler that dumps its context, `JSON.stringify` — must not print the keys it was given.
 *
 * Every key below is made up for this test: text that is no key, repeated bytes, or a key pair derived from a fixed
 * seed of sevens (tweetnacl, nothing ever funded).
 */
const SECRET = 'made-up-secret-value-ABCDEFGH-0001';
const HEX = `0x${'1f'.repeat(32)}`;
const pair = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7));
const BASE58 = bs58.encode(pair.secretKey);
const BASE64 = Buffer.from(pair.secretKey.slice(0, 32)).toString('base64');

/* eslint-disable @typescript-eslint/no-explicit-any */
const L = lib as any;
const CASES: Array<{ name: string; make: () => unknown; secrets: string[] }> = [
  { name: 'OkxClient', make: () => new L.OkxClient({ apiKey: 'k', secretKey: SECRET, passphrase: `${SECRET}-p` }), secrets: [SECRET] },
  { name: 'OkxWebSocket', make: () => new L.OkxWebSocket({ url: 'ws://127.0.0.1:1', credentials: { apiKey: 'k', secretKey: SECRET, passphrase: SECRET } }), secrets: [SECRET] },
  { name: 'BybitClient', make: () => new L.BybitClient({ apiKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'BybitWebSocket', make: () => new L.BybitWebSocket({ apiKey: 'k', secretKey: SECRET, channel: 'private' }), secrets: [SECRET] },
  { name: 'BinanceSpotClient', make: () => new L.BinanceSpotClient({ apiKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'BinanceClient', make: () => new L.BinanceClient({ apiKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'BinanceSpotWsApi', make: () => new L.BinanceSpotWsApi({ apiKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'UpbitClient', make: () => new L.UpbitClient({ accessKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'BithumbClient', make: () => new L.BithumbClient({ accessKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'FlipsterClient', make: () => new L.FlipsterClient({ apiKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'FlipsterStream', make: () => new L.FlipsterStream({ apiKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'QfexClient', make: () => new L.QfexClient({ apiKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'QfexTradeSession', make: () => new L.QfexTradeSession({ apiKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'KiwoomClient', make: () => new L.KiwoomClient({ appKey: 'k', secretKey: SECRET }), secrets: [SECRET] },
  { name: 'TossClient', make: () => new L.TossClient({ clientId: 'k', clientSecret: SECRET }), secrets: [SECRET] },
  { name: 'BackpackClient', make: () => new L.BackpackClient({ apiKey: 'k', secretKey: BASE64 }), secrets: [BASE64] },
  { name: 'ArcusClient', make: () => new L.ArcusClient({ apiKey: 'k', secretKey: HEX, walletPrivateKey: HEX }), secrets: [HEX, HEX.slice(2)] },
  { name: 'VariationalClient', make: () => new L.VariationalClient({ apiKey: 'k', apiSecret: SECRET, privateKey: SECRET }), secrets: [SECRET] },
  { name: 'GrvtClient', make: () => new L.GrvtClient({ apiKey: SECRET, apiSecret: HEX }), secrets: [SECRET, HEX, HEX.slice(2)] },
  { name: 'HyperliquidClient', make: () => new L.HyperliquidClient({ privateKey: HEX }), secrets: [HEX, HEX.slice(2)] },
  { name: 'LighterClient', make: () => new L.LighterClient({ apiPrivateKey: `${HEX.slice(2)}${'00'.repeat(8)}`, accountIndex: '1', apiKeyIndex: 4 }), secrets: [HEX.slice(2)] },
  { name: 'PacificaClient', make: () => new L.PacificaClient({ privateKey: BASE58 }), secrets: [BASE58] },
];
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The same key as the bytes a client may keep it in: how `util.inspect` prints a Buffer and a typed array. */
function byteForms(bytes: Uint8Array): string[] {
  const head = [...bytes.slice(0, 8)];
  return [head.map((b) => b.toString(16).padStart(2, '0')).join(' '), head.join(', ')];
}
const BYTES = [
  ...byteForms(Buffer.from(SECRET, 'utf8')),
  ...byteForms(Buffer.from(HEX.slice(2), 'hex')),
  ...byteForms(pair.secretKey), // the seed half
  ...byteForms(pair.secretKey.slice(32)), // not secret, but next to it: a dump of the whole pair would show both
].slice(0, 6);

describe('printing a client does not print its keys', () => {
  for (const { name, make, secrets } of CASES) {
    it(name, () => {
      const client = make();
      const shown = util.inspect(client, { depth: 8, breakLength: Infinity, maxArrayLength: 100 });
      for (const secret of secrets) expect(shown.includes(secret), `util.inspect shows a key of ${name}`).toBe(false);
      for (const bytes of BYTES) expect(shown.includes(bytes), `util.inspect shows the bytes of a key of ${name}: ${bytes}`).toBe(false);
      let json = '';
      try {
        json = JSON.stringify(client) ?? '';
      } catch {
        json = ''; // an object that cannot be serialised prints nothing
      }
      for (const secret of secrets) expect(json.includes(secret), `JSON.stringify shows a key of ${name}`).toBe(false);
    });
  }
});
