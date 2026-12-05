import { parseTime } from '../../../core/cli';
import { requireCredentials } from '../../../core/config';
import { BithumbClient } from '../client';
import { BITHUMB_CREDENTIALS } from '../credentials';

export const ID = 'bithumb';

export const publicClient = () => new BithumbClient();

export const privateClient = () => {
  const c = requireCredentials(ID, BITHUMB_CREDENTIALS);
  return new BithumbClient({ accessKey: c.accessKey, secretKey: c.secretKey });
};

/** `--start/--end` → epoch ms string (the docs' recommended format; avoids `+` encoding issues). */
export const timeArg = (name: string) => (v: string) => String(parseTime(v, name));
