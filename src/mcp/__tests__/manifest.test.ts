import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { writeEnabledByEnv } from '../../commands/mcp';
import { createTools } from '../tools';
import { demoCatalog, fakeRunner } from './fixture';

/** The Claude Desktop extension manifest (`mcpb/manifest.json`) must describe the server that is actually shipped. */
const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../mcpb/manifest.json'), 'utf8')) as {
  tools: Array<{ name: string }>;
  server: { type: string; entry_point: string; mcp_config: { command: string; args: string[]; env: Record<string, string> } };
  user_config: Record<string, { type: string; default?: unknown; sensitive?: boolean; required?: boolean }>;
  compatibility: { platforms: string[] };
};

describe('Claude Desktop extension manifest', () => {
  it('lists exactly the tools the server can expose', () => {
    const tools = createTools({ catalog: demoCatalog(), run: fakeRunner().run, allowWrite: true, timeoutMs: 1, listExchanges: () => [], audit: () => undefined, keySetup: async () => ({ expiresInMinutes: 10, pageLoaded: true }), bots: true });
    expect(manifest.tools.map((t) => t.name).sort()).toEqual(tools.map((t) => t.name).sort());
  });

  it('starts `2oolkit mcp` from the bundled file, read-only unless the user turns orders on', () => {
    expect(manifest.server).toMatchObject({ type: 'node', entry_point: 'server/index.js', mcp_config: { command: 'node', args: ['${__dirname}/server/index.js', 'mcp'] } });
    expect(manifest.server.mcp_config.env).toEqual({ TOOLKIT_MCP_ALLOW_WRITE: '${user_config.allow_write}' });
    expect(manifest.user_config.allow_write).toMatchObject({ type: 'boolean', default: false, required: false });
    // What the host substitutes for the switch, and what is left when it substitutes nothing.
    expect(writeEnabledByEnv({ TOOLKIT_MCP_ALLOW_WRITE: 'true' })).toBe(true);
    expect(writeEnabledByEnv({ TOOLKIT_MCP_ALLOW_WRITE: 'false' })).toBe(false);
    expect(writeEnabledByEnv(manifest.server.mcp_config.env)).toBe(false);
  });

  it('never asks the host for a key: keys are registered on the page of `2oolkit setup`, into this machine’s own store', () => {
    expect(Object.keys(manifest.user_config)).toEqual(['allow_write']);
    expect(Object.values(manifest.user_config).some((c) => c.sensitive)).toBe(false);
  });

  it('is offered only where keys go to a secret store of the operating system: macOS (Keychain) and Windows (data protection)', () => {
    // Linux keeps keys in the 0600 config file; add it here only together with a store there.
    expect(manifest.compatibility.platforms).toEqual(['darwin', 'win32']);
  });
});
