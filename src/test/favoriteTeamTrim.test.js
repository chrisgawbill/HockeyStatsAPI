const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const { FAVORITE_TEAM_RULES } = require('#platform/favoriteTeamRules.js');
const {
  planFavoriteTeamTrim,
  summarizeTrimPlan,
  runFavoriteTeamTrim,
} = require('#slices/afterActionReports/favoriteTeamTrim.js');

/** A favorite_teams row; `day` is the day of December 2026 it was added. */
function row(userId, league, triCode, tier, day, isPrimary = false) {
  return {
    user_id: userId,
    league,
    team_tri_code: triCode,
    tier,
    is_primary: isPrimary,
    created_at: new Date(Date.UTC(2026, 11, day)),
  };
}

// User 1: five NHL teams, the primary added last, tiers mixed. User 2: at
// the limit. User 3: four AHL teams and two NHL teams.
const ROWS = [
  row(1, 'nhl', 'BOS', 'curious', 1),
  row(1, 'nhl', 'MTL', 'fan', 2),
  row(1, 'nhl', 'OTT', 'diehard', 3),
  row(1, 'nhl', 'BUF', 'fan', 4),
  row(1, 'nhl', 'TOR', 'curious', 5, true),
  row(2, 'nhl', 'DET', 'fan', 1),
  row(2, 'nhl', 'CHI', 'fan', 2),
  row(2, 'nhl', 'NYR', 'fan', 3),
  row(3, 'ahl', 'BEL', 'fan', 1),
  row(3, 'ahl', 'ABB', 'fan', 1),
  row(3, 'ahl', 'HER', 'fan', 2),
  row(3, 'ahl', 'TOR', 'diehard', 3),
  row(3, 'nhl', 'SEA', 'fan', 1),
  row(3, 'nhl', 'VAN', 'fan', 2),
];

test('API-HUB-01 Verify: the trim keeps the primary, then by tier, then the earliest added', () => {
  const plan = planFavoriteTeamTrim(ROWS, FAVORITE_TEAM_RULES);
  assert.deepEqual(plan, [
    // TOR (primary, though curious and newest), OTT (diehard), then of the
    // fans MTL (added before BUF); BUF and the curious BOS go.
    {
      userId: '1',
      league: 'nhl',
      kept: ['TOR', 'OTT', 'MTL'],
      removed: ['BUF', 'BOS'],
    },
    // TOR (diehard), then BEL and ABB added the same day: the tri-code
    // breaks the tie, so ABB stays and HER (added later) goes.
    {
      userId: '3',
      league: 'ahl',
      kept: ['TOR', 'ABB', 'BEL'],
      removed: ['HER'],
    },
  ]);
  assert.deepEqual(summarizeTrimPlan(plan), {
    accounts: 2,
    teamsRemoved: 3,
    byLeague: {
      nhl: { accounts: 1, teamsRemoved: 2 },
      ahl: { accounts: 1, teamsRemoved: 1 },
    },
  });
  assert.deepEqual(
    planFavoriteTeamTrim([...ROWS].reverse(), FAVORITE_TEAM_RULES),
    plan,
    'the row order does not matter',
  );
});

test('API-HUB-01 Verify: the trim follows the rules passed in', () => {
  const rules = {
    teamLimits: { nhl: 1, ahl: 4 },
    primaryLeagues: ['nhl'],
    keepTierOrder: ['curious', 'fan', 'diehard'],
  };
  assert.deepEqual(planFavoriteTeamTrim(ROWS, rules), [
    {
      userId: '1',
      league: 'nhl',
      kept: ['TOR'],
      removed: ['BOS', 'MTL', 'BUF', 'OTT'],
    },
    { userId: '2', league: 'nhl', kept: ['DET'], removed: ['CHI', 'NYR'] },
    { userId: '3', league: 'nhl', kept: ['SEA'], removed: ['VAN'] },
  ]);
  assert.throws(
    () => planFavoriteTeamTrim([row(1, 'pwhl', 'BOS', 'fan', 1)], rules),
    /No favorite team limit for league 'pwhl'/,
  );
});

/** A client that records statements and serves `rows` to the trim's read. */
function recordingTransaction(rows) {
  const statements = [];
  const client = {
    async query(sql, params) {
      statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.includes('FROM favorite_teams')) return { rows };
      return { rows: [], rowCount: 0 };
    },
  };
  return { statements, withTransaction: (callback) => callback(client) };
}

test('API-HUB-01 Verify: a dry run reads in a read-only transaction and writes nothing', async () => {
  const { statements, withTransaction } = recordingTransaction(ROWS);
  const result = await runFavoriteTeamTrim({
    withTransaction,
    rules: FAVORITE_TEAM_RULES,
  });
  assert.equal(result.applied, false);
  assert.deepEqual(result.summary.teamsRemoved, 3);
  assert.equal(statements[0].sql, 'SET TRANSACTION READ ONLY');
  assert.ok(
    statements.every(({ sql }) => !/^(DELETE|INSERT|UPDATE|LOCK)/.test(sql)),
  );
});

test('API-HUB-01 Verify: an applied trim locks, deletes the removed teams and records notices', async () => {
  const { statements, withTransaction } = recordingTransaction(ROWS);
  const result = await runFavoriteTeamTrim({
    withTransaction,
    rules: FAVORITE_TEAM_RULES,
    apply: true,
  });
  assert.equal(result.applied, true);
  assert.match(statements[0].sql, /^LOCK TABLE favorite_teams/);
  const writes = statements.filter(({ sql }) => /^(DELETE|INSERT)/.test(sql));
  assert.deepEqual(
    writes.map(({ sql, params }) => [sql.split(' ')[0], ...params]),
    [
      ['DELETE', '1', 'nhl', ['BUF', 'BOS']],
      ['INSERT', '1', 'nhl', ['TOR', 'OTT', 'MTL'], ['BUF', 'BOS']],
      ['DELETE', '3', 'ahl', ['HER']],
      ['INSERT', '3', 'ahl', ['TOR', 'ABB', 'BEL'], ['HER']],
    ],
  );
});

// Real Postgres: migrations 001-023, seeded accounts, dry run, trim, rerun.
// Runs only with TEST_DATABASE_URL naming a database with "test" in its
// name, because it drops and recreates that database's public schema.
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const testDatabaseName = TEST_DATABASE_URL
  ? new URL(TEST_DATABASE_URL).pathname.slice(1)
  : '';

test(
  'API-HUB-01 Verify: migration 023 and the trim on real Postgres',
  {
    skip: /test/i.test(testDatabaseName)
      ? false
      : 'set TEST_DATABASE_URL to a database whose name contains "test"',
  },
  async () => {
    const { Client } = require('pg');
    const { applyPendingMigrations } = require('#platform/migrate.js');
    const client = new Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    const withTransaction = async (callback) => {
      await client.query('BEGIN');
      try {
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    };
    const log = () => {};
    try {
      await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');

      // Up to 022, then seed the shapes production can hold today.
      const allDir = path.join(__dirname, '..', 'platform', 'migrations');
      const beforeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrations-'));
      for (const file of fs
        .readdirSync(allDir)
        .filter((name) => name < '023')) {
        // A link, not a copy: JS migrations resolve `#platform/*` from the repo.
        fs.symlinkSync(path.join(allDir, file), path.join(beforeDir, file));
      }
      await applyPendingMigrations(client, { migrationsDir: beforeDir, log });
      const userIds = [];
      for (let count = 0; count < 3; count += 1) {
        const { rows } = await client.query(
          'INSERT INTO users DEFAULT VALUES RETURNING id',
        );
        userIds.push(rows[0].id);
      }
      const idFor = (seedUserId) => userIds[seedUserId - 1];
      for (const seed of ROWS) {
        await client.query(
          `INSERT INTO favorite_teams
             (user_id, league, team_tri_code, tier, is_primary, created_at, label, push_muted)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            idFor(seed.user_id),
            seed.league,
            seed.team_tri_code,
            seed.tier,
            seed.is_primary,
            seed.created_at,
            `${seed.team_tri_code} label`,
            seed.team_tri_code === 'NYR',
          ],
        );
      }
      const snapshot = async () =>
        (
          await client.query(
            `SELECT user_id::text, league, team_tri_code, tier, label, push_muted,
                    is_primary, created_at
             FROM favorite_teams ORDER BY user_id, league, team_tri_code`,
          )
        ).rows;
      const before = await snapshot();

      await applyPendingMigrations(client, { migrationsDir: allDir, log });
      assert.deepEqual(
        await snapshot(),
        before,
        'migration 023 changes no rows',
      );

      // One primary per user and league: a second NHL primary is refused,
      // an AHL one beside it is allowed.
      await client.query(
        "UPDATE favorite_teams SET is_primary = true WHERE user_id = $1 AND league = 'ahl' AND team_tri_code = 'BEL'",
        [idFor(3)],
      );
      await client.query(
        "UPDATE favorite_teams SET is_primary = true WHERE user_id = $1 AND league = 'nhl' AND team_tri_code = 'SEA'",
        [idFor(3)],
      );
      await assert.rejects(
        client.query(
          "UPDATE favorite_teams SET is_primary = true WHERE user_id = $1 AND league = 'nhl' AND team_tri_code = 'VAN'",
          [idFor(3)],
        ),
        /favorite_teams_one_primary_per_league/,
      );
      await client.query(
        'UPDATE favorite_teams SET is_primary = false WHERE user_id = $1',
        [idFor(3)],
      );

      const dryRun = await runFavoriteTeamTrim({
        withTransaction,
        rules: FAVORITE_TEAM_RULES,
      });
      assert.deepEqual(dryRun.summary, {
        accounts: 2,
        teamsRemoved: 3,
        byLeague: {
          nhl: { accounts: 1, teamsRemoved: 2 },
          ahl: { accounts: 1, teamsRemoved: 1 },
        },
      });
      assert.deepEqual(await snapshot(), before, 'the dry run changes nothing');

      const applied = await runFavoriteTeamTrim({
        withTransaction,
        rules: FAVORITE_TEAM_RULES,
        apply: true,
      });
      assert.equal(applied.summary.teamsRemoved, 3);
      const after = await snapshot();
      const removed = new Set([
        `${idFor(1)}:nhl:BUF`,
        `${idFor(1)}:nhl:BOS`,
        `${idFor(3)}:ahl:HER`,
      ]);
      assert.deepEqual(
        after,
        before.filter(
          (favorite) =>
            !removed.has(
              `${favorite.user_id}:${favorite.league}:${favorite.team_tri_code}`,
            ),
        ),
        'only the planned teams go; every other row is identical',
      );
      const { rows: notices } = await client.query(
        `SELECT user_id::text, league, kept, removed, dismissed_at
         FROM favorite_team_trim_notices ORDER BY user_id, league`,
      );
      assert.deepEqual(notices, [
        {
          user_id: String(idFor(1)),
          league: 'nhl',
          kept: ['TOR', 'OTT', 'MTL'],
          removed: ['BUF', 'BOS'],
          dismissed_at: null,
        },
        {
          user_id: String(idFor(3)),
          league: 'ahl',
          kept: ['TOR', 'ABB', 'BEL'],
          removed: ['HER'],
          dismissed_at: null,
        },
      ]);

      const rerun = await runFavoriteTeamTrim({
        withTransaction,
        rules: FAVORITE_TEAM_RULES,
        apply: true,
      });
      assert.equal(
        rerun.summary.accounts,
        0,
        'running it again changes nothing',
      );
      assert.deepEqual(await snapshot(), after);
    } finally {
      await client.end();
    }
  },
);
