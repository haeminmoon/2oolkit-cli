import { describe, expect, it } from 'vitest';
import type { KeyHelp } from '../core/types';
import { EXCHANGES } from '../exchanges/registry';
import { describeExchanges, pageHelp } from '../setup/forms';

/**
 * What the key registration page tells a person about getting a key. Every address must be the exchange's own (its
 * site, app, help centre or documentation), so that the page a person lands on with their login is never somebody
 * else's. A new host goes here only after it was opened and seen to belong to the exchange.
 */
const OWN_HOSTS: Record<string, RegExp> = {
  arcus: /(^|\.)arcus\.xyz$/,
  backpack: /(^|\.)backpack\.exchange$/,
  binance: /(^|\.)binance\.com$/,
  bithumb: /(^|\.)bithumb\.com$/,
  bybit: /(^|\.)bybit\.com$/,
  flipster: /(^|\.)flipster\.io$/,
  grvt: /(^|\.)grvt\.io$/,
  hyperliquid: /(^|\.)hyperliquid\.xyz$|^hyperliquid\.gitbook\.io$/,
  kiwoom: /(^|\.)kiwoom\.com$/,
  lighter: /(^|\.)lighter\.xyz$/,
  okx: /(^|\.)okx\.com$/,
  pacifica: /(^|\.)pacifica\.fi$/,
  qfex: /(^|\.)qfex\.com$/,
  toss: /(^|\.)tossinvest\.com$/,
  upbit: /(^|\.)upbit\.com$/,
  variational: /(^|\.)variational\.io$/,
};

const addresses = (help: KeyHelp): string[] => [help.signup?.url, help.manage, help.guide?.ko, help.guide?.en].filter((a): a is string => typeof a === 'string');

describe('how to get a key, per exchange', () => {
  it('every exchange says where the key is made or how, with steps in Korean and English', () => {
    expect(Object.keys(OWN_HOSTS).sort()).toEqual(EXCHANGES.map((ex) => ex.id).sort());
    for (const ex of EXCHANGES) {
      const help = ex.keyHelp;
      expect(help, ex.id).toBeDefined();
      expect(help!.manage ?? help!.guide?.ko ?? help!.guide?.en, `${ex.id}: a key page or a guide`).toBeTypeOf('string');
      expect(help!.signup?.url, `${ex.id}: where to sign up`).toBeTypeOf('string');
      const { ko, en } = help!.steps ?? { ko: [], en: [] };
      expect(ko.length, `${ex.id}: steps`).toBeGreaterThanOrEqual(2);
      expect(ko.length, `${ex.id}: steps`).toBeLessThanOrEqual(6);
      expect(en.length, `${ex.id}: the same steps in both languages`).toBe(ko.length);
      for (const step of [...ko, ...en]) {
        expect(step.length, `${ex.id}: "${step}"`).toBeLessThanOrEqual(100);
        expect(step, ex.id).not.toMatch(/&[a-z]+;|[<>`]|\s{2,}|^\s|\s$/); // plain text: it is shown as it is
      }
      for (const step of ko) expect(step, `${ex.id}: Korean`).toMatch(/[가-힣]/);
      for (const step of en) expect(step.replace(/\([^)]*\)|[가-힣·]+/g, ''), `${ex.id}: English`).toMatch(/[A-Za-z]{3}/);
    }
  });

  it('every address is https and on the exchange’s own hosts', () => {
    for (const ex of EXCHANGES) {
      for (const address of addresses(ex.keyHelp!)) {
        const url = new URL(address);
        expect(url.protocol, address).toBe('https:');
        expect(url.username + url.password, address).toBe('');
        expect(OWN_HOSTS[ex.id].test(url.hostname), `${ex.id}: ${url.hostname}`).toBe(true);
      }
    }
  });

  it('a sign-up link carries a referral code only when it is marked as 2oolkit’s partner link', () => {
    for (const ex of EXCHANGES) {
      const signup = ex.keyHelp!.signup!;
      if (!signup.partner) expect(signup.url, ex.id).not.toMatch(/ref|join|invite|code|partner|affiliate/i);
    }
  });

  it('no other address can carry one: an address that is not a marked partner link has no query, and nothing of a partner link in it', () => {
    const partnerLinks = EXCHANGES.map((ex) => ex.keyHelp!.signup!).filter((signup) => signup.partner).map((signup) => new URL(signup.url));
    expect(partnerLinks.length).toBeGreaterThan(0);
    // what makes a partner link one: its query values, or the last part of its path when it has no query
    const codes = partnerLinks.flatMap((url) => (url.search ? [...url.searchParams.values()] : [url.pathname.split('/').filter(Boolean).pop() ?? ''])).map((code) => code.toLowerCase());
    for (const code of codes) expect(code.length, code).toBeGreaterThanOrEqual(6);
    for (const ex of EXCHANGES) {
      const help = ex.keyHelp!;
      const unmarked = [help.signup?.partner ? undefined : help.signup?.url, help.manage, help.guide?.ko, help.guide?.en].filter((a): a is string => typeof a === 'string');
      for (const address of unmarked) {
        const url = new URL(address);
        expect(url.search, `${ex.id}: ${address}`).toBe('');
        expect(url.hash, `${ex.id}: ${address}`).not.toMatch(/=/);
        expect(address.toLowerCase(), `${ex.id}: ${address}`).not.toMatch(/2oolkit|\/(join|referral|invite)\//);
        for (const code of codes) expect(address.toLowerCase(), `${ex.id}: ${address}`).not.toContain(code);
      }
    }
  });

  it('the page gets all of it, and only plain https addresses', () => {
    for (const info of describeExchanges(EXCHANGES)) expect(info.help, info.id).toEqual(EXCHANGES.find((ex) => ex.id === info.id)!.keyHelp);
    const odd: KeyHelp = { signup: { url: 'javascript:alert(1)', partner: true }, manage: 'http://example.com/keys', guide: { ko: 'https://example.com/a b', en: 'https://example.com/guide' }, steps: { ko: ['하나'], en: ['one'] } };
    expect(pageHelp(odd)).toEqual({ guide: { en: 'https://example.com/guide' }, steps: { ko: ['하나'], en: ['one'] } });
    expect(pageHelp(undefined)).toBeUndefined();
    expect(pageHelp({})).toBeUndefined();
  });
});
