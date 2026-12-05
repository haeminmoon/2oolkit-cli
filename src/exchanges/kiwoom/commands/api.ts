import type { Command } from 'commander';
import { confirmWrite, parseJson, readCommand, withWrite, writeCommand } from '../../../core/cli';
import { maskSecret } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { isJson } from '../../../core/output';
import { checkParams, findEndpoint, listEndpoints, type KiwoomEndpoint } from '../endpoints';
import { SPEC_INFO } from '../endpoints.data';
import { asObject, choice, client, envNote, ID, kaction, present, runTr, settings, withPaging } from './shared';

/** Validate a body against the documented fields (offline) — catches 1511/1517 before sending. */
export function validateParams(ep: KiwoomEndpoint, params: Record<string, unknown>): void {
  const { missing, unknown } = checkParams(ep, params);
  if (missing.length) {
    const list = missing.map((f) => `${f.name} (${f.label}${f.description ? `: ${f.description.slice(0, 80)}` : ''})`).join('; ');
    throw new ActionableError(`${ep.id} ${ep.name}: missing required field(s): ${list}`, `2oolkit kiwoom spec show ${ep.id}`);
  }
  if (unknown.length) {
    throw new ActionableError(
      `${ep.id} ${ep.name}: undocumented field(s): ${unknown.join(', ')} (documented: ${ep.fields.map((f) => f.name).join(', ') || 'none'})`,
      'fix the names, or add --no-validate to send them anyway',
    );
  }
}

export function registerApiCommands(root: Command): void {
  // ── api: any TR by api-id ──
  withPaging(
    withWrite(
      root
        .command('api <apiId>')
        .description(
          `Call any of the ${SPEC_INFO.endpoints - 2} documented TRs by api-id or method name (e.g. ka10001, getDomesticStockInfo). Read TRs run directly; write TRs (orders, reservations, FX): dry run unless --yes`,
        ),
    )
      .option('--params <json>', 'native request body as JSON, e.g. {"stk_cd":"005930"}', (v) => parseJson(v, 'params'))
      .option('--no-validate', 'skip the offline required/unknown field check'),
  ).action(
    kaction(async (apiId: string, opts) => {
      const ep = findEndpoint(apiId);
      if (!ep) throw new ActionableError(`Unknown api-id "${apiId}"`, `2oolkit kiwoom spec list --search ${apiId}`);
      if (ep.market === 'auth') throw new ActionableError(`${ep.id} is the OAuth endpoint`, '2oolkit kiwoom auth token  /  2oolkit kiwoom auth revoke');
      const params = asObject(opts.params);
      if (opts.validate) validateParams(ep, params);
      if (ep.write && !confirmWrite(opts, { exchange: ID, action: `api.${ep.id}`, request: { apiId: ep.id, path: ep.path, body: params }, note: envNote(ep.name) })) {
        return undefined;
      }
      if (ep.deprecated) console.error(`warning: ${ep.id} is ${ep.deprecated}`);
      const page = await runTr(client(), ep.id, params, opts);
      return present(page.data, opts, ep.lists[0]);
    }),
  );

  // ── spec: offline TR catalogue ──
  const spec = root.command('spec').description('Browse the TR table generated from the official API guide (offline)');
  readCommand(spec, 'list', `List TRs (${SPEC_INFO.endpoints} documented endpoints)`)
    .option('--market <m>', 'domestic | us | auth', choice({ domestic: 'domestic', us: 'us', auth: 'auth' }, 'market'))
    .option('--category <c>', 'account, stock-info, market, chart, ranking, sector, order, credit-order, fractional, condition, etf, elw, theme, lending, short-sale, institution, watchlist, fx, research — or Korean menu text')
    .option('--search <text>', 'match id, method name, Korean name or field names')
    .option('--writes', 'state-changing TRs only')
    .action(
      kaction(async (opts) =>
        listEndpoints({ market: opts.market, category: opts.category, search: opts.search, writesOnly: opts.writes }).map((e) => ({
          id: e.id,
          name: e.name,
          method: e.fn,
          category: e.category,
          market: e.market,
          path: e.path,
          ...(e.write ? { write: true } : {}),
          ...(e.transport === 'ws' ? { transport: 'ws' } : {}),
          ...(e.deprecated ? { deprecated: true } : {}),
        })),
      ),
    );

  readCommand(spec, 'show <apiId>', 'Request fields of one TR (name, label, required, allowed values)').action(
    kaction(async (apiId: string, opts) => {
      const ep = findEndpoint(apiId);
      if (!ep) throw new ActionableError(`Unknown api-id "${apiId}"`, `2oolkit kiwoom spec list --search ${apiId}`);
      if (isJson(opts)) return ep;
      console.log(`${ep.id}  ${ep.name}  (${ep.menu})${ep.write ? '  — WRITE' : ''}`);
      console.log(`POST ${ep.path}${ep.transport === 'ws' ? `  (WebSocket, trnm ${ep.trnm})` : ''}   method: client.${ep.fn}()`);
      if (ep.rateLimit) console.log(`call limit: ${ep.rateLimit}`);
      if (ep.deprecated) console.log(`note: ${ep.deprecated}`);
      if (ep.summary) console.log(ep.summary);
      if (ep.lists.length) console.log(`response lists: ${ep.lists.join(', ')}`);
      const rows = ep.fields.flatMap((f) => [f, ...(f.children ?? []).map((c) => ({ ...c, name: `${f.name}[].${c.name}` }))]);
      return rows.length
        ? rows.map((f) => ({ field: f.name, label: f.label, required: f.required ? 'Y' : '', description: f.description }))
        : '(no request fields)';
    }),
  );

  // ── raw: escape hatch for TRs not (yet) in the table ──
  writeCommand(root, 'raw <method> <path>', 'POST any Kiwoom path with an api-id (always token-authenticated; every Kiwoom TR is a POST)')
    .requiredOption('--api-id <id>', 'api-id header, e.g. ka10001')
    .option('--params <json>', 'JSON body', (v) => parseJson(v, 'params'))
    .option('--private', 'accepted for interface parity — Kiwoom TRs always carry the token')
    .option('--next-key <key>', 'continuation key (sends cont-yn: Y)')
    .action(
      kaction(async (method: string, path: string, opts) => {
        if (method.toUpperCase() !== 'POST') throw new ActionableError('Kiwoom TRs are POST only', `2oolkit kiwoom raw POST ${path} --api-id ${opts.apiId}`);
        const params = asObject(opts.params);
        const known = findEndpoint(opts.apiId);
        if (!confirmWrite(opts, { exchange: ID, action: 'raw', request: { method: 'POST', path, apiId: opts.apiId, body: params }, note: envNote(known ? `${known.id} ${known.name}${known.write ? ' (WRITE)' : ''}` : 'undocumented api-id') })) {
          return undefined;
        }
        const page = await client().requestPath(path, opts.apiId, params, opts.nextKey ? { contYn: 'Y', nextKey: opts.nextKey } : {}, { write: known?.write ?? true });
        if (page.contYn) console.error(`more data: add --next-key ${page.nextKey}`);
        return present(page.data, opts, known?.lists[0]);
      }),
    );

  // ── auth: au10001 / au10002 ──
  const auth = root.command('auth').description('Access token: status, re-issue, revoke (OAuth au10001 / au10002)');
  readCommand(auth, 'token', 'Show the cached token (masked); --refresh issues a new one [au10001]')
    .option('--refresh', 'discard the cached token and issue a new one')
    .action(
      kaction(async (opts) => {
        const c = client();
        let source = 'cache';
        if (opts.refresh) {
          await c.clearToken();
          await c.issueToken();
          source = 'issued';
        }
        let t = await c.getCachedToken();
        if (!t) {
          t = await c.issueToken();
          source = 'issued';
        }
        return {
          env: c.env,
          source,
          token: maskSecret(t.token),
          tokenType: t.tokenType,
          expiresDt: t.expiresDt,
          expiresAt: new Date(t.expiresAt).toISOString(),
          valid: Date.now() < t.expiresAt,
        };
      }),
    );

  writeCommand(auth, 'revoke', 'Revoke the cached access token [au10002]').action(
    kaction(async (opts) => {
      if (!confirmWrite(opts, { exchange: ID, action: 'auth.revoke', request: { path: '/oauth2/revoke', body: { appkey: '***', secretkey: '***', token: '<cached token>' } }, note: `env ${settings().env}` })) {
        return undefined;
      }
      return client().revokeToken();
    }),
  );
}
