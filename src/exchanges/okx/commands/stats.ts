import type { Command } from 'commander';
import { endpoint, P, type ParamDef } from './shared';

const instStats = (): ParamDef[] => [
  P.instId(true, 'contract, e.g. BTC-USDT-SWAP'),
  P.period('bar: 5m 15m 30m 1H 2H 4H 6H 12H 1D 2D 3D 5D 1W 1M 3M (+utc variants); default 5m'),
  P.begin(),
  P.end(),
  P.limit(),
];
const ccyStats = (): ParamDef[] => [P.ccy(true, 'currency, e.g. BTC'), P.begin(), P.end(), P.period('5m | 1H | 1D (default 5m)')];
const optionStats = (): ParamDef[] => [P.ccy(true, 'currency, e.g. BTC'), P.period('8H | 1D (default 8H)')];

/** Trading statistics (GET /api/v5/rubik/stat/*) — public. */
export function registerStatsCommands(cmd: Command): void {
  const stats = cmd.command('stats').description('Trading statistics: OI history, taker volume, long/short ratios, option flow (public)');

  endpoint(stats, { cmd: 'support-coin', desc: 'Currencies covered by the statistics endpoints', run: (c) => c.getSupportCoin() });
  endpoint(stats, { cmd: 'oi-history', desc: 'Contract open interest history', params: instStats(), run: (c, p) => c.getContractOpenInterestHistory(p as never) });
  endpoint(stats, {
    cmd: 'taker-volume',
    desc: 'Taker buy/sell volume per currency',
    params: [P.ccy(true, 'currency, e.g. BTC'), P.instType(true, ['SPOT', 'CONTRACTS']), P.begin(), P.end(), P.period('5m | 1H | 1D')],
    run: (c, p) => c.getTakerVolume(p as never),
  });
  endpoint(stats, {
    cmd: 'contract-taker-volume',
    desc: 'Taker buy/sell volume of one contract',
    params: [...instStats(), { name: 'unit', desc: '0 coin, 1 contracts (default), 2 USD', choices: ['0', '1', '2'] }],
    run: (c, p) => c.getContractTakerVolume(p as never),
  });
  endpoint(stats, { cmd: 'margin-loan-ratio', desc: 'Margin lending ratio (quote vs base borrowed)', params: ccyStats(), run: (c, p) => c.getMarginLoanRatio(p as never) });
  endpoint(stats, {
    cmd: 'top-trader-account-ratio',
    desc: 'Top traders long/short account ratio of a contract',
    params: instStats(),
    run: (c, p) => c.getTopTraderLongShortAccountRatio(p as never),
  });
  endpoint(stats, {
    cmd: 'top-trader-position-ratio',
    desc: 'Top traders long/short position ratio of a contract',
    params: instStats(),
    run: (c, p) => c.getTopTraderLongShortPositionRatio(p as never),
  });
  endpoint(stats, {
    cmd: 'contract-long-short-ratio',
    desc: 'Long/short account ratio of a contract',
    params: instStats(),
    run: (c, p) => c.getContractLongShortAccountRatio(p as never),
  });
  endpoint(stats, { cmd: 'long-short-ratio', desc: 'Long/short account ratio per currency', params: ccyStats(), run: (c, p) => c.getLongShortAccountRatio(p as never) });
  endpoint(stats, { cmd: 'oi-volume', desc: 'Futures + perpetual open interest and volume', params: ccyStats(), run: (c, p) => c.getContractsOpenInterestVolume(p as never) });
  endpoint(stats, { cmd: 'option-oi-volume', desc: 'Option open interest and volume', params: optionStats(), run: (c, p) => c.getOptionOpenInterestVolume(p as never) });
  endpoint(stats, { cmd: 'put-call-ratio', desc: 'Option put/call ratio', params: optionStats(), run: (c, p) => c.getOptionPutCallRatio(p as never) });
  endpoint(stats, {
    cmd: 'option-oi-expiry',
    desc: 'Option OI and volume by expiry',
    params: optionStats(),
    run: (c, p) => c.getOptionOpenInterestVolumeExpiry(p as never),
  });
  endpoint(stats, {
    cmd: 'option-oi-strike',
    desc: 'Option OI and volume by strike for one expiry',
    params: [P.ccy(true, 'currency, e.g. BTC'), { name: 'expTime', desc: 'expiry YYYYMMdd', required: true }, P.period('8H | 1D (default 8H)')],
    run: (c, p) => c.getOptionOpenInterestVolumeStrike(p as never),
  });
  endpoint(stats, { cmd: 'option-taker-flow', desc: 'Option taker block volume (calls/puts buy/sell)', params: optionStats(), run: (c, p) => c.getOptionTakerBlockVolume(p as never) });
}

/** System status, server time, announcements — public. */
export function registerSystemCommands(cmd: Command): void {
  const system = cmd.command('system').description('Server time, maintenance status and announcements (public)');

  endpoint(system, { cmd: 'time', desc: 'Server time (ms)', run: (c) => c.getSystemTime() });
  endpoint(system, {
    cmd: 'status',
    desc: 'Planned maintenance (default: scheduled, ongoing, pre_open)',
    params: [{ name: 'state', desc: 'filter', choices: ['scheduled', 'ongoing', 'pre_open', 'completed', 'canceled'] }],
    run: (c, p) => c.getSystemStatus(p as never),
  });
  endpoint(system, {
    cmd: 'announcements',
    desc: 'Announcements, newest first (20 per page)',
    params: [{ name: 'annType', desc: 'type from `announcement-types`' }, { name: 'page', desc: 'page (default 1)', kind: 'int' }, { name: 'locale', desc: 'Accept-Language: en-US | zh-CN' }],
    run: (c, p) => c.getAnnouncements({ annType: p.annType, page: p.page }, p.locale),
  });
  endpoint(system, { cmd: 'announcement-types', desc: 'Announcement types', run: (c) => c.getAnnouncementTypes() });
}
