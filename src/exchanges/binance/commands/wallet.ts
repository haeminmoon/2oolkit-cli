import type { Command } from 'commander';
import { parseDecimal } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import { SNAPSHOT_TYPES, SUB_ACCOUNT_TYPES, UNIVERSAL_TRANSFER_TYPES } from '../constants';
import { BinanceSubAccountClient, movePositionParams, type MovePositionParams } from '../subaccount';
import { BinanceWalletClient } from '../wallet';
import { clientOptions, loadCredentials, need, needOne, O, read, write, type AuthLevel, type P, type Params } from './shared';

const wallet = (level: AuthLevel = 'signed') => new BinanceWalletClient(loadCredentials(level), clientOptions());
const sub = () => new BinanceSubAccountClient(loadCredentials('signed'), clientOptions());

const coinReq: P = { f: '-c, --coin <coin>', k: 'sym', req: true, d: 'coin, e.g. USDT' };
const coin: P = { f: '-c, --coin <coin>', k: 'sym', d: 'coin filter' };
const asset: P = { f: '-a, --asset <asset>', k: 'sym', d: 'asset filter' };
const network: P = { f: '-n, --network <network>', d: 'network, e.g. ETH, BSC, TRX' };

/**
 * A withdrawal names its network. The API takes one without and then uses "the default network of the coin" — which
 * need not be the network the address is on, and coins sent over the wrong network are gone. So here it is required,
 * and the preview says it.
 */
function needNetwork(p: Params): void {
  if (p.network === undefined || String(p.network).trim() === '') {
    throw new ActionableError('--network is required for a withdrawal: without it Binance uses the default network of the coin, which may not be the one the address is on', 'networks of a coin: 2oolkit binance wallet coins');
  }
}
const withdrawNote = (p: Params) => `withdraws ${p.amount} ${p.coin} to ${p.address} on network ${p.network} — check that the address is on that network`;
const page = (n = 'page'): P => ({ f: `--${n} <n>`, k: 'int', d: n === 'current' ? 'page number (current)' : 'page number' });
const size = (n = 'limit'): P => ({ f: `--${n} <n>`, k: 'int', d: 'rows per page' });
const email: P = { f: '-e, --email <email>', req: true, d: 'sub-account email' };
const emailOpt: P = { f: '-e, --email <email>', d: 'sub-account email filter' };
const futuresType: P = { f: '--futures-type <type>', n: 'futuresType', k: 'choice', c: ['1', '2'], def: '1', d: '1 = USDⓈ-M, 2 = COIN-M' };
const num = (p: Record<string, unknown>, k: string) => (p[k] === undefined ? undefined : Number(p[k]));
const v1: P = { f: '--v1', n: '_v1', k: 'flag', d: 'use the older v1 endpoint (USDⓈ-M only)' };

export function registerWalletCommands(root: Command): void {
  const g = root.command('wallet').description('Wallet: coins, deposits, withdrawals, transfers, funding wallet, dust, API key info (signed, prod only)');

  read(g, { name: 'status', desc: 'System status (GET /sapi/v1/system/status)', run: () => wallet('none').systemStatus() });
  read(g, { name: 'coins', desc: 'All coins: networks, fees, limits (GET /sapi/v1/capital/config/getall)', opts: [O.recv], run: (p) => wallet().allCoins(p) });
  read(g, { name: 'deposit-address', desc: 'Deposit address (GET /sapi/v1/capital/deposit/address)', opts: [coinReq, network, { f: '--amount <amount>', k: 'dec', d: 'amount (some networks)' }, O.recv], run: (p) => wallet().depositAddress(p as never) });
  read(g, { name: 'deposit-addresses', desc: 'All deposit addresses of a coin (GET /sapi/v1/capital/deposit/address/list)', opts: [coinReq, network, O.recv], run: (p) => wallet().depositAddressList(p as never) });
  read(g, {
    name: 'deposits',
    desc: 'Deposit history (GET /sapi/v1/capital/deposit/hisrec)',
    opts: [coin, { f: '--status <n>', k: 'int', d: '0 pending, 1 success, 2 rejected, 6 credited, 7 wrong, 8 waiting' }, O.start, O.end, { f: '--offset <n>', k: 'int', d: 'offset' }, O.limit, { f: '--tx-id <id>', n: 'txId', d: 'transaction id' }, { f: '--include-source', n: 'includeSource', k: 'flag', d: 'include sourceAddress' }, O.recv],
    run: (p) => wallet().depositHistory(p as never),
  });
  write(g, {
    name: 'deposit-credit-apply',
    desc: 'One-click arrival for a deposit to an expired address (POST /sapi/v1/capital/deposit/credit-apply)',
    opts: [{ f: '--deposit-id <id>', n: 'depositId', k: 'int', d: 'deposit record id' }, { f: '--tx-id <id>', n: 'txId', d: 'deposit tx id' }, { f: '--sub-account-id <id>', n: 'subAccountId', d: 'cloud sub-account id' }, { f: '--sub-user-id <id>', n: 'subUserId', k: 'int', d: 'sub user id' }, O.recv],
    check: (p) => needOne(p, 'depositId', 'txId'),
    endpoint: 'POST /sapi/v1/capital/deposit/credit-apply',
    action: 'wallet.depositCreditApply',
    run: (p) => wallet().depositCreditApply(p as never),
  });
  write(g, {
    name: 'withdraw',
    desc: 'Withdraw (POST /sapi/v1/capital/withdraw/apply)',
    opts: [
      coinReq,
      { f: '--address <address>', req: true, d: 'destination address' },
      { f: '--amount <amount>', k: 'dec', req: true, d: 'amount' },
      network,
      { f: '--address-tag <tag>', n: 'addressTag', d: 'memo / tag' },
      { f: '--withdraw-order-id <id>', n: 'withdrawOrderId', d: 'your id for this withdrawal' },
      { f: '--fee-to-recipient', n: 'transactionFeeFlag', k: 'flag', d: 'internal transfer: fee paid by recipient' },
      { f: '--name <name>', d: 'address description' },
      { f: '--wallet-type <n>', n: 'walletType', k: 'choice', c: ['0', '1'], d: '0 spot, 1 funding' },
      O.recv,
    ],
    check: (p) => needNetwork(p),
    endpoint: 'POST /sapi/v1/capital/withdraw/apply',
    action: 'wallet.withdraw',
    note: (p) => withdrawNote(p),
    run: (p) => wallet().withdraw({ ...(p as Record<string, unknown>), walletType: num(p, 'walletType') as 0 | 1 | undefined } as never),
  });
  read(g, {
    name: 'withdrawals',
    desc: 'Withdraw history (GET /sapi/v1/capital/withdraw/history)',
    opts: [coin, { f: '--withdraw-order-id <id>', n: 'withdrawOrderId', d: 'your withdrawal id' }, { f: '--status <n>', k: 'int', d: '0 email sent, 2 awaiting approval, 3 rejected, 4 processing, 6 completed' }, { f: '--offset <n>', k: 'int', d: 'offset' }, O.limit, { f: '--ids <list>', n: 'idList', k: 'csv', d: 'withdrawal ids' }, O.start, O.end, O.recv],
    run: (p) => wallet().withdrawHistory(p as never),
  });
  read(g, { name: 'withdraw-addresses', desc: 'Withdraw address whitelist (GET /sapi/v1/capital/withdraw/address/list)', run: () => wallet().withdrawAddressList() });
  read(g, { name: 'withdraw-quota', desc: 'Withdraw quota (GET /sapi/v1/capital/withdraw/quota)', run: () => wallet().withdrawQuota() });

  write(g, {
    name: 'transfer',
    desc: 'Universal transfer between own wallets (POST /sapi/v1/asset/transfer)',
    opts: [
      { f: '--type <type>', k: 'enum', c: UNIVERSAL_TRANSFER_TYPES, req: true, d: 'transfer type' },
      { f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset' },
      { f: '--amount <amount>', k: 'dec', req: true, d: 'amount' },
      { f: '--from-symbol <symbol>', n: 'fromSymbol', k: 'sym', d: 'isolated margin symbol (ISOLATEDMARGIN_*)' },
      { f: '--to-symbol <symbol>', n: 'toSymbol', k: 'sym', d: 'isolated margin symbol (*_ISOLATEDMARGIN)' },
      O.recv,
    ],
    endpoint: 'POST /sapi/v1/asset/transfer',
    action: 'wallet.transfer',
    note: (p) => `moves ${p.amount} ${p.asset} (${p.type})`,
    run: (p) => wallet().universalTransfer(p as never),
  });
  read(g, {
    name: 'transfers',
    desc: 'Universal transfer history (GET /sapi/v1/asset/transfer)',
    opts: [{ f: '--type <type>', k: 'enum', c: UNIVERSAL_TRANSFER_TYPES, req: true, d: 'transfer type' }, O.start, O.end, page('current'), size('size'), { f: '--from-symbol <symbol>', n: 'fromSymbol', k: 'sym', d: 'isolated symbol' }, { f: '--to-symbol <symbol>', n: 'toSymbol', k: 'sym', d: 'isolated symbol' }, O.recv],
    run: (p) => wallet().universalTransferHistory(p as never),
  });
  read(g, { name: 'funding', desc: 'Funding wallet (POST /sapi/v1/asset/get-funding-asset)', opts: [asset, { f: '--btc-valuation', n: 'needBtcValuation', k: 'flag', d: 'include BTC valuation' }, O.recv], run: (p) => wallet().fundingWallet(p as never) });
  read(g, { name: 'assets', desc: 'Spot assets with a balance (POST /sapi/v3/asset/getUserAsset)', opts: [asset, { f: '--btc-valuation', n: 'needBtcValuation', k: 'flag', d: 'include BTC valuation' }, O.recv], run: (p) => wallet().userAsset(p as never) });
  read(g, { name: 'balances', desc: 'Balance per wallet type (GET /sapi/v1/asset/wallet/balance)', opts: [{ f: '--quote <asset>', n: 'quoteAsset', k: 'sym', d: 'valuation asset (default USDT)' }, { f: '--detail', n: 'needBalanceDetail', k: 'flag', d: 'per-asset detail' }, O.recv], run: (p) => wallet().walletBalance(p as never) });
  read(g, { name: 'asset-detail', desc: 'Deposit/withdraw status and fees per asset (GET /sapi/v1/asset/assetDetail)', opts: [asset, O.recv], run: (p) => wallet().assetDetail(p as never) });
  read(g, { name: 'trade-fee', desc: 'Spot trade fee per symbol (GET /sapi/v1/asset/tradeFee)', opts: [O.symbol, O.recv], run: (p) => wallet().tradeFee(p as never) });
  read(g, { name: 'dividends', desc: 'Asset dividend records (GET /sapi/v1/asset/assetDividend)', opts: [asset, O.start, O.end, O.limit, O.recv], run: (p) => wallet().assetDividend(p as never) });
  const acctType: P = { f: '--account-type <type>', n: 'accountType', k: 'enum', c: ['SPOT', 'MARGIN'], d: 'SPOT (default) or MARGIN' };
  read(g, { name: 'dust-assets', desc: 'Assets convertible to BNB (POST /sapi/v1/asset/dust-btc)', opts: [acctType, O.recv], run: (p) => wallet().dustAssets(p as never) });
  write(g, {
    name: 'dust-transfer <assets>',
    desc: 'Convert small balances to BNB (POST /sapi/v1/asset/dust)',
    pos: ['_assets'],
    opts: [acctType, O.recv],
    check: (p) => {
      p.asset = String(p._assets).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean).join(',');
      if (!p.asset) throw new ActionableError('pass a comma-separated asset list, e.g. ADA,DOGE');
    },
    endpoint: 'POST /sapi/v1/asset/dust',
    action: 'wallet.dustTransfer',
    run: ({ _assets, ...p }) => wallet().dustTransfer(p as never),
  });
  read(g, { name: 'dust-log', desc: 'Dust conversion log (GET /sapi/v1/asset/dribblet)', opts: [acctType, O.start, O.end, O.recv], run: (p) => wallet().dustLog(p as never) });
  read(g, {
    name: 'dust-convertible',
    desc: 'Dust assets convertible to a target asset (POST /sapi/v1/asset/dust-convert/query-convertible-assets)',
    opts: [{ f: '--target <asset>', n: 'targetAsset', k: 'sym', req: true, d: 'target asset' }, acctType, { f: '--quota-price <price>', n: 'dustQuotaAssetToTargetAssetPrice', k: 'dec', d: 'quota asset → target price' }, O.recv],
    run: (p) => wallet().dustConvertibleAssets(p as never),
  });
  write(g, {
    name: 'dust-convert',
    desc: 'Convert dust to a target asset (POST /sapi/v1/asset/dust-convert/convert)',
    opts: [{ f: '-a, --asset <assets>', k: 'csv', req: true, d: 'assets to convert, comma-separated' }, { f: '--target <asset>', n: 'targetAsset', k: 'sym', d: 'target asset' }, acctType, { f: '--client-id <id>', n: 'clientId', d: 'unique request id' }, { f: '--third-party-client-id <id>', n: 'thirdPartyClientId', d: 'third-party id' }, { f: '--quota-price <price>', n: 'dustQuotaAssetToTargetAssetPrice', k: 'dec', d: 'quota asset → target price' }, O.recv],
    endpoint: 'POST /sapi/v1/asset/dust-convert/convert',
    action: 'wallet.dustConvert',
    run: (p) => wallet().dustConvert(p as never),
  });
  write(g, {
    name: 'bnb-burn',
    desc: 'Use BNB for spot fees / margin interest (POST /sapi/v1/bnbBurn)',
    opts: [{ f: '--spot <bool>', n: 'spotBNBBurn', k: 'bool', d: 'BNB for spot trading fees' }, { f: '--interest <bool>', n: 'interestBNBBurn', k: 'bool', d: 'BNB for margin interest' }, O.recv],
    check: (p) => needOne(p, 'spotBNBBurn', 'interestBNBBurn'),
    endpoint: 'POST /sapi/v1/bnbBurn',
    action: 'wallet.bnbBurn',
    run: (p) => wallet().bnbBurn(p as never),
  });
  read(g, {
    name: 'delegation-history',
    desc: 'Delegation history, master account (GET /sapi/v1/asset/custody/transfer-history)',
    opts: [email, { ...O.start, req: true }, { ...O.end, req: true }, { f: '--type <type>', k: 'enum', c: ['DELEGATE', 'UNDELEGATE'], d: 'type' }, asset, page('current'), size('size'), O.recv],
    run: (p) => wallet().delegationHistory(p as never),
  });
  read(g, { name: 'delist-schedule', desc: 'Spot delist schedule (GET /sapi/v1/spot/delist-schedule; API key)', opts: [O.recv], run: (p) => wallet('key').delistSchedule(p) });
  read(g, { name: 'open-symbols', desc: 'Upcoming spot listings (GET /sapi/v1/spot/open-symbol-list; API key)', run: () => wallet('key').openSymbolList() });
  read(g, { name: 'asset-tags', desc: 'Spot asset tags (GET /sapi/v1/spot/asset/tags; API key)', opts: [{ f: '--tag <tags>', d: 'comma-separated tags (OR)' }], run: (p) => wallet('key').assetTags(p as never) });

  read(g, { name: 'account-info', desc: 'VIP level and enabled products (GET /sapi/v1/account/info)', opts: [O.recv], run: (p) => wallet().accountInfo(p) });
  read(g, { name: 'account-status', desc: 'Account status (GET /sapi/v1/account/status)', opts: [O.recv], run: (p) => wallet().accountStatus(p) });
  read(g, { name: 'api-trading-status', desc: 'API trading status (GET /sapi/v1/account/apiTradingStatus)', opts: [O.recv], run: (p) => wallet().apiTradingStatus(p) });
  read(g, { name: 'api-permissions', desc: 'API key permissions (GET /sapi/v1/account/apiRestrictions)', opts: [O.recv], run: (p) => wallet().apiRestrictions(p) });
  read(g, {
    name: 'snapshot',
    desc: 'Daily account snapshot (GET /sapi/v1/accountSnapshot; weight 2400)',
    opts: [{ f: '--type <type>', k: 'enum', c: SNAPSHOT_TYPES, req: true, d: 'account type' }, O.start, O.end, O.limit, O.recv],
    run: (p) => wallet().accountSnapshot(p as never),
  });
  write(g, {
    name: 'fast-withdraw <state>',
    desc: 'Enable/disable fast withdraw (POST /sapi/v1/account/{enable,disable}FastWithdrawSwitch)',
    pos: ['_state'],
    opts: [O.recv],
    check: (p) => {
      if (p._state !== 'on' && p._state !== 'off') throw new ActionableError('state must be on or off');
    },
    endpoint: (p) => `POST /sapi/v1/account/${p._state === 'on' ? 'enable' : 'disable'}FastWithdrawSwitch`,
    action: 'wallet.fastWithdraw',
    run: ({ _state, ...p }) => (_state === 'on' ? wallet().enableFastWithdraw(p) : wallet().disableFastWithdraw(p)),
  });
  read(g, { name: 'address-verifications', desc: 'Verified withdrawal addresses (GET /sapi/v1/addressVerify/list)', opts: [O.recv], run: (p) => wallet().addressVerificationList(p) });

  registerTravelRuleCommands(g);
}

const questionnaire: P = { f: '--questionnaire <json>', req: true, d: 'questionnaire answers as a JSON string (entity-specific schema)' };
const trStatus: P = { f: '--status <n>', n: 'travelRuleStatus', k: 'choice', c: ['0', '1', '2'], d: '0 completed, 1 pending, 2 failed' };

/** Validates a JSON-string parameter and keeps it as the compact string the API expects. */
function jsonString(p: Record<string, unknown>, name: string): void {
  if (p[name] === undefined) return;
  try {
    p[name] = JSON.stringify(JSON.parse(String(p[name])));
  } catch {
    throw new ActionableError(`--${name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())} must be valid JSON`);
  }
}

function registerTravelRuleCommands(wallet0: Command): void {
  const g = wallet0.command('travel-rule').description('Travel-rule withdrawals/deposits for local entities that require them (signed, prod only)');
  read(g, { name: 'requirements', desc: 'Questionnaire your entity requires (GET /sapi/v1/localentity/questionnaire-requirements)', opts: [O.recv], run: (p) => wallet().travelRuleQuestionnaireRequirements(p) });
  read(g, { name: 'countries', desc: 'Country list (GET /sapi/v1/localentity/country/list)', opts: [O.recv], run: (p) => wallet().travelRuleCountryList(p) });
  read(g, { name: 'regions <countryCode>', desc: 'Regions of a country (GET /sapi/v1/localentity/region/list)', pos: ['countryCode'], opts: [O.recv], run: (p) => wallet().travelRuleRegionList({ ...p, countryCode: String(p.countryCode).toUpperCase() } as never) });
  read(g, { name: 'vasps', desc: 'VASP list (GET /sapi/v1/localentity/vasp)', opts: [O.recv], run: (p) => wallet().travelRuleVaspList(p) });
  write(g, {
    name: 'withdraw',
    desc: 'Withdraw with a travel-rule questionnaire (POST /sapi/v1/localentity/withdraw/apply)',
    opts: [
      coinReq,
      { f: '--address <address>', req: true, d: 'destination address' },
      { f: '--amount <amount>', k: 'dec', req: true, d: 'amount' },
      questionnaire,
      network,
      { f: '--address-tag <tag>', n: 'addressTag', d: 'memo / tag' },
      { f: '--withdraw-order-id <id>', n: 'withdrawOrderId', d: 'your id for this withdrawal' },
      { f: '--fee-to-recipient', n: 'transactionFeeFlag', k: 'flag', d: 'internal transfer: fee paid by recipient' },
      { f: '--name <name>', d: 'address description' },
      { f: '--wallet-type <n>', n: 'walletType', k: 'choice', c: ['0', '1'], d: '0 spot, 1 funding' },
      O.recv,
    ],
    check: (p) => {
      needNetwork(p);
      jsonString(p, 'questionnaire');
    },
    endpoint: 'POST /sapi/v1/localentity/withdraw/apply',
    action: 'wallet.travelRule.withdraw',
    note: (p) => withdrawNote(p),
    run: (p) => wallet().travelRuleWithdraw({ ...(p as Record<string, unknown>), walletType: num(p, 'walletType') } as never),
  });
  const histOpts: P[] = [
    { f: '--tr-id <list>', n: 'trId', k: 'csv', d: 'travel-rule record ids (comma-separated)' },
    { f: '--tx-id <list>', n: 'txId', k: 'csv', d: 'transaction ids (comma-separated)' },
    network,
    coin,
    trStatus,
    { f: '--offset <n>', k: 'int', d: 'offset' },
    O.limit,
    O.start,
    O.end,
  ];
  read(g, {
    name: 'withdrawals',
    desc: 'Travel-rule withdraw history (GET /sapi/v1/localentity/withdraw/history; --v2 → /sapi/v2/localentity/withdraw/history)',
    opts: [...histOpts, { f: '--withdraw-order-id <id>', n: 'withdrawOrderId', d: 'your withdrawal id' }, { f: '--v2', n: '_v2', k: 'flag', d: 'use the v2 endpoint' }, O.recv],
    run: ({ _v2, ...p }) => {
      const q = { ...p, travelRuleStatus: num(p, 'travelRuleStatus') } as never;
      return _v2 ? wallet().travelRuleWithdrawHistoryV2(q) : wallet().travelRuleWithdrawHistory(q);
    },
  });
  read(g, {
    name: 'deposits',
    desc: 'Travel-rule deposit history (GET /sapi/v1/localentity/deposit/history)',
    opts: [...histOpts, { f: '--tran-id <list>', n: 'tranId', k: 'csv', d: 'wallet tran ids (comma-separated)' }, { f: '--pending-questionnaire', n: 'pendingQuestionnaire', k: 'flag', d: 'only deposits waiting for a questionnaire' }],
    run: (p) => wallet().travelRuleDepositHistory({ ...p, travelRuleStatus: num(p, 'travelRuleStatus') } as never),
  });
  read(g, {
    name: 'deposits-v2',
    desc: 'Travel-rule deposit history v2 (GET /sapi/v2/localentity/deposit/history)',
    opts: [
      { f: '--deposit-id <list>', n: 'depositId', k: 'csv', d: 'deposit ids (comma-separated)' },
      { f: '--tx-id <list>', n: 'txId', k: 'csv', d: 'transaction ids (comma-separated)' },
      network,
      coin,
      { f: '--with-questionnaire', n: 'retrieveQuestionnaire', k: 'flag', d: 'include the questionnaire' },
      O.start,
      O.end,
      { f: '--offset <n>', k: 'int', d: 'offset' },
      O.limit,
    ],
    run: (p) => wallet().travelRuleDepositHistoryV2(p as never),
  });
  write(g, {
    name: 'deposit-questionnaire',
    desc: 'Answer the questionnaire of a deposit by tranId (PUT /sapi/v1/localentity/deposit/provide-info)',
    opts: [{ f: '--tran-id <id>', n: 'tranId', k: 'int', req: true, d: 'wallet tran id' }, questionnaire],
    check: (p) => jsonString(p, 'questionnaire'),
    endpoint: 'PUT /sapi/v1/localentity/deposit/provide-info',
    action: 'wallet.travelRule.depositQuestionnaire',
    run: (p) => wallet().travelRuleSubmitDepositQuestionnaire(p as never),
  });
  write(g, {
    name: 'deposit-questionnaire-v2',
    desc: 'Answer the questionnaire of a deposit by depositId (PUT /sapi/v2/localentity/deposit/provide-info)',
    opts: [{ f: '--deposit-id <id>', n: 'depositId', k: 'int', req: true, d: 'wallet deposit id' }, questionnaire],
    check: (p) => jsonString(p, 'questionnaire'),
    endpoint: 'PUT /sapi/v2/localentity/deposit/provide-info',
    action: 'wallet.travelRule.depositQuestionnaireV2',
    run: (p) => wallet().travelRuleSubmitDepositQuestionnaireV2(p as never),
  });
  write(g, {
    name: 'broker-withdraw',
    desc: 'Broker withdraw on behalf of a user (POST /sapi/v1/localentity/broker/withdraw/apply)',
    opts: [
      { f: '--address <address>', req: true, d: 'destination address' },
      coinReq,
      { f: '--amount <amount>', k: 'dec', req: true, d: 'amount' },
      { f: '--withdraw-order-id <id>', n: 'withdrawOrderId', req: true, d: 'your withdrawal id' },
      questionnaire,
      { f: '--originator-pii <json>', n: 'originatorPii', req: true, d: 'originator PII as a JSON string (StandardPii)' },
      { f: '--address-tag <tag>', n: 'addressTag', d: 'memo / tag' },
      network,
      { f: '--address-name <name>', n: 'addressName', d: 'address description' },
      { f: '--fee-to-recipient', n: 'transactionFeeFlag', k: 'flag', d: 'internal transfer: fee paid by recipient' },
      { f: '--wallet-type <n>', n: 'walletType', k: 'choice', c: ['0', '1'], d: '0 spot, 1 funding' },
    ],
    check: (p) => {
      needNetwork(p);
      jsonString(p, 'questionnaire');
      jsonString(p, 'originatorPii');
    },
    endpoint: 'POST /sapi/v1/localentity/broker/withdraw/apply',
    action: 'wallet.travelRule.brokerWithdraw',
    note: (p) => withdrawNote(p),
    run: (p) => wallet().travelRuleBrokerWithdraw({ ...(p as Record<string, unknown>), walletType: num(p, 'walletType') } as never),
  });
  write(g, {
    name: 'broker-deposit-questionnaire',
    desc: 'Broker: answer a deposit questionnaire for a user (PUT /sapi/v1/localentity/broker/deposit/provide-info)',
    opts: [
      { f: '--sub-account-id <id>', n: 'subAccountId', req: true, d: 'external user id' },
      { f: '--deposit-id <id>', n: 'depositId', k: 'int', req: true, d: 'wallet deposit id' },
      questionnaire,
      { f: '--beneficiary-pii <json>', n: 'beneficiaryPii', req: true, d: 'beneficiary PII as a JSON string (StandardPii)' },
      network,
      coin,
      { f: '--amount <amount>', k: 'dec', d: 'amount' },
      { f: '--address <address>', d: 'deposit address' },
      { f: '--address-tag <tag>', n: 'addressTag', d: 'memo / tag' },
    ],
    check: (p) => {
      jsonString(p, 'questionnaire');
      jsonString(p, 'beneficiaryPii');
    },
    endpoint: 'PUT /sapi/v1/localentity/broker/deposit/provide-info',
    action: 'wallet.travelRule.brokerDepositQuestionnaire',
    run: (p) => wallet().travelRuleBrokerSubmitDepositQuestionnaire(p as never),
  });
}

export function registerSubAccountCommands(root: Command): void {
  const g = root.command('subaccount').description('Sub-accounts: list, balances, transfers, futures enablement (signed, prod only)');

  read(g, { name: 'list', desc: 'Sub-accounts (GET /sapi/v1/sub-account/list)', opts: [emailOpt, { f: '--frozen <bool>', n: 'isFreeze', k: 'bool', d: 'frozen filter' }, page(), size(), O.recv], run: (p) => sub().list(p as never) });
  write(g, { name: 'create <name>', desc: 'Create a virtual sub-account (POST /sapi/v1/sub-account/virtualSubAccount)', pos: ['subAccountString'], opts: [O.recv], endpoint: 'POST /sapi/v1/sub-account/virtualSubAccount', action: 'subaccount.create', run: (p) => sub().createVirtual(p as never) });
  read(g, { name: 'status', desc: 'Margin/futures status per sub (GET /sapi/v1/sub-account/status)', opts: [emailOpt, O.recv], run: (p) => sub().status(p as never) });
  write(g, { name: 'enable-futures', desc: 'Enable futures for a sub-account (POST /sapi/v1/sub-account/futures/enable)', opts: [email, O.recv], endpoint: 'POST /sapi/v1/sub-account/futures/enable', action: 'subaccount.enableFutures', run: (p) => sub().enableFutures(p as never) });
  read(g, { name: 'stats', desc: 'Transaction statistics (GET /sapi/v1/sub-account/transaction-statistics)', opts: [emailOpt, O.recv], run: (p) => sub().transactionStatistics(p as never) });

  read(g, {
    name: 'assets',
    desc: 'Sub-account spot assets (GET /sapi/v3/sub-account/assets; --v4 → /sapi/v4/sub-account/assets)',
    opts: [email, { f: '--v4', n: '_v4', k: 'flag', d: 'use v4' }, O.recv],
    run: ({ _v4, ...p }) => (_v4 ? sub().assetsV4(p as never) : sub().assets(p as never)),
  });
  read(g, { name: 'spot-summary', desc: 'Spot asset summary of all subs (GET /sapi/v1/sub-account/spotSummary)', opts: [emailOpt, page(), size('size'), O.recv], run: (p) => sub().spotSummary(p as never) });
  read(g, {
    name: 'futures-account',
    desc: 'Sub-account futures account (GET /sapi/v2/sub-account/futures/account; --v1 → /sapi/v1/sub-account/futures/account, USDⓈ-M only)',
    opts: [email, futuresType, v1, O.recv],
    run: ({ _v1, futuresType: ft, ...p }) => (_v1 ? sub().futuresAccountV1(p as never) : sub().futuresAccount({ ...p, futuresType: Number(ft) as 1 | 2 } as never)),
  });
  read(g, {
    name: 'futures-summary',
    desc: 'Futures summary of all subs (GET /sapi/v2/sub-account/futures/accountSummary; --v1 → /sapi/v1/sub-account/futures/accountSummary, USDⓈ-M only)',
    opts: [futuresType, page(), size(), v1, O.recv],
    check: (p) => {
      if (p._v1) need(p, 'page', 'limit');
    },
    run: ({ _v1, futuresType: ft, ...p }) => (_v1 ? sub().futuresAccountSummaryV1(p as never) : sub().futuresAccountSummary({ ...p, futuresType: Number(ft) as 1 | 2 } as never)),
  });
  read(g, {
    name: 'futures-positions',
    desc: 'Sub-account futures positions (GET /sapi/v2/sub-account/futures/positionRisk; --v1 → /sapi/v1/sub-account/futures/positionRisk, USDⓈ-M only)',
    opts: [email, futuresType, v1, O.recv],
    run: ({ _v1, futuresType: ft, ...p }) => (_v1 ? sub().futuresPositionRiskV1(p as never) : sub().futuresPositionRisk({ ...p, futuresType: Number(ft) as 1 | 2 } as never)),
  });
  read(g, { name: 'deposit-address', desc: 'Sub-account deposit address (GET /sapi/v1/capital/deposit/subAddress)', opts: [email, coinReq, network, { f: '--amount <amount>', k: 'dec', d: 'amount' }, O.recv], run: (p) => sub().depositAddress(p as never) });
  read(g, {
    name: 'deposits',
    desc: 'Sub-account deposit history (GET /sapi/v1/capital/deposit/subHisrec)',
    opts: [email, coin, { f: '--status <n>', k: 'int', d: 'deposit status' }, O.start, O.end, O.limit, { f: '--offset <n>', k: 'int', d: 'offset' }, { f: '--tx-id <id>', n: 'txId', d: 'tx id' }, { f: '--include-source', n: 'includeSource', k: 'flag', d: 'include sourceAddress' }, O.recv],
    run: (p) => sub().depositHistory(p as never),
  });

  const amount: P = { f: '--amount <amount>', k: 'dec', req: true, d: 'amount' };
  const assetReq: P = { f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset' };
  write(g, {
    name: 'transfer',
    desc: 'Universal transfer master ↔ sub / sub ↔ sub (POST /sapi/v1/sub-account/universalTransfer)',
    opts: [
      { f: '--from-email <email>', n: 'fromEmail', d: 'source sub email (omit = master)' },
      { f: '--to-email <email>', n: 'toEmail', d: 'destination sub email (omit = master)' },
      { f: '--from-type <type>', n: 'fromAccountType', k: 'enum', c: SUB_ACCOUNT_TYPES, req: true, d: 'source account type' },
      { f: '--to-type <type>', n: 'toAccountType', k: 'enum', c: SUB_ACCOUNT_TYPES, req: true, d: 'destination account type' },
      assetReq,
      amount,
      { f: '--client-tran-id <id>', n: 'clientTranId', d: 'unique client transfer id' },
      { f: '--symbol <symbol>', k: 'sym', d: 'isolated margin symbol' },
      O.recv,
    ],
    endpoint: 'POST /sapi/v1/sub-account/universalTransfer',
    action: 'subaccount.transfer',
    note: (p) => `moves ${p.amount} ${p.asset} ${p.fromEmail ?? 'master'}/${p.fromAccountType} → ${p.toEmail ?? 'master'}/${p.toAccountType}`,
    run: (p) => sub().universalTransfer(p as never),
  });
  read(g, {
    name: 'transfers',
    desc: 'Universal transfer history (GET /sapi/v1/sub-account/universalTransfer)',
    opts: [{ f: '--from-email <email>', n: 'fromEmail', d: 'source email' }, { f: '--to-email <email>', n: 'toEmail', d: 'destination email' }, { f: '--client-tran-id <id>', n: 'clientTranId', d: 'client transfer id' }, O.start, O.end, page(), size(), O.recv],
    run: (p) => sub().universalTransferHistory(p as never),
  });
  write(g, {
    name: 'futures-transfer',
    desc: "Move funds between a sub's spot and futures wallets (POST /sapi/v1/sub-account/futures/transfer)",
    opts: [email, assetReq, amount, { f: '--type <n>', k: 'choice', c: ['1', '2', '3', '4'], req: true, d: '1 spot→UM, 2 UM→spot, 3 spot→CM, 4 CM→spot' }, O.recv],
    endpoint: 'POST /sapi/v1/sub-account/futures/transfer',
    action: 'subaccount.futuresTransfer',
    run: (p) => sub().futuresTransfer({ ...(p as Record<string, unknown>), type: num(p, 'type') as 1 | 2 | 3 | 4 } as never),
  });
  write(g, {
    name: 'futures-internal-transfer',
    desc: 'Futures wallet → another account’s futures wallet (POST /sapi/v1/sub-account/futures/internalTransfer)',
    opts: [{ f: '--from-email <email>', n: 'fromEmail', req: true, d: 'sender email' }, { f: '--to-email <email>', n: 'toEmail', req: true, d: 'recipient email' }, futuresType, assetReq, amount, O.recv],
    endpoint: 'POST /sapi/v1/sub-account/futures/internalTransfer',
    action: 'subaccount.futuresInternalTransfer',
    run: (p) => sub().futuresInternalTransfer({ ...(p as Record<string, unknown>), futuresType: num(p, 'futuresType') as 1 | 2 } as never),
  });
  read(g, {
    name: 'futures-internal-transfers',
    desc: 'Futures internal transfer history (GET /sapi/v1/sub-account/futures/internalTransfer)',
    opts: [email, futuresType, O.start, O.end, page(), size(), O.recv],
    run: (p) => sub().futuresInternalTransferHistory({ ...(p as Record<string, unknown>), futuresType: num(p, 'futuresType') as 1 | 2 } as never),
  });
  read(g, {
    name: 'spot-transfers',
    desc: 'Spot transfer history between subs (GET /sapi/v1/sub-account/sub/transfer/history)',
    opts: [{ f: '--from-email <email>', n: 'fromEmail', d: 'source email' }, { f: '--to-email <email>', n: 'toEmail', d: 'destination email' }, O.start, O.end, page(), size(), O.recv],
    run: (p) => sub().spotTransferHistory(p as never),
  });
  write(g, { name: 'to-master', desc: 'Sub-account key: transfer to master (POST /sapi/v1/sub-account/transfer/subToMaster)', opts: [assetReq, amount, O.recv], endpoint: 'POST /sapi/v1/sub-account/transfer/subToMaster', action: 'subaccount.toMaster', run: (p) => sub().transferToMaster(p as never) });
  write(g, {
    name: 'to-sub',
    desc: 'Sub-account key: transfer to a sibling sub (POST /sapi/v1/sub-account/transfer/subToSub)',
    opts: [{ f: '--to-email <email>', n: 'toEmail', req: true, d: 'recipient sub email' }, assetReq, amount, O.recv],
    endpoint: 'POST /sapi/v1/sub-account/transfer/subToSub',
    action: 'subaccount.toSub',
    run: (p) => sub().transferToSub(p as never),
  });
  read(g, {
    name: 'my-transfers',
    desc: 'Sub-account key: own transfer history (GET /sapi/v1/sub-account/transfer/subUserHistory)',
    opts: [asset, { f: '--type <n>', k: 'choice', c: ['1', '2'], d: '1 in, 2 out' }, O.start, O.end, O.limit, { f: '--include-failed', n: 'returnFailHistory', k: 'flag', d: 'include failed transfers' }, O.recv],
    run: (p) => sub().subTransferHistory({ ...(p as Record<string, unknown>), type: num(p, 'type') as 1 | 2 | undefined } as never),
  });
  write(g, {
    name: 'move-position',
    desc: 'Move UM/OPTION positions between sub-accounts (POST /sapi/v1/sub-account/futures/move-position)',
    opts: [
      { f: '--from-email <email>', n: 'fromUserEmail', req: true, d: 'source email' },
      { f: '--to-email <email>', n: 'toUserEmail', req: true, d: 'destination email' },
      { f: '--product-type <type>', n: 'productType', k: 'enum', c: ['UM', 'OPTION'], def: 'UM', d: 'product' },
      { f: '--positions <json>', n: '_positions', k: 'json', req: true, d: 'JSON array of {symbol, quantity, positionSide} (max 10), e.g. [{"symbol":"BTCUSDT","quantity":"0.01","positionSide":"BOTH"}]' },
      O.recv,
    ],
    check: (p) => {
      const args = checkMovePositions(p._positions);
      // Preview the exact native fields (orderArgs[i].symbol / .quantity / .positionSide).
      Object.assign(p, movePositionParams({ ...(p as unknown as MovePositionParams), orderArgs: args }));
      p._args = args;
    },
    endpoint: 'POST /sapi/v1/sub-account/futures/move-position',
    action: 'subaccount.movePosition',
    run: (p) => sub().movePosition({ fromUserEmail: p.fromUserEmail, toUserEmail: p.toUserEmail, productType: p.productType, orderArgs: p._args, recvWindow: p.recvWindow } as MovePositionParams),
  });
  write(g, { name: 'enable-options', desc: 'Enable European options for a sub-account (POST /sapi/v1/sub-account/eoptions/enable)', opts: [email, O.recv], endpoint: 'POST /sapi/v1/sub-account/eoptions/enable', action: 'subaccount.enableOptions', run: (p) => sub().enableOptions(p as never) });
  read(g, { name: 'margin-account', desc: "Sub-account's margin account (GET /sapi/v1/sub-account/margin/account)", opts: [email, O.recv], run: (p) => sub().marginAccount(p as never) });
  read(g, { name: 'margin-summary', desc: 'Margin summary of all subs (GET /sapi/v1/sub-account/margin/accountSummary)', opts: [O.recv], run: (p) => sub().marginAccountSummary(p) });
  write(g, {
    name: 'margin-transfer',
    desc: "Move funds between a sub's spot and margin wallets (POST /sapi/v1/sub-account/margin/transfer)",
    opts: [email, assetReq, amount, { f: '--type <n>', k: 'choice', c: ['1', '2'], req: true, d: '1 spot→margin, 2 margin→spot' }, O.recv],
    endpoint: 'POST /sapi/v1/sub-account/margin/transfer',
    action: 'subaccount.marginTransfer',
    run: (p) => sub().marginTransfer({ ...(p as Record<string, unknown>), type: num(p, 'type') as 1 | 2 } as never),
  });

  registerSubAccountApiKeyCommands(g);
  registerManagedSubAccountCommands(g);

  read(g, {
    name: 'move-position-history',
    desc: 'Move position history (GET /sapi/v1/sub-account/futures/move-position)',
    opts: [O.symbolReq, { f: '--page <n>', k: 'int', def: '1', d: 'page' }, { f: '--rows <n>', k: 'int', def: '100', d: 'rows (max 100)' }, { f: '--product-type <type>', n: 'productType', k: 'enum', c: ['UM', 'OPTION'], d: 'product' }, O.start, O.end, O.recv],
    check: (p) => need(p, 'page', 'rows'),
    run: (p) => sub().movePositionHistory(p as never),
  });
}

/** Validates `--positions` for move-position (1–10 entries of {symbol, quantity, positionSide}). Exported for tests. */
export function checkMovePositions(raw: unknown): MovePositionParams['orderArgs'] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) throw new ActionableError('--positions must be a JSON array of 1–10 entries');
  return raw.map((e, i) => {
    const o = e as Record<string, unknown>;
    if (!o || typeof o !== 'object' || !o.symbol || o.quantity === undefined) throw new ActionableError(`--positions[${i}] needs symbol and quantity`);
    const positionSide = String(o.positionSide ?? 'BOTH').toUpperCase();
    if (!['BOTH', 'LONG', 'SHORT'].includes(positionSide)) throw new ActionableError(`--positions[${i}].positionSide must be BOTH, LONG or SHORT`);
    return { symbol: String(o.symbol).toUpperCase(), quantity: parseDecimal(String(o.quantity), `positions[${i}].quantity`), positionSide: positionSide as 'BOTH' | 'LONG' | 'SHORT' };
  });
}

const perm = (flag: string, n: string, d: string): P => ({ f: `--${flag} <bool>`, n, k: 'bool', d });
const PERMISSIONS: P[] = [
  perm('can-trade', 'canTrade', 'spot & margin trading'),
  perm('can-margin-loan-repay', 'canMarginLoanRepay', 'margin borrow/repay'),
  perm('can-futures-trade', 'canFuturesTrade', 'futures trading'),
  perm('can-universal-transfer', 'canUniversalTransfer', 'universal transfer'),
  perm('can-vanilla-options', 'canVanillaOptions', 'vanilla options'),
  perm('can-fix-api-trading', 'canFixApiTrading', 'FIX API trading (Ed25519 keys only)'),
  perm('can-fix-api-reading', 'canFixApiReading', 'FIX API reading (Ed25519 keys only)'),
];
const subKey: P = { f: '-k, --sub-api-key <key>', n: 'subAccountApiKey', req: true, d: 'the sub-account API key' };

function registerSubAccountApiKeyCommands(parent: Command): void {
  const g = parent.command('api-key').description('Sub-account API keys: list, create, delete, permissions, IP restriction (master key)');
  read(g, {
    name: 'list',
    desc: 'Sub-account API keys (GET /sapi/v1/sub-account/subAccountApi)',
    opts: [email, { ...subKey, req: false, d: 'exact API key' }, { f: '--page <n>', k: 'int', d: 'page (default 1)' }, { f: '--size <n>', k: 'int', d: 'page size (default 30, max 100)' }, O.recv],
    run: (p) => sub().apiKeys(p as never),
  });
  write(g, {
    name: 'create',
    desc: 'Create a sub-account API key (POST /sapi/v2/sub-account/subAccountApi; --v1 → /sapi/v1/sub-account/subAccountApi)',
    opts: [
      email,
      { f: '--name <name>', n: 'apiName', req: true, d: 'API key name' },
      { f: '--ip-status <n>', n: 'status', k: 'choice', c: ['1', '2', '3'], req: true, d: '1 unrestricted, 2 trusted IPs (--ip), 3 third-party (--third-party-name)' },
      ...PERMISSIONS,
      { f: '--ip <list>', n: 'ipAddress', k: 'csv', d: 'trusted IPs, comma-separated (status 2)' },
      { f: '--third-party-name <name>', n: 'thirdPartyName', d: 'third party (status 3)' },
      { f: '--public-key <pem>', n: 'publicKey', d: 'RSA (v2) or Ed25519 public key; omit for HMAC' },
      { f: '--v1', n: '_v1', k: 'flag', d: 'use the v1 endpoint (publicKey in the query string)' },
      O.recv,
    ],
    check: (p) => {
      p.status = Number(p.status);
      if (p.status === 2) need(p, 'ipAddress');
      if (p.status === 3) need(p, 'thirdPartyName');
    },
    endpoint: (p) => (p._v1 ? 'POST /sapi/v1/sub-account/subAccountApi' : 'POST /sapi/v2/sub-account/subAccountApi (publicKey in the body)'),
    action: 'subaccount.apiKey.create',
    run: ({ _v1, ...p }) => (_v1 ? sub().createApiKey(p as never) : sub().createApiKeyV2(p as never)),
  });
  write(g, {
    name: 'delete',
    desc: 'Delete a sub-account API key (DELETE /sapi/v1/sub-account/subAccountApi)',
    opts: [email, subKey, O.recv],
    endpoint: 'DELETE /sapi/v1/sub-account/subAccountApi',
    action: 'subaccount.apiKey.delete',
    run: (p) => sub().deleteApiKey(p as never),
  });
  write(g, {
    name: 'permissions',
    desc: 'Change sub-account API key permissions; omitted flags keep their value (POST /sapi/v1/sub-account/subAccountApiPermission)',
    opts: [email, subKey, ...PERMISSIONS, O.recv],
    check: (p) => needOne(p, ...PERMISSIONS.map((x) => x.n!)),
    endpoint: 'POST /sapi/v1/sub-account/subAccountApiPermission',
    action: 'subaccount.apiKey.permissions',
    run: (p) => sub().modifyApiKeyPermission(p as never),
  });
  read(g, { name: 'ip-list', desc: 'IP restriction of a sub-account API key (GET /sapi/v1/sub-account/subAccountApi/ipRestriction)', opts: [email, subKey, O.recv], run: (p) => sub().apiKeyIpRestriction(p as never) });
  write(g, {
    name: 'ip-add',
    desc: 'Set IP restriction / add trusted IPs (POST /sapi/v2/sub-account/subAccountApi/ipRestriction)',
    opts: [email, subKey, { f: '--ip-status <n>', n: 'status', k: 'choice', c: ['1', '2'], req: true, d: '1 unrestricted, 2 trusted IPs only' }, { f: '--ip <list>', n: 'ipAddress', k: 'csv', d: 'IPs, comma-separated' }, O.recv],
    check: (p) => {
      p.status = Number(p.status);
    },
    endpoint: 'POST /sapi/v2/sub-account/subAccountApi/ipRestriction',
    action: 'subaccount.apiKey.ipAdd',
    run: (p) => sub().addApiKeyIpRestriction(p as never),
  });
  write(g, {
    name: 'ip-delete',
    desc: 'Remove trusted IPs (DELETE /sapi/v1/sub-account/subAccountApi/ipRestriction/ipList)',
    opts: [email, subKey, { f: '--ip <list>', n: 'ipAddress', k: 'csv', req: true, d: 'IPs to remove, comma-separated' }, O.recv],
    endpoint: 'DELETE /sapi/v1/sub-account/subAccountApi/ipRestriction/ipList',
    action: 'subaccount.apiKey.ipDelete',
    run: (p) => sub().deleteApiKeyIpList(p as never),
  });
}

function registerManagedSubAccountCommands(parent: Command): void {
  const g = parent.command('managed').description('Managed sub-accounts (investor / trading-team master accounts)');
  const amount: P = { f: '--amount <amount>', k: 'dec', req: true, d: 'amount' };
  const assetReq: P = { f: '-a, --asset <asset>', k: 'sym', req: true, d: 'asset' };
  read(g, { name: 'list', desc: 'Managed sub-accounts (GET /sapi/v1/managed-subaccount/info)', opts: [emailOpt, page(), size(), O.recv], run: (p) => sub().managedList(p as never) });
  read(g, { name: 'assets', desc: 'Managed sub-account spot assets (GET /sapi/v1/managed-subaccount/asset)', opts: [email, O.recv], run: (p) => sub().managedAssets(p as never) });
  read(g, {
    name: 'futures-assets',
    desc: 'Managed sub-account futures assets (GET /sapi/v1/managed-subaccount/fetch-future-asset)',
    opts: [email, { f: '--account-type <type>', n: 'accountType', k: 'enum', c: ['USDT_FUTURE', 'COIN_FUTURE'], d: 'default USDT_FUTURE' }],
    run: (p) => sub().managedFuturesAssets(p as never),
  });
  read(g, {
    name: 'margin-assets',
    desc: 'Managed sub-account margin assets (GET /sapi/v1/managed-subaccount/marginAsset)',
    opts: [email, { f: '--account-type <type>', n: 'accountType', k: 'enum', c: ['MARGIN', 'ISOLATED_MARGIN'], d: 'default MARGIN' }],
    run: (p) => sub().managedMarginAssets(p as never),
  });
  read(g, {
    name: 'snapshot',
    desc: 'Managed sub-account daily snapshot (GET /sapi/v1/managed-subaccount/accountSnapshot; weight 2400)',
    opts: [email, { f: '--type <type>', k: 'enum', c: SNAPSHOT_TYPES, req: true, d: 'account type' }, O.start, O.end, O.limit, O.recv],
    run: (p) => sub().managedSnapshot(p as never),
  });
  read(g, { name: 'deposit-address', desc: 'Managed sub-account deposit address (GET /sapi/v1/managed-subaccount/deposit/address)', opts: [email, coinReq, network, { f: '--amount <amount>', k: 'dec', d: 'amount' }, O.recv], run: (p) => sub().managedDepositAddress(p as never) });
  write(g, {
    name: 'deposit',
    desc: 'Investor master → managed sub-account (POST /sapi/v1/managed-subaccount/deposit)',
    opts: [{ f: '--to-email <email>', n: 'toEmail', req: true, d: 'managed sub-account email' }, assetReq, amount, O.recv],
    endpoint: 'POST /sapi/v1/managed-subaccount/deposit',
    action: 'subaccount.managed.deposit',
    note: (p) => `moves ${p.amount} ${p.asset} to ${p.toEmail}`,
    run: (p) => sub().managedDeposit(p as never),
  });
  write(g, {
    name: 'withdraw',
    desc: 'Managed sub-account → investor master (POST /sapi/v1/managed-subaccount/withdraw)',
    opts: [{ f: '--from-email <email>', n: 'fromEmail', req: true, d: 'managed sub-account email' }, assetReq, amount, { f: '--transfer-date <time>', n: 'transferDate', k: 'time', d: 'scheduled date (UTC 0); default now' }, O.recv],
    endpoint: 'POST /sapi/v1/managed-subaccount/withdraw',
    action: 'subaccount.managed.withdraw',
    note: (p) => `moves ${p.amount} ${p.asset} from ${p.fromEmail}`,
    run: (p) => sub().managedWithdraw(p as never),
  });
  const logOpts = (withEmail: boolean): P[] => [
    ...(withEmail ? [email] : []),
    { ...O.start, req: true },
    { ...O.end, req: true },
    { f: '--page <n>', k: 'int', req: true, def: '1', d: 'page' },
    { f: '--limit <n>', k: 'int', req: true, def: '50', d: 'rows (max 500)' },
    { f: '--transfers <dir>', k: 'enum', c: ['FROM', 'TO'], d: 'direction' },
    { f: '--account-type <type>', n: 'transferFunctionAccountType', k: 'enum', c: ['SPOT', 'MARGIN', 'ISOLATED_MARGIN', 'USDT_FUTURE', 'COIN_FUTURE'], d: 'wallet' },
  ];
  read(g, { name: 'transfers-investor', desc: 'Transfer log, investor master (GET /sapi/v1/managed-subaccount/queryTransLogForInvestor)', opts: logOpts(true), run: (p) => sub().managedTransferLogInvestor(p as never) });
  read(g, { name: 'transfers-trading-team', desc: 'Transfer log, trading-team master (GET /sapi/v1/managed-subaccount/queryTransLogForTradeParent)', opts: logOpts(true), run: (p) => sub().managedTransferLogTradingTeam(p as never) });
  read(g, { name: 'transfers-sub', desc: 'Transfer log, managed sub-account key (GET /sapi/v1/managed-subaccount/query-trans-log)', opts: [...logOpts(false), O.recv], run: (p) => sub().managedTransferLogSubAccount(p as never) });
}
