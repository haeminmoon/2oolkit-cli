import type { Command } from 'commander';
import { InvalidArgumentError } from 'commander';
import { readCommand } from '../../../core/cli';
import { isJson } from '../../../core/output';
import type { KiwoomPayload } from '../types';
import { runStream, withStreamOptions } from './stream';
import { client, kaction, runTr, withPaging } from './shared';

/** ka10172 result FIDs (docs). */
const RESULT_FIELDS: Record<string, string> = {
  '9001': 'code',
  '302': 'name',
  '10': 'price',
  '25': 'change_sign',
  '11': 'change',
  '12': 'change_rate',
  '13': 'volume',
  '16': 'open',
  '17': 'high',
  '18': 'low',
};

const ids = (market: string) => (market === 'us' ? { list: 'usa20280', search: 'usa20281' } : { list: 'ka10171', search: 'ka10172' });

function marketOpt(c: Command): Command {
  return c.option('--market <market>', 'domestic (영웅문4 conditions) | us (영웅문Global)', (v) => {
    if (v !== 'domestic' && v !== 'us') throw new InvalidArgumentError('--market must be domestic or us');
    return v;
  }, 'domestic');
}

/** 조건검색 over the WebSocket: formulas are created in 영웅문4 / 영웅문Global and referenced by seq. */
export function registerConditionCommands(root: Command): void {
  const cond = root.command('condition').description('Condition search with saved 영웅문 formulas (조건검색, WebSocket)');

  marketOpt(readCommand(cond, 'list', 'Saved condition formulas: seq and name [ka10171 / usa20280]')).action(
    kaction(async (opts) => {
      const data = await client().call(ids(opts.market).list);
      if (isJson(opts)) return data;
      return (Array.isArray(data.data) ? data.data : []).map((r: unknown) => (Array.isArray(r) ? { seq: String(r[0]).trim(), name: r[1] } : r));
    }),
  );

  withPaging(
    marketOpt(readCommand(cond, 'search <seq>', 'Stocks matching a condition now [ka10172 / usa20281]')).option(
      '--stex <tp>',
      'domestic 거래소구분: K (KRX) | A (통합)',
      'K',
    ),
  ).action(
    kaction(async (seq: string, opts) => {
      const params: Record<string, string> = { seq, search_type: '0' };
      if (opts.market === 'domestic') params.stex_tp = opts.stex;
      const page = await runTr(client(), ids(opts.market).search, params, opts);
      return isJson(opts) ? page.data : decodeRows(page.data);
    }),
  );

  withStreamOptions(
    marketOpt(readCommand(cond, 'watch <seq>', 'Initial matches, then realtime 편입(I)/이탈(D) events as NDJSON [ka10173 / usa20290, stops with ka10174 / usa20291]')).option(
      '--stex <tp>',
      'domestic 거래소구분: K (KRX) | A (통합; one value only)',
      'K',
    ),
  ).action(
    kaction(async (seq: string, opts) => {
      const rt = client().realtime({ market: opts.market, reconnect: false, decode: opts.names });
      return runStream(
        rt,
        opts,
        async () => console.log(JSON.stringify(await rt.conditionWatch(seq, { stexTp: opts.stex }))),
        () => rt.conditionStop(seq),
      );
    }),
  );
}

function decodeRows(data: KiwoomPayload): unknown {
  const rows = Array.isArray(data.data) ? (data.data as Array<Record<string, unknown>>) : [];
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [RESULT_FIELDS[k] ?? k, v])));
}
