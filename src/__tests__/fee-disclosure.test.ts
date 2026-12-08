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
const next = README.indexOf('\n## ', start + 1);
const section = README.slice(start, next < 0 ? README.length : next);

/** Settings that only tune a code named by another setting of the same exchange (its fee, its approval ceiling). */
const TUNING = new Set(['builderFee', 'builderMaxFeeRate', 'builderFeeRate', 'builderKey', 'brokerKey']);
const ATTRIBUTION = /builder|referral|broker|integrator|affiliate|partner/i;

describe('builder codes and fees are disclosed', () => {
  const attached = EXCHANGES.flatMap((ex) =>
    ex.credentials.filter((c) => ATTRIBUTION.test(c.key) && !TUNING.has(c.key) && c.default !== undefined && c.default !== '').map((c) => ({ exchange: ex.id, key: c.key, value: c.default as string })),
  );

  it('the README has the section, under the heading the install scripts point to', () => {
    // Where it sits in the README is the owner's choice (2026-12-07: at the end). What a person is told before
    // anything is installed is what the install scripts print, with a link to this heading.
    expect(start).toBeGreaterThan(0);
    expect(README.match(/^## Builder codes and fees$/gm)).toHaveLength(1);
    for (const script of ['install.sh', 'install.ps1']) expect(fs.readFileSync(path.join(ROOT, script), 'utf8'), script).toContain('#builder-codes-and-fees');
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

  it('a sign-up link that is 2oolkit’s partner link is explained in the README, not listed, and tagged on the page', () => {
    const partner = EXCHANGES.filter((ex) => ex.keyHelp?.signup?.partner).map((ex) => ({ exchange: ex.id, url: ex.keyHelp!.signup!.url }));
    // A new partner link is a decision of the owner: add it here when it is made.
    expect(partner.map((p) => p.exchange).sort()).toEqual(['backpack', 'flipster', 'grvt', 'hyperliquid', 'lighter', 'okx', 'pacifica', 'variational']);
    // Owner, 2026-12-08: no referral link in the README. One sentence says what the tag on the page means.
    for (const p of partner) expect(README, p.exchange).not.toContain(p.url);
    expect(README).toMatch(/"partner link" is 2oolkit's referral link: the\s+exchange pays 2oolkit a reward/);
    const page = fs.readFileSync(path.join(ROOT, 'src/setup/page.ts'), 'utf8');
    // on the page a short tag next to the link; what it means is said in the README
    expect(page).toContain('help_partner: \'partner link\'');
    expect(page).toMatch(/partner\.classList\.toggle\('hidden', !\(help\.signup && help\.signup\.partner\)\)/);
  });

  it('the README is in English only', () => {
    // Owner, 2026-12-08: the product speaks English, its README too.
    expect(README.match(/[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]+/g)).toBeNull();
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
