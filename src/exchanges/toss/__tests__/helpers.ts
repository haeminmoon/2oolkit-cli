import { vi } from 'vitest';

export interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export interface FakeResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** Replace global fetch; `handler` decides each response. Returns the recorded calls. */
export function mockFetch(handler: (call: FetchCall, index: number) => FakeResponse | Promise<FakeResponse>): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call: FetchCall = {
        url: String(url),
        method: init.method ?? 'GET',
        headers: { ...(init.headers as Record<string, string>) },
        body: init.body === undefined ? undefined : String(init.body),
      };
      calls.push(call);
      const r = await handler(call, calls.length - 1);
      const status = r.status ?? 200;
      const text = status === 204 || r.body === undefined ? null : typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      return new Response(text, { status, headers: { 'content-type': 'application/json', ...r.headers } });
    }),
  );
  return calls;
}

export const ok = (result: unknown, headers?: Record<string, string>): FakeResponse => ({ status: 200, body: { result }, headers });
export const fail = (status: number, code: string, message = '', extra: Record<string, unknown> = {}): FakeResponse => ({
  status,
  body: { error: { requestId: 'req-1', code, message, ...extra } },
});

/** A token source that hands out tok1, tok2, … and records refresh calls. */
export function fakeTokens() {
  let n = 1;
  const refreshed: Array<string | undefined> = [];
  return {
    refreshed,
    getToken: async () => `tok${n}`,
    refresh: async (rejected?: string) => {
      refreshed.push(rejected);
      n++;
      return `tok${n}`;
    },
  };
}
