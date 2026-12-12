#!/usr/bin/env node
/**
 * `pnpm playoff-odds:run`: simulates the playoff odds now and stores the
 * result, as the nightly run does, but at any time of day and with games
 * still live (see `runNow` in the playoff odds service). Uses the API's
 * `.env`, so run it from the project folder on the server. Prints the result
 * as JSON; exits 0 when a run was stored, 1 when it did not run (the reason
 * is printed) and 2 on an error.
 */
require('dotenv').config({
  path: require('path').join(__dirname, '..', '.env'),
  quiet: true,
});

const { createContainer } = require('#composition/container.js');
const { closeDbPool } = require('#platform/pool.js');
const { closeCachePool } = require('#platform/cacheManager.js');

async function main() {
  const { playoffOddsService } = createContainer();
  const result = await playoffOddsService.runNow();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ran && result.reason === 'standings-behind-schedule') {
    console.log(
      'A game just went final and the NHL standings have not caught up yet. Try again in a few minutes.',
    );
  }
  return result.ran ? 0 : 1;
}

main()
  .catch((error) => {
    console.error('Playoff odds run failed:', error.message);
    return 2;
  })
  .then(async (exitCode) => {
    await closeDbPool().catch(() => {});
    await closeCachePool().catch(() => {});
    process.exit(exitCode);
  });
