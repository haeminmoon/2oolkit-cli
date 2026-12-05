import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';
import {
  associatedTokenAddress,
  centralStateAddress,
  compileLegacyMessage,
  computeUnitPriceInstruction,
  decodePubkey,
  depositAccounts,
  depositInstruction,
  isOnCurve,
  mintTestUsdcInstruction,
  onchainConfig,
  serializeTransaction,
  usdcToBaseUnits,
} from '../solana';

/*
 * Vectors produced offline with @solana/web3.js 1.98.4 (the version bundled in the official
 * @pacifica-fi/mcp-server package) for keypair seed 32 × 0x07 and blockhash
 * EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k. Mainnet central state / vault equal the constants
 * hard-coded in the official Python SDK deposit.py; the account order equals live mainnet deposit
 * transactions of program PCFA5iYg… (checked via public RPC getTransaction).
 */
const KP = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7));
const PUB = bs58.encode(KP.publicKey);
const BLOCKHASH = 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k';

const WEB3_MAINNET_DEPOSIT =
  'AWjOztzBrDmtrUX0t1JYtkP2JJzgMZgOvcdEKCtGCJWQy5cppvBBjz5keoqhoPjsEr4TkC5isE2PqHIxmG3Z4g0BAAcL6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0ixZgvoLsjheUdWU+YqXOE2zKFqeza03kt+63Mpkv6FGdWcwLkkYlNdJLqa+T5FOpPRfoULmRYZ8kWSidtXddvB2et7IzM6kI4YJtm/HAEb8I3syUyEkE82Jtk/h7EEXmb8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABfsLQZ61vem0yT0wmtwjt0RQ2hVfvaD0aTnArGEsxDKjJclj04kifG7PRApFI4NgwtaE5na/xCEBI572Nvp+FkDBkZv5SEXMv/srbpyw5vnvIzlu8X3EmssQ5s6QAAAAMb6evO+2606PWXzaqvJdDGxu+TC0vbg5HymAgNFL11hBa991EPlkGIs80WxB/B2tsLhaJ28qT4ZbyKSbkktqOQG3fbh12Whk9nL4UbO63msHLSF7V9bN5E6jPWFfv8AqcSa53YDeCBU8Xqd7OpDtETroO2xLG8dMcbg5KhL8FLrAgcACQPoAwAAAAAAAAkKAAIDAQoGCAQFCRDyI8aJUuHytiC8vgAAAAAA';
const WEB3_TESTNET_DEPOSIT =
  'Ab2zk/8bwsG5DUDhi58Md3W3TkLfHvk7Bw+M3HYPD1Brh0dYdtfFBAu7riku5NafU6jgeyrF6wF43AmfeY12zQsBAAYK6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iwdjycMn8vCPusddLvEYvG4MlQj+8j/JH1MszljK+HPE0HkHxqjdd+AABUScG++ItEDv4OEAQ2KsZudjqlvGTdaSaT5IuEGjf/yEbOGmk7GUIAXG50yX43KqttE57rLKoMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIs3SfHTy0sCWjUtF5s91wR5grjO9GxaD6JA22z5o96njJclj04kifG7PRApFI4NgwtaE5na/xCEBI572Nvp+FkMNJwQXgQEE0gB187bFcjo0yGGfLrCUs3bLdem75drNgbd9uHXZaGT2cvhRs7reawctIXtX1s3kTqM9YV+/wCpBwcw6JdVg63roofnM+3B5hTjhe+iq9RZRXHyr7YW/OjEmud2A3ggVPF6nezqQ7RE66DtsSxvHTHG4OSoS/BS6wEHCgADAQIIBgkEBQcQ8iPGiVLh8raAlpgAAAAAAA==';
const WEB3_TESTNET_MINT =
  'ARHM7chM76h1DmX3epqsvBC7c1yIF//06BDUx6XcEywJZVmp6PdPLzoBJZH3OeEsS7BhPLOodHQlqkBrRuigGQsBAAUJ6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0ixJpPki4QaN//IRs4aaTsZQgBcbnTJfjcqq20Tnussqg8ayF746PCy+sUX83ZwVttcHAgq40YodMb6c2PsYuQ3TBwcw6JdVg63roofnM+3B5hTjhe+iq9RZRXHyr7YW/OgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB2PJwyfy8I+6x10u8Ri8bgyVCP7yP8kfUyzOWMr4c8TjJclj04kifG7PRApFI4NgwtaE5na/xCEBI572Nvp+FkMNJwQXgQEE0gB187bFcjo0yGGfLrCUs3bLdem75drNgbd9uHXZaGT2cvhRs7reawctIXtX1s3kTqM9YV+/wCpxJrndgN4IFTxep3s6kO0ROug7bEsbx0xxuDkqEvwUusBBwgAAgEDBQYIBBB2kE52m9a5ugDkC1QCAAAA';

function signedTx(instructions: Parameters<typeof compileLegacyMessage>[1]): string {
  const msg = compileLegacyMessage(PUB, instructions, BLOCKHASH);
  return Buffer.from(serializeTransaction(msg, nacl.sign.detached(msg, KP.secretKey))).toString('base64');
}

describe('pacifica solana helpers', () => {
  it('curve check', () => {
    expect(isOnCurve(KP.publicKey)).toBe(true);
    expect(isOnCurve(decodePubkey('9Gdmhq4Gv1LnNMp7aiS1HSVd7pNnXNMsbuXALCQRmGjY'))).toBe(false);
  });

  it('derives the documented mainnet / testnet addresses', () => {
    const main = depositAccounts(PUB, onchainConfig('mainnet'));
    expect(main.centralState).toBe('9Gdmhq4Gv1LnNMp7aiS1HSVd7pNnXNMsbuXALCQRmGjY');
    expect(main.pacificaVault).toBe('72R843XwZxqWhsJceARQQTTbYtWy6Zw9et2YV4FpRHTa');
    expect(main.eventAuthority).toBe('2cPFdP7ADcdQE2rG9BqASYAVosZv3PX5yCyTdYCfGq8V');
    expect(main.depositorUsdcAccount).toBe('7woc3ajaGMMXczFYjxon4aQoHH3j126fMUR9c58eHRsK');
    expect(centralStateAddress(onchainConfig('testnet').programId)).toBe('2zPRq1Qvdq5A4Ld6WsH7usgCge4ApZRYfhhf5VAjfXxv');
    expect(associatedTokenAddress(PUB, onchainConfig('testnet').usdcMint)).toBe('5xUfaGLQjsgWJhSfnj5wmet88YiBfc6zb1auYpd5bd1c');
  });

  it('mainnet deposit tx (with priority fee) is byte-identical to web3.js', () => {
    const ix = depositInstruction(depositAccounts(PUB, onchainConfig('mainnet')), usdcToBaseUnits('12.5'));
    expect(signedTx([computeUnitPriceInstruction(1000n), ix])).toBe(WEB3_MAINNET_DEPOSIT);
  });

  it('testnet deposit tx is byte-identical to web3.js', () => {
    const ix = depositInstruction(depositAccounts(PUB, onchainConfig('testnet')), usdcToBaseUnits('10'));
    expect(signedTx([ix])).toBe(WEB3_TESTNET_DEPOSIT);
  });

  it('testnet faucet mint tx is byte-identical to web3.js', () => {
    expect(signedTx([mintTestUsdcInstruction(PUB, onchainConfig('testnet'), usdcToBaseUnits('10000'))])).toBe(WEB3_TESTNET_MINT);
  });

  it('USDC base units', () => {
    expect(usdcToBaseUnits('0.000001')).toBe(1n);
    expect(usdcToBaseUnits('420.69')).toBe(420_690_000n);
    expect(() => usdcToBaseUnits('0')).toThrow(/positive/);
    expect(() => usdcToBaseUnits('1.0000001')).toThrow(/decimals/);
  });
});
