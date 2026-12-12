#!/usr/bin/env node
/**
 * `pnpm prospects:reference`: manage the prospect ranking's reference tables
 * (API-TEAMCARD-07, migration 021). Uses the API's `.env`; run it from the
 * project folder on the server. The API picks changes up within 5 minutes.
 *
 *   pnpm prospects:reference list [factors|conferences|settings|benchmarks]
 *   pnpm prospects:reference check
 *   pnpm prospects:reference set-factor LEAGUE FACTOR --source "Who, where, when" [--verified] [--notes TEXT]
 *   pnpm prospects:reference set-conference "SCHOOL" CONFERENCE
 *   pnpm prospects:reference set-setting NAME VALUE [--notes TEXT]
 *   pnpm prospects:reference set-benchmark "NAME" LEAGUE POINTS_PER_GAME --target good|great|exceptional [--notes TEXT]
 *   pnpm prospects:reference remove factor|conference|setting|benchmark KEY
 *
 * LEAGUE is the NHL API's league name (OHL, AHL, ...) or, for NCAA, the
 * conference (NCHC, Hockey East, ...). SCHOOL is the club name as the NHL
 * API gives it (for example "Univ. of Denver"). Removing a setting returns
 * it to the code's default.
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
  pnpm prospects:reference list [factors|conferences|settings|benchmarks]
  pnpm prospects:reference check
  pnpm prospects:reference set-factor LEAGUE FACTOR --source TEXT [--verified] [--notes TEXT]
  pnpm prospects:reference set-conference "SCHOOL" CONFERENCE
  pnpm prospects:reference set-setting NAME VALUE [--notes TEXT]
  pnpm prospects:reference set-benchmark "NAME" LEAGUE POINTS_PER_GAME --target good|great|exceptional [--notes TEXT]
  pnpm prospects:reference remove factor|conference|setting|benchmark KEY`;

const LIST_FORMATS = {
  factors: (row) =>
    `${row.league} | ${row.factor} | ${row.verified ? 'verified' : 'not verified'} | ${row.source}`,
  conferences: (row) => `${row.conference} | ${row.school}`,
  settings: (row) =>
    `${row.name} = ${row.value}${row.notes ? ` | ${row.notes}` : ''}`,
  benchmarks: (row) =>
    `${row.name} | ${row.league} ${row.points_per_game} ppg | target ${row.target}`,
};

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
      source: { type: 'string' },
      notes: { type: 'string' },
      target: { type: 'string' },
      verified: { type: 'boolean' },
    },
  });
  const [command, first, second, third] = positionals;
  const { prospectService } = createContainer();

  if (command === 'list') {
    const kinds = first ? [first] : Object.keys(LIST_FORMATS);
    if (!kinds.every((kind) => LIST_FORMATS[kind]))
      fail(`Unknown list ${first}.`);
    const reference = await prospectService.listReference();
    for (const kind of kinds) {
      console.log(`${kind} (${reference[kind].length}):`);
      for (const row of reference[kind])
        console.log(`  ${LIST_FORMATS[kind](row)}`);
    }
    return 0;
  }
  if (command === 'check') {
    const results = await prospectService.checkBenchmarks();
    if (results.length === 0) console.log('No benchmarks.');
    for (const result of results) {
      const scored =
        result.score == null
          ? 'no factor for this league'
          : `${result.score} (${result.band ?? 'below good'})`;
      console.log(
        `${result.meetsTarget ? 'OK  ' : 'MISS'} ${result.name}: ${scored}, target ${result.target}`,
      );
    }
    return results.every((result) => result.meetsTarget) ? 0 : 1;
  }
  if (command === 'set-factor') {
    if (!first || !second) fail('set-factor needs LEAGUE and FACTOR.');
    const row = await prospectService.setLeagueFactor({
      league: first,
      factor: second,
      source: values.source,
      verified: values.verified,
      notes: values.notes,
    });
    console.log(`Saved ${row.league} = ${row.factor}.`);
    return 0;
  }
  if (command === 'set-conference') {
    if (!first || !second) fail('set-conference needs SCHOOL and CONFERENCE.');
    const row = await prospectService.setConference({
      school: first,
      conference: second,
    });
    console.log(`Saved ${row.school}: ${row.conference}.`);
    return 0;
  }
  if (command === 'set-setting') {
    if (!first || second == null) fail('set-setting needs NAME and VALUE.');
    const row = await prospectService.setScoreSetting({
      name: first,
      value: second,
      notes: values.notes ?? null,
    });
    console.log(`Saved ${row.name} = ${row.value}.`);
    return 0;
  }
  if (command === 'set-benchmark') {
    if (!first || !second || !third)
      fail('set-benchmark needs NAME, LEAGUE and POINTS_PER_GAME.');
    const row = await prospectService.setBenchmark({
      name: first,
      league: second,
      pointsPerGame: third,
      target: values.target,
      notes: values.notes ?? null,
    });
    console.log(`Saved benchmark ${row.name}.`);
    return 0;
  }
  if (command === 'remove') {
    if (!first || !second) fail('remove needs a kind and a KEY.');
    const removed = await prospectService.removeReference(first, second);
    console.log(removed ? 'Removed.' : 'No such entry.');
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
