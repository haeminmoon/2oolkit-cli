import * as http from 'http';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { request } from '../http';

/**
 * What `request` does when the other side misbehaves, against real local servers: a redirect is never followed with
 * credentials, and one time limit covers the whole response.
 */
let first: http.Server;
let second: http.Server;
let firstUrl: string;
const seenBySecond: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];

const listen = (server: http.Server) => new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));

beforeAll(async () => {
  second = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seenBySecond.push({ headers: req.headers, body });
      res.end('{"ok":true}');
    });
  });
  const secondUrl = await listen(second);
  first = http.createServer((req, res) => {
    const code = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('code') ?? 0);
    if (req.url?.startsWith('/redirect')) {
      res.writeHead(code, { Location: `${secondUrl}/taken` });
      res.end();
    } else if (req.url?.startsWith('/stall')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"partial":'); // headers and a first piece arrive, the rest never does
    } else {
      res.end('{"fine":true}');
    }
  });
  firstUrl = await listen(first);
});
afterAll(() => {
  first.closeAllConnections();
  second.closeAllConnections();
  first.close();
  second.close();
});

describe('request: redirects', () => {
  it('are not followed — headers and bodies with credentials never reach the address a redirect names', async () => {
    for (const code of [301, 302, 303, 307, 308]) {
      await expect(
        request(`${firstUrl}/redirect?code=${code}&signature=made-up-signature`, {
          method: 'POST',
          headers: { 'OK-ACCESS-KEY': 'made-up-key-id', 'OK-ACCESS-PASSPHRASE': 'made-up-passphrase', 'X-MBX-APIKEY': 'made-up-key-id-2', Authorization: 'Bearer made-up-token' },
          form: { client_id: 'made-up-client', client_secret: 'made-up-client-secret' },
        }),
        String(code),
      ).rejects.toThrow(new RegExp(`answered with a redirect \\(HTTP ${code}\\); it was not followed`));
    }
    expect(seenBySecond).toEqual([]);
  });

  it('the error names the address without its query string', async () => {
    const err = await request(`${firstUrl}/redirect?code=302&signature=made-up-signature`).catch((e: Error) => e);
    expect((err as Error).message).toContain(`${firstUrl}/redirect answered`);
    expect((err as Error).message).not.toContain('made-up-signature');
  });

  it('an ordinary answer is unaffected', async () => {
    expect(await request(`${firstUrl}/plain`)).toEqual({ fine: true });
  });
});

describe('request: time limit', () => {
  it('covers the body too: a response that stalls after its headers ends in a timeout', async () => {
    const started = Date.now();
    await expect(request(`${firstUrl}/stall?secret=made-up`, { timeoutMs: 300 })).rejects.toThrow(/timed out after 300ms while reading the response: GET http:\/\/127\.0\.0\.1:\d+\/stall$/);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
