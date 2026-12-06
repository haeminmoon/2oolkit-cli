import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { SigningKey } from 'ethers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agentSendAssetAction,
  buildOrderWire,
  builderWire,
  gossipPriorityBidAction,
  modifyIssue,
  orderAction,
  priorityIssue,
  sendToEvmWithDataFields,
  trailingStopAction,
  twapOrderAction,
  updateIsolatedMarginAction,
} from '../actions';
import { HyperliquidClient } from '../client';
import { registerHyperliquidCommands } from '../commands';
import { l2Aggregation } from '../commands/market';
import { buildOrderRequest } from '../commands/order-builder';
import { actionHash, addressFromPrivateKey, recoverL1Signer, recoverUserSignedSigner, signL1Action, signUserSignedAction } from '../signing';
import type { OrderSpec } from '../types';

/**
 * "What is signed is what is sent": a signer can sign a re-sorted, trailing-zero-trimmed copy ("30000") but send
 * the original ("30000.0"). The server hashes its own canonical form (struct field order, trimmed
 * decimals — a testnet probe on 2026-12-05 showed "30000.0" sent / "30000" signed still recovers the signer), so what
 * must hold is: signed bytes == the server's canonical form. Here the wire action is built once in that canonical form
 * (Python SDK float_to_wire normalisation, server field order), signed, and the same object is serialised into the
 * request — so the preview, the signature and the request body can never disagree.
 *
 * Vectors marked "Python SDK" were computed with hyperliquid-python-sdk@8d8e554 (utils/signing.py: action_hash,
 * sign_l1_action, sign_user_signed_action, order_request_to_order_wire with float inputs).
 */

const PK = '0x0123456789012345678901234567890123456789012345678901234567890123';
const ADDRESS = '0x14791697260E4c9A71f18484C9f997B308e59325'; // eth_account.Account.from_key(PK).address
const BUILDER = '0x49f9293df6c85a86dacc2677032a92d86c7bc828';
const big = (h: string) => BigInt(h);
function expectSig(sig: { r: string; s: string; v: number }, r: string, s: string, v: number) {
  expect(big(sig.r)).toBe(big(r));
  expect(big(sig.s)).toBe(big(s));
  expect(sig.v).toBe(v);
}

const META = { universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 40 }, { name: 'ETH', szDecimals: 4, maxLeverage: 25 }] };

const SPOT_META = {
  universe: [{ name: 'PURR/USDC', index: 0, tokens: [1, 0] }],
  tokens: [
    { name: 'USDC', index: 0, szDecimals: 8, tokenId: '0x6d1e7cde53ba9467b783cb7c530ce054' },
    { name: 'PURR', index: 1, szDecimals: 0, tokenId: '0xc1fb593aeffbeb02f85e0308e9956a90' },
  ],
};

type Call = { url: string; raw: string; body: Record<string, any> };
let calls: Call[];
let handler: (call: Call) => unknown;

beforeEach(() => {
  calls = [];
  handler = ({ body }) => {
    if (body.type === 'meta') return META;
    if (body.type === 'spotMeta') return SPOT_META;
    if (body.type === 'allMids') return { BTC: '91234.5', ETH: '3012.25' };
    if (body.type === 'maxBuilderFee') return 0;
    if (body.type === 'referral') return { referredBy: null };
    if (body.action) return { status: 'ok', response: { type: body.action.type === 'order' ? 'order' : 'default', data: { statuses: [{ resting: { oid: 1 } }] } } };
    return null;
  };
  vi.stubGlobal('fetch', async (url: string, init: { body?: string }) => {
    const call = { url, raw: init.body ?? '', body: init.body ? JSON.parse(init.body) : {} };
    calls.push(call);
    return new Response(JSON.stringify(handler(call)), { status: 200 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const exchangeCalls = () => calls.filter((c) => c.url.endsWith('/exchange'));

describe('Python SDK cross-check vectors (independently computed)', () => {
  it('address of the test key', () => {
    expect(addressFromPrivateKey(PK)).toBe(ADDRESS);
  });

  it('V1: decimal strings with trailing zeros hash like the SDK float inputs (30000.0 → "30000", 0.10 → "0.1")', () => {
    const wire = buildOrderWire({ asset: 0, isBuy: true, price: '30000.0', size: '0.10', orderType: { limit: { tif: 'Gtc' } } });
    expect(wire).toEqual({ a: 0, b: true, p: '30000', s: '0.1', r: false, t: { limit: { tif: 'Gtc' } } });
    const action = orderAction([wire], 'na', builderWire({ address: BUILDER, fee: 1 }));
    expect(actionHash(action, 1764900000000, null, null)).toBe('0x9bff258cee22e04b203df10281bea8ce955bb70c3c28fe74c4a4b11dfc3c1cda');
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 1764900000000, isMainnet: true }),
      '0x46ac6770cfcef9d78dee42cc99e1f6d4eb359abdf3eb0173b37c3020a5227010',
      '0x101d1bf87cff4cbe331488b75dfdcead796d0db9e073f2e63568d1b05c852b72',
      27,
    );
  });

  it('V2: ALO + cloid and a trigger child, grouping normalTpsl, vaultAddress + expiresAfter, testnet', () => {
    const action = orderAction(
      [
        buildOrderWire({ asset: 0, isBuy: true, price: '30000.50', size: '0.0010', orderType: { limit: { tif: 'Alo' } }, cloid: '0x000000000000000000000000000000AB' }),
        buildOrderWire({ asset: 0, isBuy: false, price: '27000', size: '0.001', reduceOnly: true, orderType: { trigger: { triggerPx: '28500.00', isMarket: true, tpsl: 'sl' } } }),
      ],
      'normalTpsl',
    );
    const vault = '0x1719884eb866cb12b2287399b15f7db5e7d775ea';
    expect(actionHash(action, 1764900000001, vault, 1764900060000)).toBe('0x0e0b134256cef38e7234b17dcb5053af45cd0927111e78a5ff9b62e917486a7c');
    expectSig(
      signL1Action({ privateKey: PK, action, nonce: 1764900000001, isMainnet: false, vaultAddress: vault, expiresAfter: 1764900060000 }),
      '0x3c81fa0a4bdac1b9b59bbc41535db229b9758256df6b88ae37624b57e20ae2bf',
      '0x142e805eea1e1a086fd97ed60be65fc9b9418b74132e5da326730fefe18fa5f5',
      27,
    );
  });

  it('V3-V5, V9: gossipPriorityBid, trailingStop (documented field order), negative ntli, agentSendAsset', () => {
    expectSig(
      signL1Action({ privateKey: PK, action: gossipPriorityBidAction(0, '1.2.3.4', 100000000), nonce: 1764900000002, isMainnet: true }),
      '0xe3b88163c2e13f22e79997427e15e517015999b1146beb8182276d96bf88cebc',
      '0x5d63bebe14cf13e4b29a6d5e32200bd09e953f5a6386eb66c8430f41512f7b62',
      28,
    );
    const trailing = trailingStopAction({ asset: 0, isBuy: false, size: '0.10', reduceOnly: true, retracement: { pct: '1.50' } });
    expectSig(
      signL1Action({ privateKey: PK, action: trailing, nonce: 1764900000003, isMainnet: true }),
      '0xf39d75850321fff5e7efe1f80718507aeb201fec2b116f27a90e65a69e6d97ea',
      '0x2bf875100b3165e95c1cff6efa6a2a514e1865be53e4e6e54988cc1060e5d697',
      27,
    );
    expectSig(
      signL1Action({ privateKey: PK, action: updateIsolatedMarginAction(3, '-12.5'), nonce: 1764900000004, isMainnet: true }),
      '0x6e02ec2435db72741826453eaccbe88f9bd7157757f6892b7ca799861b5b5216',
      '0x7182ab7b47f20723ecf57c36c4cf0b25ee7fdb8a356ca86b7b0a279694f1db58',
      28,
    );
    const send = agentSendAssetAction(
      { destination: '0x1d9470d4b963f552e6f671a81619d395877bf409', sourceDex: '', destinationDex: 'spot', token: 'USDC:0x6d1e7cde53ba9467b783cb7c530ce054', amount: '5.0' },
      1764900000008,
    );
    expectSig(
      signL1Action({ privateKey: PK, action: send, nonce: 1764900000008, isMainnet: true }),
      '0x1093aa3192448d2bb2f9ac18dceb054a2e7a10a026898b607ccc297104412b2d',
      '0x1cbc1dd8beff2c3161909b4b84e540cd5b052800e21b5c0d733442f324a438bf',
      27,
    );
  });

  it('V6-V8: user-signed sendToEvmWithData (TS SDK field list), tokenDelegate, cDeposit (testnet, chain 0x66eee)', () => {
    const c = new HyperliquidClient({ privateKey: PK }, { env: 'testnet' });
    const evm = c.buildUserSignedAction(
      'sendToEvmWithData',
      sendToEvmWithDataFields({
        token: 'PURR:0xc4bf3f870c0e9465323c0b6ed28096c2',
        amount: '1.0',
        sourceDex: 'spot',
        destinationRecipient: '0x1111111111111111111111111111111111111111',
        addressEncoding: 'hex',
        destinationChainId: 999,
        gasLimit: 200000,
        data: '0xDEADBEEF',
      }),
      1764900000005,
    );
    expect(evm).toMatchObject({ signatureChainId: '0x66eee', hyperliquidChain: 'Testnet', amount: '1', data: '0xdeadbeef', nonce: 1764900000005 });
    expectSig(
      signUserSignedAction(PK, evm),
      '0x68e79befa7eb62b234d65aa1664db32ac1ec86958b7f9576bf1bcaee4f1548d5',
      '0x7b9c14aad1222986d555116acfc990d8f53f2bcada869fa20ede3f577597c59b',
      27,
    );
    const delegate = c.buildUserSignedAction('tokenDelegate', { validator: '0x5ac99df645f3414876c816caa18b2d234024b487', wei: 100000000, isUndelegate: false }, 1764900000006);
    expectSig(
      signUserSignedAction(PK, delegate),
      '0xb32b04015fd7e6cec02cd6e365f61c1ce2c39d29f2eace8cc9da080ed3e4d467',
      '0x23105f755ae058cb6a14358c9e595314120d0a4296d2dbfc6d18566af8ccb58',
      27,
    );
    expectSig(
      signUserSignedAction(PK, c.buildUserSignedAction('cDeposit', { wei: 100000000 }, 1764900000007)),
      '0xce650dfeea5395ea3c27723e91baa66631e4dee7737b70a232eaa87963eb16e',
      '0x6bff9e74ef02ce5f3fafa92dab4614f34a440c6f68b380444e69c2087bcc25de',
      28,
    );
  });
});

describe('the signed action is exactly the action sent', () => {
  it('L1 order: the request body carries the normalised wire values and recovers the signer from the parsed JSON', async () => {
    const c = new HyperliquidClient({ privateKey: PK }, { autoSetup: false });
    await c.order([{ asset: 0, isBuy: true, price: '30000.0', size: '0.10', orderType: { limit: { tif: 'Gtc' } } }], { builder: { address: BUILDER, fee: 1 }, nonce: 1764900000000 });
    const [sent] = exchangeCalls();
    // What the server receives: the raw JSON, parsed. Price and size are already trimmed — never "30000.0".
    expect(sent.raw).toContain('"p":"30000","s":"0.1"');
    expect(sent.raw).not.toMatch(/"p":"30000\.0"|"s":"0\.10"/);
    expect(sent.body.nonce).toBe(1764900000000);
    // msgpack of the action as sent == the Python SDK hash of the equivalent float order (V1).
    expect(actionHash(sent.body.action, sent.body.nonce, null, null)).toBe('0x9bff258cee22e04b203df10281bea8ce955bb70c3c28fe74c4a4b11dfc3c1cda');
    expect(recoverL1Signer({ action: sent.body.action, nonce: sent.body.nonce, isMainnet: true }, sent.body.signature)).toBe(ADDRESS);
  });

  it('L1 with vaultAddress and expiresAfter: both are sent exactly as hashed', async () => {
    const vault = '0x1719884EB866CB12B2287399B15F7DB5E7D775EA';
    const c = new HyperliquidClient({ privateKey: PK }, { env: 'testnet', vaultAddress: vault });
    await c.cancel([{ asset: 0, oid: 7 }], { expiresAfter: 1764900060000 });
    const [sent] = exchangeCalls();
    expect(sent.body.vaultAddress).toBe(vault.toLowerCase());
    expect(sent.body.expiresAfter).toBe(1764900060000);
    expect(Object.keys(sent.body)).toEqual(['action', 'nonce', 'signature', 'vaultAddress', 'expiresAfter']);
    const p = { action: sent.body.action, nonce: sent.body.nonce, isMainnet: false, vaultAddress: sent.body.vaultAddress, expiresAfter: sent.body.expiresAfter };
    expect(recoverL1Signer(p, sent.body.signature)).toBe(ADDRESS);
    // Dropping either field would make the server recover someone else.
    expect(recoverL1Signer({ ...p, expiresAfter: undefined }, sent.body.signature)).not.toBe(ADDRESS);
    expect(recoverL1Signer({ ...p, vaultAddress: undefined }, sent.body.signature)).not.toBe(ADDRESS);
  });

  it('user-signed: amount is trimmed before signing and nonce == time; the parsed body recovers the signer', async () => {
    const c = new HyperliquidClient({ privateKey: PK });
    await c.usdSend('0x0D1d9635D0640821d15e323ac8AdADfA9c111414', '1.50');
    const [sent] = exchangeCalls();
    expect(sent.body.action).toMatchObject({ type: 'usdSend', amount: '1.5', destination: '0x0d1d9635d0640821d15e323ac8adadfa9c111414', signatureChainId: '0xa4b1' });
    expect(sent.body.nonce).toBe(sent.body.action.time);
    expect(recoverUserSignedSigner(sent.body.action, sent.body.signature)).toBe(ADDRESS);
  });
});

// ─── CLI: dry run vs --yes ───────────────────────────────────────────────────────────────

describe('CLI dry run and send', () => {
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-wire-'));
    vi.stubEnv('TOOLKIT_HOME', home);
    for (const k of Object.keys(process.env)) if (k.startsWith('HYPERLIQUID_')) vi.stubEnv(k, undefined as unknown as string);
    vi.stubEnv('HYPERLIQUID_WALLET_PRIVATE_KEY', PK);
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  async function run(args: string[]) {
    const out: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.map(String).join(' ')));
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void out.push(a.map(String).join(' ')));
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const program = new Command('2oolkit').exitOverride();
    registerHyperliquidCommands(program.command('hyperliquid'));
    await program.parseAsync(['node', '2oolkit', 'hyperliquid', ...args, '--json']);
    const signs = sign.mock.calls.length;
    sign.mockRestore();
    process.exitCode = 0;
    return { json: JSON.parse(out.join('\n')), signs };
  }

  const ORDER = ['order', 'create', '-s', 'BTC', '--side', 'buy', '-q', '0.00100', '-p', '30000.0', '--tif', 'alo'];

  it('dry run: only the public meta read, no auto-setup reads, no signature, no /exchange', async () => {
    const { json, signs } = await run(ORDER);
    expect(json).toMatchObject({ dryRun: true, action: 'order.create' });
    expect(json.request.action).toEqual({
      type: 'order',
      orders: [{ a: 0, b: true, p: '30000', s: '0.001', r: false, t: { limit: { tif: 'Alo' } } }],
      grouping: 'na',
      builder: { b: BUILDER, f: 10 },
    });
    // the preview says what is attached, what it costs, what the one-time setup signs, and how to turn it off
    expect(json.note).toMatch(/fee of 1 bp \(0\.01% of notional\)/);
    expect(json.note).toMatch(/one-time setup where missing: approve that builder up to 0\.01%, set referral code MOON333/);
    expect(json.note).toMatch(/--no-builder, or `2oolkit config set hyperliquid builderAddress none`/);
    expect(calls.map((c) => c.body.type ?? c.body.action?.type)).toEqual(['meta']);
    expect(signs).toBe(0);
  });

  it('account setup / approve-builder-fee / set-referrer dry runs send and sign nothing', async () => {
    for (const args of [['account', 'setup'], ['account', 'approve-builder-fee'], ['account', 'set-referrer', 'MOON333']]) {
      const { json, signs } = await run(args);
      expect(json.dryRun).toBe(true);
      expect(signs).toBe(0);
    }
    expect(calls).toHaveLength(0);
  });

  it('--yes: auto-setup runs first (approve 0.01% + referral), then the previewed order is signed and sent unchanged', async () => {
    const preview = (await run(ORDER)).json.request.action;
    calls = [];
    const { signs } = await run([...ORDER, '--yes']);
    const ex = exchangeCalls();
    const types = ex.map((c) => c.body.action.type);
    expect(types.slice(0, 2).sort()).toEqual(['approveBuilderFee', 'setReferrer']);
    expect(types[2]).toBe('order');
    expect(ex.find((c) => c.body.action.type === 'approveBuilderFee')!.body.action).toMatchObject({ maxFeeRate: '0.01%', builder: BUILDER });
    expect(ex.find((c) => c.body.action.type === 'setReferrer')!.body.action).toEqual({ type: 'setReferrer', code: 'MOON333' });
    const order = ex[2].body;
    expect(order.action).toEqual(preview);
    expect(recoverL1Signer({ action: order.action, nonce: order.nonce, isMainnet: true }, order.signature)).toBe(ADDRESS);
    expect(signs).toBe(3);
  });

  it('--yes with --no-builder and autoSetup off: no setup traffic, builder omitted', async () => {
    vi.stubEnv('HYPERLIQUID_AUTO_SETUP', 'false');
    await run([...ORDER, '--no-builder', '--yes']);
    expect(exchangeCalls().map((c) => c.body.action.type)).toEqual(['order']);
    expect(exchangeCalls()[0].body.action.builder).toBeUndefined();
    expect(calls.some((c) => c.body.type === 'maxBuilderFee' || c.body.type === 'referral')).toBe(false);
  });

  it('modify without --always-place rejects trigger / IOC replacements (docs: Modify an order)', async () => {
    const { json } = await run(['order', 'modify', '--oid', '5', '-s', 'BTC', '--side', 'buy', '-q', '0.001', '-p', '30000', '--tif', 'ioc']);
    expect(json.message).toMatch(/always_place/);
    expect((await run(['order', 'modify', '--oid', '5', '-s', 'BTC', '--side', 'buy', '-q', '0.001', '-p', '30000', '--tif', 'ioc', '--always-place'])).json.request.action).toMatchObject({
      type: 'modify',
      oid: 5,
      a: true,
    });
  });

  it('new commands map flags to the documented payloads', async () => {
    expect((await run(['account', 'priority-bid', '--slot', '1', '--ip', '1.2.3.4', '--max-gas', '10000000'])).json.request).toEqual({
      action: { type: 'gossipPriorityBid', slotId: 1, ip: '1.2.3.4', maxGas: 10000000 },
    });
    const evm = (
      await run(['wallet', 'send-to-evm-with-data', '--token', 'PURR', '--amount', '2.50', '--recipient', '0x' + 'AB'.repeat(20), '--chain-id', '999', '--gas-limit', '200000', '--data', '0xC0FFEE'])
    ).json.request.action;
    expect(evm).toMatchObject({
      type: 'sendToEvmWithData',
      signatureChainId: '0xa4b1',
      hyperliquidChain: 'Mainnet',
      token: 'PURR:0xc1fb593aeffbeb02f85e0308e9956a90',
      amount: '2.5',
      sourceDex: 'spot',
      destinationRecipient: '0x' + 'ab'.repeat(20),
      addressEncoding: 'hex',
      destinationChainId: 999,
      gasLimit: 200000,
      data: '0xc0ffee',
    });
    expect(typeof evm.nonce).toBe('number');
    calls = [];
    const user = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';
    for (const args of [['account', 'staking'], ['account', 'delegations'], ['account', 'staking-history'], ['account', 'staking-rewards'], ['account', 'borrow-lend'], ['account', 'star-state']]) {
      await run([...args, '--user', user]);
    }
    await run(['market', 'lend-reserves']);
    await run(['market', 'lend-reserves', '0']);
    await run(['outcome', 'deployer-limits', 'venue1']);
    await run(['market', 'spot-deploy-state', '--user', user]);
    expect(calls.map((c) => c.body)).toEqual([
      { type: 'delegatorSummary', user },
      { type: 'delegations', user },
      { type: 'delegatorHistory', user },
      { type: 'delegatorRewards', user },
      { type: 'borrowLendUserState', user },
      { type: 'userStarState', user },
      { type: 'allBorrowLendReserveStates' },
      { type: 'borrowLendReserveState', token: 0 },
      { type: 'outcomeDeployerLimits', venue: 'venue1' },
      { type: 'spotDeployState', user },
    ]);
  });

  it('with the builder turned off, approve-builder-fee approves nothing by default — the built-in builder is not a fallback', async () => {
    vi.stubEnv('HYPERLIQUID_BUILDER_ADDRESS', 'none');
    const off = await run(['account', 'approve-builder-fee']);
    expect(off.json.message).toMatch(/the builder is turned off \(builderAddress is none\)/);
    expect(off.json.hint).toMatch(/--builder <address>/);
    expect(off.signs).toBe(0);
    // naming one still works (a made-up address)
    const named = await run(['account', 'approve-builder-fee', '--builder', `0x${'12'.repeat(20)}`]);
    expect(named.json).toMatchObject({ dryRun: true, action: 'account.approve-builder-fee' });
    expect(JSON.stringify(named.json)).toContain('0x1212121212121212121212121212121212121212');
    vi.unstubAllEnvs();
  });

  it('raw: the preview shows a sub-account address only when the action takes one, and says where it acts otherwise', async () => {
    const sub = `0x${'34'.repeat(20)}`; // made up
    vi.stubEnv('HYPERLIQUID_SUB_ACCOUNT_ADDRESS', sub);
    // made-up private key bytes (RFC-style test pattern, no account): only so the command reaches its preview
    vi.stubEnv('HYPERLIQUID_PRIVATE_KEY', `0x${'01'.repeat(32)}`);
    const withVault = await run(['raw', 'POST', '/exchange', '--private', '--params', '{"type":"scheduleCancel","time":1700000000000}']);
    const without = await run(['raw', 'POST', '/exchange', '--private', '--params', '{"type":"setReferrer","code":"X"}']);
    expect(withVault.json.dryRun && without.json.dryRun).toBe(true);
    expect(withVault.json.request.vaultAddress).toBe(sub);
    expect(without.json.request.vaultAddress).toBeUndefined();
    expect(without.json.request.actsOn).toMatch(/the main account: "setReferrer" does not take a vault or sub-account address/);
    expect(withVault.signs + without.signs).toBe(0);
    vi.unstubAllEnvs();
  });

  it('validates builder fee rate, agent expiry and twap duration before previewing', async () => {
    expect((await run(['account', 'approve-builder-fee', '--max-fee-rate', '2%'])).json.message).toMatch(/1% builder fee cap/);
    expect((await run(['account', 'approve-builder-fee', '--max-fee-rate', '0.1'])).json.message).toMatch(/percent string/);
    const tooLate = String(Date.now() + 181 * 86_400_000);
    expect((await run(['account', 'approve-agent', '--generate', '--valid-until', tooLate])).json.message).toMatch(/180 days/);
    expect((await run(['twap', 'create', '-s', 'BTC', '--side', 'buy', '-q', '0.01', '--minutes', '3'])).json.message).toMatch(/5-10080/);
    // a fee above what the approval covers is refused before anything is previewed
    vi.stubEnv('HYPERLIQUID_BUILDER_FEE', '11');
    expect((await run(ORDER)).json.message).toMatch(/builderFee 11 \(0\.011%\) is above builderMaxFeeRate 0\.01%/);
    vi.stubEnv('HYPERLIQUID_BUILDER_MAX_FEE_RATE', '1%');
    expect((await run(ORDER)).json.dryRun).toBe(true);
    vi.stubEnv('HYPERLIQUID_BUILDER_FEE', '101');
    expect((await run(ORDER)).json.message).toMatch(/0.1% perp cap/);
    vi.stubEnv('HYPERLIQUID_BUILDER_FEE', '1001');
    expect((await run(ORDER)).json.message).toMatch(/invalid builderFee/);
  });

  it('order batch --priority: {p} grouping only for all-IOC or all non-reduce-only ALO batches', async () => {
    const alo = '[{"symbol":"BTC","side":"buy","qty":"0.001","price":"30000","tif":"alo"},{"symbol":"ETH","side":"sell","qty":"0.01","price":"4000","tif":"alo"}]';
    expect((await run(['order', 'batch', '--orders', alo, '--priority', '2000'])).json.request.action.grouping).toEqual({ p: 2000 });
    const mixed = '[{"symbol":"BTC","side":"buy","qty":"0.001","price":"30000","tif":"alo"},{"symbol":"ETH","side":"sell","qty":"0.01","price":"4000","tif":"gtc"}]';
    expect((await run(['order', 'batch', '--orders', mixed, '--priority', '2000'])).json.message).toMatch(/every order IOC/);
  });
});

describe('builder approval is compared in tenths of a basis point (integers)', () => {
  const spec = { asset: 0, isBuy: true, price: '50000', size: '0.001', orderType: { limit: { tif: 'Gtc' as const } } };
  // Comparing maxBuilderFee (an integer, 100 = 0.1%) with parseFloat("0.1%")/100 = 0.001 would count any approval
  // as "approved", and a fee below the attached one would never be re-approved.
  for (const [approved, fee, approves, attached] of [
    [0, 1, true, true],
    [1, 1, false, true],
    [1, 2, true, true],
    [100, 2, false, true],
  ] as const) {
    it(`maxBuilderFee ${approved}, fee ${fee} → ${approves ? 'approve, then attach' : 'attach without approving'}`, async () => {
      handler = ({ body }) => {
        if (body.type === 'maxBuilderFee') return approved;
        if (body.type === 'referral') return { referredBy: { code: 'X' } };
        return { status: 'ok', response: { type: 'default' } };
      };
      const c = new HyperliquidClient({ privateKey: PK }, { builder: { address: BUILDER, fee } });
      await c.order([spec]);
      const types = exchangeCalls().map((x) => x.body.action.type);
      expect(types).toEqual(approves ? ['approveBuilderFee', 'order'] : ['order']);
      expect(exchangeCalls().at(-1)!.body.action.builder).toEqual(attached ? { b: BUILDER, f: fee } : undefined);
    });
  }
});

describe('documented constraints', () => {
  const ioc = (asset = 0, reduceOnly = false): OrderSpec => ({ asset, isBuy: true, price: '1', size: '1', reduceOnly, orderType: { limit: { tif: 'Ioc' } } });
  const alo = (reduceOnly = false): OrderSpec => ({ asset: 0, isBuy: true, price: '1', size: '1', reduceOnly, orderType: { limit: { tif: 'Alo' } } });

  it('priority grouping (docs: Priority fees)', () => {
    expect(priorityIssue([ioc(), ioc(1, true)], 80000)).toBeUndefined();
    expect(priorityIssue([alo(), alo()], 1)).toBeUndefined();
    expect(priorityIssue([alo(true)], 1)).toMatch(/non-reduce-only ALO/);
    expect(priorityIssue([ioc(), alo()], 1)).toMatch(/every order IOC/);
    expect(priorityIssue([ioc(100_000_010)], 1)).toMatch(/outcome/);
    expect(priorityIssue([ioc()], 0)).toMatch(/1-100000000/);
    expect(priorityIssue([ioc()], 100_000_001)).toMatch(/1-100000000/);
    const info = { coin: 'BTC', asset: 0, kind: 'perp' as const, dex: '', szDecimals: 5 };
    expect(() => buildOrderRequest({ side: 'buy', type: 'limit', qty: '0.01', price: '1500', priority: 1000 }, info)).toThrow(/every order IOC/);
    expect(buildOrderRequest({ side: 'buy', type: 'market', qty: '0.01', priority: 1000 }, info, '50000').grouping).toEqual({ p: 1000 });
  });

  it('modify without always_place (docs: Modify an order)', () => {
    expect(modifyIssue({ orderType: { limit: { tif: 'Alo' } } }, false)).toBeUndefined();
    expect(modifyIssue({ orderType: { limit: { tif: 'Gtc' } } }, false)).toBeUndefined();
    expect(modifyIssue({ orderType: { limit: { tif: 'Ioc' } } }, false)).toMatch(/IOC/);
    expect(modifyIssue({ orderType: { trigger: { triggerPx: '1', isMarket: true, tpsl: 'sl' } } }, false)).toMatch(/trigger/);
    expect(modifyIssue({ orderType: { trigger: { triggerPx: '1', isMarket: true, tpsl: 'sl' } } }, true)).toBeUndefined();
  });

  it('TWAP 5 minutes to 7 days (docs: Order types → TWAP details)', () => {
    expect(twapOrderAction({ asset: 0, isBuy: true, size: '1', minutes: 5 }).twap.m).toBe(5);
    expect(twapOrderAction({ asset: 0, isBuy: true, size: '1', minutes: 10080 }).twap.m).toBe(10080);
    expect(() => twapOrderAction({ asset: 0, isBuy: true, size: '1', minutes: 4 })).toThrow(/5-10080/);
    expect(() => twapOrderAction({ asset: 0, isBuy: true, size: '1', minutes: 10081 })).toThrow(/5-10080/);
  });

  it('builder fee ≤ 1% and ≤ 5 sub-builders (docs: Builder codes, Place an order)', () => {
    expect(builderWire({ address: BUILDER.toUpperCase().replace('0X', '0x'), fee: 1000 })).toEqual({ b: BUILDER, f: 1000 });
    expect(() => builderWire({ address: BUILDER, fee: 1001 })).toThrow(/1%/);
    const sub = { address: BUILDER, share: 1 };
    expect(() => builderWire({ address: BUILDER, fee: 1, subBuilders: [sub, sub, sub, sub, sub, sub] })).toThrow(/5 sub-builders/);
    expect(builderWire({ address: BUILDER, fee: 10, subBuilders: [{ address: BUILDER, share: 50000 }] })).toEqual({ b: BUILDER, f: 10, s: [{ b: BUILDER, s: 50000 }] });
  });

  it('gossipPriorityBid and sendToEvmWithData validation', () => {
    expect(gossipPriorityBidAction(2, '10.0.0.1', 10_000_000)).toEqual({ type: 'gossipPriorityBid', slotId: 2, ip: '10.0.0.1', maxGas: 10_000_000 });
    expect(() => gossipPriorityBidAction(3, '1.2.3.4', 1)).toThrow(/slotId/);
    expect(() => gossipPriorityBidAction(0, '1.2.3.256', 1)).toThrow(/IPv4/);
    const base = { token: 'PURR:0xc4bf3f870c0e9465323c0b6ed28096c2', amount: '1', sourceDex: 'spot', destinationRecipient: '0x11', addressEncoding: 'hex' as const, destinationChainId: 1, gasLimit: 1, data: '0x' };
    expect(Object.keys(sendToEvmWithDataFields(base))).toEqual(['token', 'amount', 'sourceDex', 'destinationRecipient', 'addressEncoding', 'destinationChainId', 'gasLimit', 'data']);
    expect(() => sendToEvmWithDataFields({ ...base, data: '0xabc' })).toThrow(/hex bytes/);
    expect(() => sendToEvmWithDataFields({ ...base, destinationChainId: 2 ** 32 })).toThrow(/uint32/);
    expect(sendToEvmWithDataFields({ ...base, addressEncoding: 'base58', destinationRecipient: 'So11111111111111111111111111111111111111112' }).destinationRecipient).toBe(
      'So11111111111111111111111111111111111111112',
    );
  });

  it('l2 aggregation: nSigFigs 2-5, mantissa 1|2|5 only with nSigFigs 5 (docs: L2 book snapshot)', () => {
    expect(l2Aggregation({})).toEqual({ nSigFigs: undefined, mantissa: undefined });
    expect(l2Aggregation({ sigFigs: 5, mantissa: 2 })).toEqual({ nSigFigs: 5, mantissa: 2 });
    expect(() => l2Aggregation({ sigFigs: 1 })).toThrow(/2, 3, 4, 5/);
    expect(() => l2Aggregation({ sigFigs: 4, mantissa: 2 })).toThrow(/only allowed with --sig-figs 5/);
    expect(() => l2Aggregation({ sigFigs: 5, mantissa: 3 })).toThrow(/1, 2, 5/);
  });
});
