import * as readline from 'readline';
import type { Readable, Writable } from 'stream';
import type { ToolDef, ToolResult } from './tools';

/**
 * Model Context Protocol server over stdio, tools only: newline-delimited JSON-RPC 2.0 on stdin/stdout.
 * Implemented here rather than with an SDK so the process that can reach trading keys carries no extra
 * dependencies; `sdk-client.test.ts` checks it against the official SDK client.
 *
 * Handled: initialize, ping, tools/list, tools/call, notifications/initialized, notifications/cancelled.
 * Anything else is "method not found" (no resources, prompts or logging capability is declared).
 *
 * One request goes the other way: `elicitation/create`, by which a tool asks the person at the client to approve a
 * change before it is sent. It is used only with a client that declared the capability at `initialize`.
 */
export interface McpServerOptions {
  name: string;
  title?: string;
  version: string;
  instructions: string;
  tools: ToolDef[];
  /** Diagnostics (stderr). Never receives tool arguments or results. */
  log?: (line: string) => void;
}

/** Revisions this server speaks; it uses only what has been stable since the first one (tools with text results). */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];

type Id = string | number;
interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}
type RpcResponse = { jsonrpc: '2.0'; id: Id | null; result: unknown } | { jsonrpc: '2.0'; id: Id | null; error: { code: number; message: string } };

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

const result = (id: Id, value: unknown): RpcResponse => ({ jsonrpc: '2.0', id, result: value });
const error = (id: Id | null, code: number, message: string): RpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });
const isId = (v: unknown): v is Id => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

/** How long a confirmation dialog may stay unanswered before it counts as "no". */
const CONFIRM_TIMEOUT_MS = 5 * 60_000;

export class McpServer {
  private readonly inFlight = new Map<Id, AbortController>();
  /** Requests this server sent and the client has not answered yet. */
  private readonly asked = new Map<Id, (answer: { result?: unknown; error?: unknown }) => void>();
  private clientCanElicit = false;
  private write: ((message: unknown) => void) | undefined;
  private askSeq = 0;

  constructor(private readonly opts: McpServerOptions) {}

  /** Handle one decoded message. Resolves to the response, or `undefined` for a notification. */
  async handle(message: unknown): Promise<RpcResponse | undefined> {
    if (message === null || typeof message !== 'object' || Array.isArray(message)) return error(null, INVALID_REQUEST, 'expected a JSON-RPC object');
    const { jsonrpc, id, method, params } = message as RpcMessage;
    if (method === undefined) {
      // A response: to a question of ours, or to nothing we asked — which is ignored.
      if (isId(id)) {
        const answer = this.asked.get(id);
        if (answer) {
          this.asked.delete(id);
          answer(message as { result?: unknown; error?: unknown });
        }
      }
      return undefined;
    }
    if (jsonrpc !== '2.0' || typeof method !== 'string') return error(isId(id) ? id : null, INVALID_REQUEST, 'expected jsonrpc "2.0" and a method name');

    if (id === undefined || id === null) {
      if (method === 'notifications/cancelled') {
        const requestId = (params as { requestId?: unknown } | undefined)?.requestId;
        if (isId(requestId)) this.inFlight.get(requestId)?.abort();
      }
      return undefined; // notifications never get a reply
    }
    if (!isId(id)) return error(null, INVALID_REQUEST, 'id must be a string or a number');

    switch (method) {
      case 'initialize': {
        const requested = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
        const capabilities = (params as { capabilities?: unknown } | undefined)?.capabilities;
        this.clientCanElicit = capabilities !== null && typeof capabilities === 'object' && typeof (capabilities as { elicitation?: unknown }).elicitation === 'object' && (capabilities as { elicitation?: unknown }).elicitation !== null;
        const protocolVersion = typeof requested === 'string' && PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
        return result(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: this.opts.name, ...(this.opts.title ? { title: this.opts.title } : {}), version: this.opts.version },
          instructions: this.opts.instructions,
        });
      }
      case 'ping':
        return result(id, {});
      case 'tools/list':
        return result(id, {
          tools: this.opts.tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, ...t.annotations } })),
        });
      case 'tools/call': {
        const p = (params ?? {}) as { name?: unknown; arguments?: unknown };
        const tool = this.opts.tools.find((t) => t.name === p.name);
        if (!tool) return error(id, INVALID_PARAMS, `unknown tool: ${String(p.name)}`);
        const args = p.arguments ?? {};
        if (typeof args !== 'object' || Array.isArray(args)) return error(id, INVALID_PARAMS, 'arguments must be an object');
        const controller = new AbortController();
        this.inFlight.set(id, controller);
        let out: ToolResult;
        try {
          const confirm = this.clientCanElicit && this.write ? (text: string) => this.askToConfirm(text, controller.signal) : undefined;
          out = await tool.handler(args as Record<string, unknown>, { signal: controller.signal, ...(confirm ? { confirm } : {}) });
        } catch (err) {
          this.opts.log?.(`tool ${tool.name} failed: ${err instanceof Error ? err.message : String(err)}`);
          out = { content: [{ type: 'text', text: JSON.stringify({ error: true, message: `internal error: ${err instanceof Error ? err.message : String(err)}` }) }], isError: true };
        } finally {
          this.inFlight.delete(id);
        }
        return result(id, out);
      }
      default:
        return error(id, METHOD_NOT_FOUND, `method not found: ${method}`);
    }
  }

  /** Stop every tool call that is still running (the client went away). */
  abortAll(): void {
    for (const c of this.inFlight.values()) c.abort();
    for (const [id, answer] of this.asked) {
      this.asked.delete(id);
      answer({ error: { message: 'the client went away' } });
    }
  }

  /** Whether the client can show the person a dialog (MCP elicitation) — known once it has said what it can. */
  canAskPerson(): boolean {
    return this.clientCanElicit && this.write !== undefined;
  }

  /**
   * Ask the person at the client outside a tool call (the bot page's Start): the same dialog as for a change through
   * a tool, which the model cannot answer. No dialog — a client that cannot show one — is a no.
   */
  askPerson(text: string): Promise<boolean> {
    if (!this.canAskPerson()) return Promise.resolve(false);
    return this.askToConfirm(text, new AbortController().signal);
  }

  /**
   * Show `text` to the person at the client and resolve to whether they approved it. Anything but an explicit
   * "accept" — declined, dismissed, an error, no answer in time, the call cancelled — is a no.
   */
  private askToConfirm(text: string, signal: AbortSignal): Promise<boolean> {
    const write = this.write;
    if (!write) return Promise.resolve(false);
    const id = `confirm-${++this.askSeq}`;
    return new Promise<boolean>((resolve) => {
      const done = (approved: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.asked.delete(id);
        resolve(approved);
      };
      const onAbort = () => done(false);
      const timer = setTimeout(() => done(false), CONFIRM_TIMEOUT_MS);
      timer.unref?.();
      if (signal.aborted) return done(false);
      signal.addEventListener('abort', onAbort, { once: true });
      this.asked.set(id, (answer) => done((answer.result as { action?: unknown } | undefined)?.action === 'accept'));
      write({ jsonrpc: '2.0', id, method: 'elicitation/create', params: { message: text, requestedSchema: { type: 'object', properties: {} } } });
    });
  }

  /**
   * Serve until `input` ends. Messages are handled concurrently (a slow tool call does not block ping or a
   * cancellation); each response is written as one line.
   */
  serve(input: Readable, output: Writable): Promise<void> {
    const send = (msg: unknown) => {
      output.write(`${JSON.stringify(msg)}\n`);
    };
    this.write = send;
    const pending = new Set<Promise<void>>();
    const lines = readline.createInterface({ input, crlfDelay: Infinity });

    lines.on('line', (line) => {
      if (line.trim() === '') return;
      let decoded: unknown;
      try {
        decoded = JSON.parse(line);
      } catch {
        send(error(null, PARSE_ERROR, 'invalid JSON'));
        return;
      }
      const work = (async () => {
        if (Array.isArray(decoded)) {
          if (decoded.length === 0) return send(error(null, INVALID_REQUEST, 'empty batch'));
          const replies = (await Promise.all(decoded.map((m) => this.handle(m)))).filter((r) => r !== undefined);
          if (replies.length) send(replies);
          return;
        }
        const reply = await this.handle(decoded);
        if (reply) send(reply);
      })().catch((err) => this.opts.log?.(`message failed: ${err instanceof Error ? err.message : String(err)}`));
      pending.add(work);
      void work.finally(() => pending.delete(work));
    });

    return new Promise<void>((resolve) => {
      lines.on('close', () => {
        this.abortAll();
        void Promise.allSettled([...pending]).then(() => resolve());
      });
    });
  }
}
