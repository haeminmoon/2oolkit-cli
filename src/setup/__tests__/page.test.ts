import * as vm from 'vm';
import { describe, expect, it } from 'vitest';
import { pagePolicy, renderPage } from '../page';

/** Static checks of the registration page; `browser-live.test.ts` runs it in a real browser. */
describe('key registration page', () => {
  const page = renderPage('NONCE123');
  const script = /<script nonce="NONCE123">([\s\S]*?)<\/script>/.exec(page)![1];

  it('puts the nonce on its one script and one style block', () => {
    expect(page).not.toContain('__NONCE__');
    expect(page.match(/nonce="NONCE123"/g)).toHaveLength(2);
    expect(page.match(/<script/g)).toHaveLength(1);
    expect(page.match(/<style/g)).toHaveLength(1);
    expect(pagePolicy('NONCE123')).toBe("default-src 'none'; script-src 'nonce-NONCE123'; style-src 'nonce-NONCE123'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  });

  it('has a script that compiles and survives being kept in a raw template string', () => {
    expect(() => new vm.Script(script)).not.toThrow();
    expect(page).not.toContain('`');
    expect(page).not.toContain('${');
  });

  it('a link that leaves the page opens a new tab that gets neither the page (opener) nor where it came from (referrer)', () => {
    const anchors = page.match(/<a\b[^>]*>/g) ?? [];
    for (const id of ['help-manage', 'help-guide', 'help-signup']) expect(anchors.filter((a) => a.includes('id="' + id + '"')), id).toHaveLength(1);
    for (const a of anchors.filter((a) => /id="help-/.test(a))) {
      expect(a).toContain('target="_blank"');
      expect(a).toContain('rel="noopener noreferrer"');
      expect(a).not.toContain('href='); // the address is set by the script, after its own https check
    }
    expect(page).toMatch(/<meta name="referrer" content="no-referrer">/);
  });

  it('loads nothing from outside and has no inline handlers (the policy would block them)', () => {
    expect(page).not.toMatch(/\b(src|href|action)\s*=\s*["']?(https?:)?\/\//i);
    expect(page).not.toMatch(/<(link|img|iframe|object|embed|form)\b/i);
    expect(page).not.toMatch(/\son[a-z]+\s*=/i);
    expect(page).not.toMatch(/\bstyle\s*=\s*"/i);
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  });

  it('has every text in both languages', () => {
    const start = script.indexOf('var TEXT = ') + 'var TEXT = '.length;
    const end = script.indexOf('var lang = ');
    const text = vm.runInNewContext(`(${script.slice(start, script.lastIndexOf('};', end) + 1)})`) as Record<'ko' | 'en', Record<string, string>>;
    expect(Object.keys(text.ko).sort()).toEqual(Object.keys(text.en).sort());
    const used = [...script.matchAll(/\bt\('([a-z_]+)'/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(30);
    for (const key of used) expect(text.en[key], key).toBeTypeOf('string');
    // Placeholders match between the languages.
    for (const key of Object.keys(text.en)) expect((text.ko[key].match(/\{[a-z]+\}/g) ?? []).sort(), key).toEqual((text.en[key].match(/\{[a-z]+\}/g) ?? []).sort());
  });
});
