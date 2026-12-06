import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll } from 'vitest';
import { setDefaultBackendForTests } from '../core/secrets';

/**
 * Runs before every test file (vitest `setupFiles`): tests must never see the developer's real credentials.
 *
 * - `TOOLKIT_HOME` points at an empty temp directory, so no test resolves a stored profile (and therefore never
 *   follows an `@keychain` marker into the real login keychain). Tests that need a config set their own.
 * - Exchange credential variables exported in the developer's shell are removed, together with the profile
 *   selector; the secret store is the plain file of that temp directory. `cli-structure.test.ts` checks that every CredentialSpec env name is covered here.
 */
export const CREDENTIAL_ENV = /^(ARCUS|BACKPACK|BINANCE|BITHUMB|BYBIT|FLIPSTER|GRVT|HYPERLIQUID|KIWOOM|LIGHTER|OKX|PACIFICA|QFEX|TOSS|UPBIT|VARIATIONAL)_/;

const home = fs.mkdtempSync(path.join(os.tmpdir(), '2oolkit-test-home-'));
process.env.TOOLKIT_HOME = home;
delete process.env.TOOLKIT_PROFILE;
// Tests never touch the real secret stores: the default inside this process is the file store (a hook, because the
// shipped program takes no such hint from the environment), and programs started by a test inherit the selector.
setDefaultBackendForTests('file');
process.env.TOOLKIT_SECRET_STORE = 'file';
for (const name of Object.keys(process.env)) if (CREDENTIAL_ENV.test(name)) delete process.env[name];

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true });
});
