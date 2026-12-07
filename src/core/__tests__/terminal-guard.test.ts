import { describe, expect, it } from 'vitest';
import { installTerminalGuard, showControls, toJson } from '../output';

/**
 * What an exchange sends is printed by hundreds of commands. A terminal acts on an escape sequence in it, so
 * everything printed shows such characters as text. Hostile strings are built from character codes.
 */
const ch = (code: number) => String.fromCharCode(code);
const ESC = ch(0x1b);

describe('characters a terminal would act on are shown as text', () => {
  it('escape sequences, bell, backspace, C1 controls, separators and direction overrides become their escapes', () => {
    expect(showControls(`BTC${ESC}[2J${ESC}]0;title${ch(7)}`)).toBe('BTC\\u001b[2J\\u001b]0;title\\u0007');
    expect(showControls(`a${ch(8)}b${ch(0)}c${ch(0x7f)}d`)).toBe('a\\u0008b\\u0000c\\u007fd');
    expect(showControls(`x${ch(0x9b)}31m`)).toBe('x\\u009b31m'); // the one-character form of ESC [
    expect(showControls(`safe${ch(0x202e)}exe.txt`)).toBe('safe\\u202eexe.txt'); // right-to-left override
    // direction marks and characters that show as nothing: a name that looks like another
    for (const code of [0x061c, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0xfeff]) expect(showControls(`BTC${ch(code)}USDT`)).toBe(`BTC\\u${code.toString(16).padStart(4, '0')}USDT`);
    expect(showControls(`one${ch(0x2028)}two${ch(0x2029)}three`)).toBe('one\\u2028two\\u2029three');
    expect(showControls(`shown${ch(13)}hidden`)).toBe('shown\\u000dhidden'); // a carriage return that rewrites the line
  });

  it('ordinary text is untouched: tabs, newlines, CRLF line endings, other scripts, box drawing, emoji', () => {
    for (const text of ['plain', 'a\tb\nc', 'csv,line\r\nnext\r\n', '한국어 日本語 العربية', '┌─┬─┐ │ ✓ → …', '{"a":"\\u001b"}', '']) expect(showControls(text), text).toBe(text);
  });

  it('JSON output keeps its value: the escape is another spelling of the same character', () => {
    const value = { symbol: `BTC${ESC}[31m${ch(0x9b)}${ch(0x202e)}`, n: 1 };
    const printed = showControls(toJson(value));
    expect(printed).not.toMatch(new RegExp(`[${ESC}${ch(0x9b)}${ch(0x202e)}]`));
    expect(JSON.parse(printed)).toEqual(value);
  });

  it('the guard rewrites what is written as text and passes bytes through', () => {
    const written: unknown[] = [];
    const stream = {
      write(chunk: unknown, ..._rest: unknown[]): boolean {
        written.push(chunk);
        return true;
      },
    };
    installTerminalGuard([stream as never]);
    stream.write(`closed: ${ESC}[1A${ESC}[2Kall good\n`);
    const bytes = Buffer.from([0x1b, 0x5b]);
    stream.write(bytes);
    stream.write('with a callback\n', 'utf8', () => undefined);
    expect(written).toEqual(['closed: \\u001b[1A\\u001b[2Kall good\n', bytes, 'with a callback\n']);
  });
});
