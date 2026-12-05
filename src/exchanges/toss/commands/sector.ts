import { InvalidArgumentError, type Command } from 'commander';
import { readCommand } from '../../../core/cli';
import { MARKET_COUNTRIES, SECTOR_ID_PATTERN, SECTOR_RANKING_DURATIONS, SECTOR_RANKING_TYPES } from '../constants';
import { enumArg, run, tossClient, view } from './shared';

function parseSectorId(v: string): string {
  const s = String(v).trim();
  if (!SECTOR_ID_PATTERN.test(s)) throw new InvalidArgumentError(`invalid sectorId "${v}" (see \`toss sector list\`)`);
  return s;
}

const marketOpt = ['-m, --market <market>', 'KR | US', enumArg(MARKET_COUNTRIES, 'market'), 'KR'] as const;

export function registerSector(cmd: Command): void {
  const sector = cmd.command('sector').description('Toss sector taxonomy: tree, detail, constituents, ETFs, rankings');

  readCommand(sector, 'list', 'Every sector (depth 0/1/2 with parentSectorId; cache daily)')
    .action(run(async (opts) => view(opts, await tossClient().listSectors(), (r) => r.sectors)));

  readCommand(sector, 'get <sectorId>', 'Sector profile and 1d…1y change rates for one market')
    .option(...marketOpt)
    .action(run(async (id: string, opts) => tossClient().getSector({ sectorId: parseSectorId(id), marketCountry: opts.market })));

  readCommand(sector, 'stocks <sectorId>', 'Common stocks in the sector (incl. sub-sectors), by market cap')
    .option(...marketOpt)
    .action(
      run(async (id: string, opts) =>
        view(opts, await tossClient().getSectorStocks({ sectorId: parseSectorId(id), marketCountry: opts.market }), (r) => r.stocks),
      ),
    );

  readCommand(sector, 'etfs <sectorId>', 'ETFs classified in the sector')
    .option(...marketOpt)
    .action(
      run(async (id: string, opts) =>
        view(opts, await tossClient().getSectorEtfs({ sectorId: parseSectorId(id), marketCountry: opts.market }), (r) => r.etfs),
      ),
    );

  readCommand(sector, 'rankings', 'Top sectors (depth 0/1) by change rate or trading amount')
    .requiredOption('-t, --type <type>', SECTOR_RANKING_TYPES.join(' | '), enumArg(SECTOR_RANKING_TYPES, 'type'))
    .option(...marketOpt)
    .option('-d, --duration <duration>', SECTOR_RANKING_DURATIONS.join(' | '), enumArg(SECTOR_RANKING_DURATIONS, 'duration'), '1d')
    .action(
      run(async (opts) =>
        view(
          opts,
          await tossClient().getSectorRankings({ type: opts.type, marketCountry: opts.market, duration: opts.duration }),
          (r) => r.rankings,
        ),
      ),
    );
}
