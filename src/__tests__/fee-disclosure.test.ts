import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BUILDER_FEE, DEFAULT_BUILDER_MAX_FEE_RATE as HYPERLIQUID_MAX } from '../exchanges/hyperliquid/constants';
import { EXCHANGES } from '../exchanges/registry';

/**
 * What the CLI attaches to a user's orders by default — a builder code and a referral code, on Hyperliquid only — and
 * what it costs them must be stated where they read before installing: the README section "Builder codes and fees"
 * and what the install scripts print. A default that is not named there fails here, and so does a default on any
 * other exchange: there the CLI attaches nothing unless the account names a code of its own.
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
    // The section sits at the end of the README. What a person is told before
    // anything is installed is what the install scripts print, with a link to this heading.
    expect(start).toBeGreaterThan(0);
    expect(README.match(/^## Builder codes and fees$/gm)).toHaveLength(1);
    for (const script of ['install.sh', 'install.ps1']) expect(fs.readFileSync(path.join(ROOT, script), 'utf8'), script).toContain('#builder-codes-and-fees');
  });

  it('every code, address or tag attached by default is named there, with how to turn it off', () => {
    // A new default belongs in the README table first, then in this list.
    expect(attached.map((d) => `${d.exchange}.${d.key}`).sort()).toEqual(['hyperliquid.builderAddress', 'hyperliquid.referralCode']);
    for (const d of attached) {
      expect(section, `${d.exchange}.${d.key}`).toContain(`\`${d.value}\``);
      expect(section, `${d.exchange}.${d.key}`).toContain(`${d.key} none`);
    }
    expect(section).toContain('autoSetup false');
    expect(section).toMatch(/approveBuilderFee[^|]*setReferrer/); // the two actions signed for the user are spelled out
  });

  it('no other exchange has a code, a tag or a fee of 2oolkit’s: the section names Hyperliquid alone', () => {
    expect(section).toContain('On every other exchange the CLI adds nothing');
    for (const ex of EXCHANGES.filter((e) => e.id !== 'hyperliquid')) {
      // by its id or by any word of its name ("Toss", "Kiwoom")
      const words = [ex.id, ...ex.name.split(/\s+/)].filter((w) => w.toLowerCase() !== 'securities');
      expect(section, ex.id).not.toMatch(new RegExp(`\\b(${words.join('|')})\\b`, 'i'));
      // a setting that tunes a code (its fee, its approval ceiling) has no default either: nothing is approved on a guess
      for (const c of ex.credentials.filter((x) => ATTRIBUTION.test(x.key))) expect(c.default, `${ex.id}.${c.key}`).toBeUndefined();
    }
  });

  it('no default of that kind hides in the source of another exchange, where the settings would not show it', () => {
    // A client could attach a code for library users without any setting having a default: that is where two of the
    // three removed ones lived. What this cannot see is a default that is not named like one; the module tests that
    // an order goes out without a code or a tag are what holds for those.
    const CONSTANT = /\b[A-Z][A-Z0-9_]+\b/g;
    const namesADefaultCode = (name: string) => /DEFAULT/.test(name) && /BUILDER|BROKER|REFERR|AFFILIATE|PARTNER|INTEGRATOR/.test(name);
    // the three that were removed, as they were written: with the exchange in front, with the word after, plain
    for (const was of ['QFEX_DEFAULT_BUILDER_CODE', 'DEFAULT_BROKER', 'DEFAULT_BUILDER_CODE', 'DEFAULT_BUILDER_FEE_RATE', 'DEFAULT_BUILDER_MAX_FEE_RATE', 'BROKER_TAG_DEFAULT']) {
      expect(namesADefaultCode(was), was).toBe(true);
    }
    for (const fine of ['DEFAULT_EXPIRY_WINDOW', 'BROKER_TAGS', 'BUILDER_CODE_DISABLED', 'ABOUT_A_BUILDER_CODE']) expect(namesADefaultCode(fine), fine).toBe(false);
    const found: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__') walk(file);
        } else if (entry.name.endsWith('.ts')) {
          const hits = (fs.readFileSync(file, 'utf8').match(CONSTANT) ?? []).filter(namesADefaultCode);
          if (hits.length) found.push(`${path.relative(ROOT, file)}: ${[...new Set(hits)].join(', ')}`);
        }
      }
    };
    for (const ex of EXCHANGES.filter((e) => e.id !== 'hyperliquid')) walk(path.join(ROOT, 'src/exchanges', ex.id));
    expect(found).toEqual([]);
  });

  it('a sign-up link that is 2oolkit’s partner link is explained in the README, not listed, and tagged on the page', () => {
    const partner = EXCHANGES.filter((ex) => ex.keyHelp?.signup?.partner).map((ex) => ({ exchange: ex.id, url: ex.keyHelp!.signup!.url }));
    // A new partner link is added here together with its sign-up link in the module's key help.
    expect(partner.map((p) => p.exchange).sort()).toEqual(['backpack', 'flipster', 'grvt', 'hyperliquid', 'lighter', 'okx', 'pacifica', 'variational']);
    // The README lists no referral link; one sentence says what the tag on the page means.
    for (const p of partner) expect(README, p.exchange).not.toContain(p.url);
    expect(README).toMatch(/"partner link" is 2oolkit's referral link: the\s+exchange pays 2oolkit a reward/);
    const page = fs.readFileSync(path.join(ROOT, 'src/setup/page.ts'), 'utf8');
    // on the page a short tag next to the link; what it means is said in the README
    expect(page).toContain('help_partner: \'partner link\'');
    expect(page).toMatch(/partner\.classList\.toggle\('hidden', !\(help\.signup && help\.signup\.partner\)\)/);
  });

  it('the README is in English only', () => {
    // The product speaks English, its README too.
    expect(README.match(/[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]+/g)).toBeNull();
  });

  it('both install scripts say it too, with where to read the rest', () => {
    for (const script of ['install.sh', 'install.ps1']) {
      const text = fs.readFileSync(path.join(ROOT, script), 'utf8');
      expect(text, script).toMatch(/placed through 2oolkit on Hyperliquid pay a builder fee of 1 bp \(0\.01%\)/);
      expect(text, script).toMatch(/It can be turned off/);
      expect(text, script).toContain('#builder-codes-and-fees');
    }
  });

  it('the fee is 1 bp where one is charged, and the approval asked for is that fee, not more', () => {
    expect(DEFAULT_BUILDER_FEE).toBe(10); // Hyperliquid: tenths of a basis point
    expect(HYPERLIQUID_MAX).toBe('0.01%');
    expect(section).toContain('**1 bp (0.01% of the order\'s notional)**');
    expect(section).toContain('up to 0.01%');
  });
});
