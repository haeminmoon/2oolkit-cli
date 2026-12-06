import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BUILDER_FEE, DEFAULT_BUILDER_MAX_FEE_RATE as HYPERLIQUID_MAX } from '../exchanges/hyperliquid/constants';
import { DEFAULT_BUILDER_FEE_RATE, DEFAULT_BUILDER_MAX_FEE_RATE as PACIFICA_MAX } from '../exchanges/pacifica/constants';
import { EXCHANGES } from '../exchanges/registry';

/**
 * What the CLI attaches to a user's orders by default — builder codes, a referral code, a broker tag — and what it
 * costs them must be stated where they read before installing: the README section "Builder codes and fees" and what
 * the install scripts print. A default that is not named there fails here.
 */
const ROOT = path.resolve(__dirname, '../..');
const README = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const start = README.indexOf('## Builder codes and fees');
const section = README.slice(start, README.indexOf('\n## ', start + 1));

/** Settings that only tune a code named by another setting of the same exchange (its fee, its approval ceiling). */
const TUNING = new Set(['builderFee', 'builderMaxFeeRate', 'builderFeeRate', 'builderKey', 'brokerKey']);
const ATTRIBUTION = /builder|referral|broker|integrator|affiliate|partner/i;

describe('builder codes and fees are disclosed', () => {
  const attached = EXCHANGES.flatMap((ex) =>
    ex.credentials.filter((c) => ATTRIBUTION.test(c.key) && !TUNING.has(c.key) && c.default !== undefined && c.default !== '').map((c) => ({ exchange: ex.id, key: c.key, value: c.default as string })),
  );

  it('the README section comes before the setup instructions', () => {
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(README.indexOf('## Credentials & profiles'));
  });

  it('every code, address or tag attached by default is named there, with how to turn it off', () => {
    // A new default belongs in the README table first, then in this list.
    expect(attached.map((d) => `${d.exchange}.${d.key}`).sort()).toEqual(['grvt.broker', 'hyperliquid.builderAddress', 'hyperliquid.referralCode', 'pacifica.builderCode', 'qfex.builderCode']);
    for (const d of attached) {
      expect(section, `${d.exchange}.${d.key}`).toContain(`\`${d.value}\``);
      expect(section, `${d.exchange}.${d.key}`).toContain(`${d.key} none`);
    }
    expect(section).toContain('autoSetup false');
    expect(section).toMatch(/approveBuilderFee[^|]*setReferrer/); // the two actions signed for the user are spelled out
  });

  it('a sign-up link that is 2oolkit’s partner link is listed there, and the registration page says what it is', () => {
    const partner = EXCHANGES.filter((ex) => ex.keyHelp?.signup?.partner).map((ex) => ({ exchange: ex.id, url: ex.keyHelp!.signup!.url }));
    // A new partner link belongs in the README table first, then in this list.
    expect(partner.map((p) => p.exchange).sort()).toEqual(['backpack', 'flipster', 'grvt', 'hyperliquid', 'lighter', 'okx', 'pacifica', 'variational']);
    for (const p of partner) expect(section, p.exchange).toContain(`<${p.url}>`);
    expect(section).toMatch(/partner \(referral\) link.*referral reward/s);
    // next to the link, in both languages
    const page = fs.readFileSync(path.join(ROOT, 'src/setup/page.ts'), 'utf8');
    expect(page).toContain('help_partner: \'2oolkit 파트너 링크입니다. 이 링크로 가입하면 2oolkit이 추천 보상을 받습니다.\'');
    expect(page).toContain('help_partner: \'This is a 2oolkit partner link: 2oolkit earns a referral reward when you sign up through it.\'');
    expect(page).toMatch(/partner\.classList\.toggle\('hidden', !\(help\.signup && help\.signup\.partner\)\)/);
  });

  it('both install scripts say it too, with where to read the rest', () => {
    for (const script of ['install.sh', 'install.ps1']) {
      const text = fs.readFileSync(path.join(ROOT, script), 'utf8');
      expect(text, script).toMatch(/Hyperliquid and Pacifica pay a builder fee of 1 bp \(0\.01%\)/);
      expect(text, script).toMatch(/It can be turned off/);
      expect(text, script).toContain('#builder-codes-and-fees');
    }
  });

  it('the fee is 1 bp where one is charged, and the approval asked for is that fee, not more', () => {
    expect(DEFAULT_BUILDER_FEE).toBe(10); // Hyperliquid: tenths of a basis point
    expect(HYPERLIQUID_MAX).toBe('0.01%');
    expect(DEFAULT_BUILDER_FEE_RATE).toBe('0.0001'); // Pacifica: a fraction
    expect(PACIFICA_MAX).toBe('0.0001');
    expect(section).toContain('**1 bp (0.01% of the order\'s notional)**');
    expect(section).toContain('up to 0.01%');
    expect(section).toContain('fee rate `0.0001` (1 bp)');
  });
});
