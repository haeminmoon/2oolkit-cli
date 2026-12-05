import { resolveCredentials, requireCredentials } from '../../../core/config';
import { parseTime } from '../../../core/cli';
import { UpbitClient } from '../client';
import { type UpbitRegion } from '../constants';
import { UPBIT_CREDENTIALS } from '../credentials';

export const ID = 'upbit';

function region(value: string | undefined): UpbitRegion {
  return (value as UpbitRegion) || 'kr';
}

/** Quotation client: no credentials, region from config (`2oolkit config set upbit region sg`). */
export const publicClient = () => new UpbitClient({}, { region: region(resolveCredentials(ID, UPBIT_CREDENTIALS).region) });

/** Exchange client: requires accessKey/secretKey. */
export const privateClient = () => {
  const c = requireCredentials(ID, UPBIT_CREDENTIALS);
  return new UpbitClient({ accessKey: c.accessKey, secretKey: c.secretKey }, { region: region(c.region) });
};

/** `--start/--end` → epoch ms string (Upbit accepts ISO 8601 or epoch ms; ms avoids encoding issues). */
export const timeArg = (name: string) => (v: string) => String(parseTime(v, name));
