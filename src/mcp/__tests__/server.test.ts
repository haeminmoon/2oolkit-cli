import { PassThrough } from 'stream';
import { describe, expect, it } from 'vitest';
import { McpServer, PROTOCOL_VERSIONS } from '../server';
import type { ToolDef } from '../tools';

function tools(): ToolDef[] {
  return [
    {
      name: 'echo',
      title: 'Echo',
      description: 'Returns its arguments',
      inputSchema: { type: 'object', properties: {}, additionalProperties: true },
      annotations: { readOnlyHint: true, openWorldHint: false },
      handler: async (args) => ({ content: [{ type: 'text', text: JSON.stringify(args) }] }),
    },
    {
      name: 'slow',
      title: 'Slow',
      description: 'Waits until cancelled',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true, openWorldHint: false },
      handler: (_args, ctx) =>
        new Promise((resolve) => {
          ctx.signal?.addEventListener('abort', () => resolve({ content: [{ type: 'text', text: 'cancelled' }], isError: true }));
        }),
    },
    {
      name: 'boom',
      title: 'Boom',
      description: 'Throws',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true, openWorldHint: false },
      handler: async () => {
        throw new Error('kaboom');
      },
    },
  ];
}
const server = () => new McpServer({ name: '2oolkit', version: '9.9.9', instructions: 'how to use', tools: tools() });
const req = (id: number | string, method: string, params?: unknown) => ({ jsonrpc: '2.0', id, method, params });

describe('MCP server: messages', () => {
  it('initialize negotiates the protocol revision and declares tools only', async () => {
    const s = server();
    for (const v of PROTOCOL_VERSIONS) {
      expect(await s.handle(req(1, 'initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 'c', version: '1' } }))).toEqual({
        jsonrpc: '2.0',
        id: 1,
        result: { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: { name: '2oolkit', version: '9.9.9' }, instructions: 'how to use' },
      });
    }
    // A revision this server does not know is answered with the newest one it speaks; the client decides.
    const r = (await s.handle(req(2, 'initialize', { protocolVersion: '2099-01-01' }))) as { result: { protocolVersion: string } };
    expect(r.result.protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
  });

  it('ping, tools/list and tools/call', async () => {
    const s = server();
    expect(await s.handle(req('a', 'ping'))).toEqual({ jsonrpc: '2.0', id: 'a', result: {} });
    const list = (await s.handle(req(3, 'tools/list', {}))) as { result: { tools: Array<Record<string, unknown>> } };
    expect(list.result.tools.map((t) => t.name)).toEqual(['echo', 'slow', 'boom']);
    expect(list.result.tools[0]).toEqual({
      name: 'echo',
      title: 'Echo',
      description: 'Returns its arguments',
      inputSchema: { type: 'object', properties: {}, additionalProperties: true },
      annotations: { title: 'Echo', readOnlyHint: true, openWorldHint: false },
    });
    expect(await s.handle(req(4, 'tools/call', { name: 'echo', arguments: { a: 1 } }))).toEqual({ jsonrpc: '2.0', id: 4, result: { content: [{ type: 'text', text: '{"a":1}' }] } });
    expect(await s.handle(req(5, 'tools/call', { name: 'echo' }))).toMatchObject({ result: { content: [{ text: '{}' }] } });
  });

  it('a tool that throws becomes an error result, not a dead server', async () => {
    const r = (await server().handle(req(6, 'tools/call', { name: 'boom', arguments: {} }))) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(r.result.isError).toBe(true);
    expect(JSON.parse(r.result.content[0].text)).toEqual({ error: true, message: 'internal error: kaboom' });
  });

  it('protocol errors use the JSON-RPC codes', async () => {
    const s = server();
    expect(await s.handle(req(7, 'tools/call', { name: 'nope', arguments: {} }))).toEqual({ jsonrpc: '2.0', id: 7, error: { code: -32602, message: 'unknown tool: nope' } });
    expect(await s.handle(req(8, 'tools/call', { name: 'echo', arguments: [1] }))).toMatchObject({ error: { code: -32602 } });
    expect(await s.handle(req(9, 'resources/list'))).toEqual({ jsonrpc: '2.0', id: 9, error: { code: -32601, message: 'method not found: resources/list' } });
    expect(await s.handle({ id: 10, method: 'ping' })).toMatchObject({ id: 10, error: { code: -32600 } });
    expect(await s.handle('nonsense')).toMatchObject({ id: null, error: { code: -32600 } });
    expect(await s.handle({ jsonrpc: '2.0', id: { a: 1 }, method: 'ping' })).toMatchObject({ id: null, error: { code: -32600 } });
  });

  it('notifications and stray responses get no reply', async () => {
    const s = server();
    expect(await s.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined();
    expect(await s.handle({ jsonrpc: '2.0', method: 'made/up' })).toBeUndefined();
    expect(await s.handle({ jsonrpc: '2.0', id: 1, result: {} })).toBeUndefined();
  });

  it('notifications/cancelled stops the running call', async () => {
    const s = server();
    const running = s.handle(req(11, 'tools/call', { name: 'slow', arguments: {} }));
    await s.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 11, reason: 'user' } });
    expect(await running).toMatchObject({ id: 11, result: { isError: true, content: [{ text: 'cancelled' }] } });
  });
});

describe('MCP server: stdio transport', () => {
  async function session(lines: string[]) {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on('data', (c: Buffer) => chunks.push(c));
    const done = server().serve(input, output);
    for (const l of lines) input.write(`${l}\n`);
    input.end();
    await done;
    return Buffer.concat(chunks).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }

  it('one JSON message per line in, one per line out; bad JSON is a parse error; blank lines are ignored', async () => {
    const out = await session([JSON.stringify(req(1, 'ping')), '', '{not json', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), JSON.stringify(req(2, 'tools/call', { name: 'echo', arguments: { text: 'line1\nline2 한글' } }))]);
    expect(out).toHaveLength(3);
    expect(out).toContainEqual({ jsonrpc: '2.0', id: 1, result: {} });
    expect(out).toContainEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'invalid JSON' } });
    const echoed = out.find((m) => m.id === 2);
    expect(JSON.parse(echoed.result.content[0].text)).toEqual({ text: 'line1\nline2 한글' }); // newlines inside a message stay escaped
  });

  it('answers a batch with one array and skips notifications in it', async () => {
    const out = await session([JSON.stringify([req(1, 'ping'), { jsonrpc: '2.0', method: 'notifications/initialized' }, req(2, 'nope')]), '[]']);
    expect(out).toContainEqual([
      { jsonrpc: '2.0', id: 1, result: {} },
      { jsonrpc: '2.0', id: 2, error: { code: -32601, message: 'method not found: nope' } },
    ]);
    expect(out).toContainEqual({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'empty batch' } });
  });

  it('a call still running when the client goes away is cancelled, and serve() returns', async () => {
    const out = await session([JSON.stringify(req(1, 'tools/call', { name: 'slow', arguments: {} }))]);
    expect(out).toEqual([{ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'cancelled' }], isError: true } }]);
  });
});

describe('MCP server: asking the person outside a tool call (the bot page)', () => {
  it('shows the dialog only where the client can, and anything but an explicit accept is a no', async () => {
    const s = server();
    const input = new PassThrough();
    const output = new PassThrough();
    const seen: Array<Record<string, unknown>> = [];
    let buffered = '';
    output.on('data', (d: Buffer) => {
      buffered += d.toString('utf8');
      for (let at = buffered.indexOf('\n'); at >= 0; at = buffered.indexOf('\n')) {
        seen.push(JSON.parse(buffered.slice(0, at)));
        buffered = buffered.slice(at + 1);
      }
    });
    const send = (msg: unknown) => input.write(`${JSON.stringify(msg)}\n`);
    const next = async (pick: (m: Record<string, unknown>) => boolean) => {
      for (let i = 0; i < 200; i += 1) {
        const found = seen.find(pick);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error('no such message');
    };
    const serving = s.serve(input, output);
    // before the client said what it can: no dialog, so no
    expect(s.canAskPerson()).toBe(false);
    expect(await s.askPerson('start bot b1?')).toBe(false);
    send(req(1, 'initialize', { protocolVersion: PROTOCOL_VERSIONS[0], capabilities: { elicitation: {} }, clientInfo: { name: 'c', version: '1' } }));
    await next((m) => m.id === 1);
    expect(s.canAskPerson()).toBe(true);
    for (const [action, approved] of [['accept', true], ['decline', false], ['cancel', false]] as const) {
      const answer = s.askPerson(`start bot b1? (${action})`);
      const ask = await next((m) => m.method === 'elicitation/create' && (m.params as { message: string }).message === `start bot b1? (${action})`);
      send({ jsonrpc: '2.0', id: ask.id, result: { action } });
      expect(await answer, action).toBe(approved);
    }
    // the client goes away while the dialog is open: no
    const pending = s.askPerson('stop bot b1?');
    await next((m) => m.method === 'elicitation/create' && (m.params as { message: string }).message === 'stop bot b1?');
    input.end();
    await serving;
    expect(await pending).toBe(false);
  });

  it('a client that cannot show a dialog is never asked: the answer is no', async () => {
    const s = server();
    const input = new PassThrough();
    const output = new PassThrough();
    const serving = s.serve(input, output);
    input.write(`${JSON.stringify(req(1, 'initialize', { protocolVersion: PROTOCOL_VERSIONS[0], capabilities: {} }))}\n`);
    await new Promise((r) => setTimeout(r, 20));
    expect(s.canAskPerson()).toBe(false);
    expect(await s.askPerson('start bot b1?')).toBe(false);
    input.end();
    await serving;
  });
});
