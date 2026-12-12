#!/usr/bin/env node
/**
 * `pnpm injuries:manual`: manage hand-entered injuries, the fallback to
 * ESPN's injuries list (API-TEAMCARD-05). Uses the API's `.env`; run it from
 * the project folder on the server.
 *
 *   pnpm injuries:manual list [TEAM]
 *   pnpm injuries:manual add TEAM "Player Name" --status out|day-to-day|injured-reserve
 *       [--return YYYY-MM-DD] [--detail "Lower Body"] [--position C|L|R|D|G] [--player-id 8478402]
 *   pnpm injuries:manual remove TEAM "Player Name"
 *
 * An entry replaces ESPN's for the same player and is served alone when
 * ESPN is down. It stops showing once its return date has passed; remove it
 * sooner with `remove`. Adding the same player again replaces the entry.
 */
require('dotenv').config({
  path: require('path').join(__dirname, '..', '.env'),
  quiet: true,
});

const { parseArgs } = require('node:util');
const { createContainer } = require('#composition/container.js');
const { closeDbPool } = require('#platform/pool.js');
const { closeCachePool } = require('#platform/cacheManager.js');

const USAGE = `Usage:
  pnpm injuries:manual list [TEAM]
  pnpm injuries:manual add TEAM "Player Name" --status out|day-to-day|injured-reserve [--return YYYY-MM-DD] [--detail TEXT] [--position C|L|R|D|G] [--player-id ID]
  pnpm injuries:manual remove TEAM "Player Name"`;

function fail(message) {
  const error = new Error(message);
  error.usage = true;
  throw error;
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      status: { type: 'string' },
      return: { type: 'string' },
      detail: { type: 'string' },
      position: { type: 'string' },
      'player-id': { type: 'string' },
    },
  });
  const [command, triCode, name] = positionals;
  const { injuryService } = createContainer();

  if (command === 'list') {
    const rows = await injuryService.listManualInjuries(triCode ?? null);
    if (rows.length === 0) console.log('No manual injuries.');
    for (const row of rows) {
      console.log(
        [
          row.tri_code,
          row.name,
          row.status,
          row.expected_return
            ? `back ${row.expected_return}`
            : 'no return date',
          row.detail ?? '',
        ]
          .filter(Boolean)
          .join(' | '),
      );
    }
    return 0;
  }
  if (command === 'add') {
    if (!triCode || !name || !values.status)
      fail('add needs TEAM, a player name and --status.');
    const playerId = values['player-id'] ? Number(values['player-id']) : null;
    if (playerId !== null && !Number.isInteger(playerId))
      fail('--player-id must be a number.');
    const saved = await injuryService.saveManualInjury({
      triCode,
      name,
      playerId,
      position: values.position ?? null,
      status: values.status,
      detail: values.detail ?? null,
      expectedReturn: values.return ?? null,
    });
    console.log(
      `Saved ${saved.name} (${saved.triCode})${saved.playerId ? `, NHL id ${saved.playerId}` : ', not matched to the NHL roster'}.`,
    );
    return 0;
  }
  if (command === 'remove') {
    if (!triCode || !name) fail('remove needs TEAM and a player name.');
    const removed = await injuryService.removeManualInjury({ triCode, name });
    console.log(removed ? 'Removed.' : 'No such manual entry.');
    return removed ? 0 : 1;
  }
  fail(command ? `Unknown command: ${command}` : 'No command given.');
}

main(process.argv.slice(2))
  .catch((error) => {
    console.error(error.message);
    if (
      error.usage ||
      error.status === 400 ||
      error.code?.startsWith?.('ERR_PARSE_ARGS')
    ) {
      console.error(USAGE);
    }
    return 2;
  })
  .then(async (exitCode) => {
    await closeDbPool().catch(() => {});
    await closeCachePool().catch(() => {});
    process.exit(exitCode);
  });
