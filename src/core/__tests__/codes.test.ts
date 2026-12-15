import { describe, expect, it } from 'vitest';
import { namedCode } from '../codes';

describe('a builder code or broker tag: the one that is named, or none', () => {
  it('reads the words that used to switch a default off as none, in any case and with spaces around', () => {
    for (const v of [undefined, null, '', '  ', 'none', 'NONE', ' None ', 'off', 'Off', 'false', 'FALSE', '0', '-', ' - ']) {
      expect(namedCode(v), JSON.stringify(v)).toBeUndefined();
    }
  });

  it('keeps a code as it is, without the spaces around it', () => {
    expect(namedCode('MYCODE')).toBe('MYCODE');
    expect(namedCode('  ORIGAMI\n')).toBe('ORIGAMI');
    // only the whole word means none
    expect(namedCode('none-of-these')).toBe('none-of-these');
    expect(namedCode('00')).toBe('00');
    expect(namedCode('offshore')).toBe('offshore');
  });
});
