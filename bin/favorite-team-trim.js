#!/usr/bin/env node
/**
 * `pnpm favorites:trim`: the one-time trim of favorite teams over the
 * per-league limit (API-HUB-01). Uses the API's `.env`; run it from the
 * project folder on the server.
 *
 *   pnpm favorites:trim            dry run: prints the counts, changes nothing
 *   pnpm favorites:trim --list     dry run, also listing each account's plan
 *   pnpm favorites:trim --apply    trims, after the Product Owner's go
 *
 * Per user and league it keeps, up to the limit in
 * `src/platform/favoriteTeamRules.js`: the primary team, then by fan tier
 * (Diehard, Fan, Curious), then the earliest added. The rest are deleted with
 * their tiers, labels and push mutes, and the web app shows a one-time
 * notice of what was removed. Running it again changes nothing.
 *
 * Exit 0 on success, 2 on bad arguments or an error.
 */
require('dotenv').config({
  path: require('path').join(__dirname, '..', '.env'),
  quiet: true,
});

const { parseArgs } = require('node:util');
const { withTransaction, closeDbPool } = require('#platform/pool.js');
const { FAVORITE_TEAM_RULES } = require('#platform/favoriteTeamRules.js');
const {
  runFavoriteTeamTrim,
} = require('#slices/afterActionReports/favoriteTeamTrim.js');

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      apply: { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
    },
  });
  const { applied, summary, plan } = await runFavoriteTeamTrim({
    withTransaction,
    rules: FAVORITE_TEAM_RULES,
    apply: values.apply,
  });
  const output = {
    mode: applied ? 'applied' : 'dry run (nothing changed)',
    teamLimits: FAVORITE_TEAM_RULES.teamLimits,
    ...summary,
  };
  if (values.list) {
    output.plan = plan.map(({ userId, league, kept, removed }) => ({
      userId,
      league,
      kept,
      removed,
    }));
  }
  console.log(JSON.stringify(output, null, 2));
  return 0;
}

main(process.argv.slice(2))
  .catch((error) => {
    console.error(error.message);
    console.error('Usage: pnpm favorites:trim [--list] [--apply]');
    return 2;
  })
  .then(async (exitCode) => {
    await closeDbPool().catch(() => {});
    process.exit(exitCode);
  });
