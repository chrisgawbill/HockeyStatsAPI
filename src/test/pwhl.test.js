const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { parseStatviewBody } = require('#platform/ahlApiClient.js');
const { HOCKEYTECH_LEAGUES } = require('#slices/ahl/hockeytechLeagues.js');
const {
  mapAhlSeasons,
  mapAhlTeams,
  mapAhlRoster,
} = require('#slices/ahl/mappers/ahlMapper.js');
const {
  mapAhlStandings,
  mapAhlTeamSummary,
  mapAhlScheduleGame,
  mapAhlRosterContract,
  mapAhlSkaterSummary,
  mapAhlBoxscore,
  indexTeamsById,
} = require('#slices/ahl/mappers/ahlContractMapper.js');
const { createAhlService, AHL_REPORTS } = require('#slices/ahl/ahlService.js');

// Real HockeyTech payloads recorded 2026-11-15, trimmed and with the key removed.
const readFixtureText = (league, fileName) =>
  fs.readFileSync(path.join(__dirname, 'fixtures', league, fileName), 'utf8');
const readSiteKit = (fileName, league = 'pwhl') =>
  JSON.parse(readFixtureText(league, fileName)).SiteKit;

const PWHL = HOCKEYTECH_LEAGUES.pwhl;

const CACHE_TYPES = {
  SCHEDULE: 'schedule',
  TEAM: 'team',
  ROSTER: 'roster',
  STANDINGS: 'standings',
  STAT_LEADERS: 'stat-leaders',
};

/** Feed stub that serves the PWHL fixtures, or throws for every call when `isDown`. */
function makeFeedStub({ isDown = false } = {}) {
  const fixtureByView = {
    seasons: 'seasons.json',
    teamsbyseason: 'teamsbyseason.json',
    schedule: 'schedule.json',
    roster: 'roster.json',
    statviewtype: 'standings.json',
  };
  return {
    isFeedConfigured: () => true,
    fetchModulekit: async (view) => {
      if (isDown) throw new Error('feed down');
      return readSiteKit(fixtureByView[view]);
    },
    fetchStatview: async (view, params) => {
      if (isDown) throw new Error('feed down');
      return parseStatviewBody(
        readFixtureText('pwhl', `${params.position}.jsonp`),
      )[0];
    },
  };
}

/** In-memory cache stub: serves any stored entry and records every write. */
function makeCacheStub(cachedEntries = new Map()) {
  return {
    CACHE_TYPES,
    cachedEntries,
    getOrFetchCached: async (type, key, fetcher) => {
      const cacheId = `${type}:${key}`;
      if (cachedEntries.has(cacheId)) return cachedEntries.get(cacheId);
      return fetcher();
    },
    writeCache: async (type, key, value) => {
      cachedEntries.set(`${type}:${key}`, value);
    },
  };
}

/** Transaction stub whose client records each SQL statement and its params. */
function makeTransactionStub({ storedReport = null } = {}) {
  const queries = [];
  return {
    queries,
    withTransaction: (callback) =>
      callback({
        query: async (sql, params) => {
          queries.push({ sql: String(sql), params });
          return { rows: storedReport ? [{ payload: storedReport }] : [] };
        },
      }),
  };
}

/** PWHL service; `whenTasksDone()` waits for its background store tasks. */
function makeService({ ahlApi, cache, transaction, currentSeasonId }) {
  const pendingTasks = [];
  const ahlService = createAhlService({
    ahlApi,
    cache,
    seasons: { getCurrentSeasonId: () => currentSeasonId },
    runServiceTask: (label, serviceFn) => {
      pendingTasks.push(serviceFn());
      return null;
    },
    withTransaction: transaction.withTransaction,
    league: PWHL,
  });
  ahlService.whenTasksDone = () => Promise.all(pendingTasks);
  return ahlService;
}

const teamsById = indexTeamsById(readSiteKit('teamsbyseason.json'));
const scheduleGames = readSiteKit('schedule.json').Schedule;

test('API-PWHL-01 Verify: the PWHL seasons map to our season ids; the 2025-26 preseason (from June) is 20252026 with game type 1', () => {
  const seasonsById = new Map(
    mapAhlSeasons(readSiteKit('seasons.json')).map((season) => [
      season.hockeytechSeasonId,
      season,
    ]),
  );
  assert.deepEqual(
    [11, 10, 9, 8, 7].map((id) => [
      seasonsById.get(id).seasonId,
      seasonsById.get(id).gameType,
    ]),
    [
      ['20262027', 2],
      ['20262027', 1],
      ['20252026', 3],
      ['20252026', 2],
      ['20252026', 1],
    ],
  );
  // An exhibition season without an end date falls back to its start date.
  const [fallback] = mapAhlSeasons({
    Seasons: [
      {
        season_id: '99',
        season_name: '2026-27 Preseason',
        playoff: '0',
        start_date: '2026-10-01',
        end_date: '0000-00-00',
      },
    ],
  });
  assert.equal(fallback.seasonId, '20262027');
});

test('API-PWHL-01 Verify: an AHL exhibition season takes its season id from its end date', () => {
  const [exhibition] = mapAhlSeasons({
    Seasons: [
      {
        season_id: '58',
        season_name: '2017-18 Exhibition',
        playoff: '0',
        start_date: '2018-02-13',
        end_date: '2018-09-29',
      },
    ],
  });
  assert.equal(exhibition.seasonId, '20182019');
});

test('API-PWHL-01 Verify: LD and RD map to D in the roster, skater summary and boxscore; raw stored rows keep the feed position', () => {
  const rosterPayload = readSiteKit('roster.json');
  const { players } = mapAhlRosterContract(rosterPayload);
  assert.deepEqual(
    players.map((player) => player.position),
    ['G', 'D', 'C'],
  );
  const stored = mapAhlRoster(rosterPayload, 8, 1);
  assert.equal(stored.players[1].positionCode, 'LD');
  assert.equal(stored.rosterEntries[1].positionCode, 'LD');

  const rightDefender = {
    player_id: '7',
    name: 'Right Defender',
    position: 'RD',
    tp_jersey_number: '5',
  };
  assert.equal(
    mapAhlRosterContract({ Roster: [rightDefender] }).players[0].position,
    'D',
  );

  const skaters = mapAhlSkaterSummary(
    parseStatviewBody(readFixtureText('pwhl', 'skaters.jsonp'))[0],
  );
  assert.deepEqual(
    skaters.map((skater) => skater.position),
    ['F', 'D'],
  );

  const boxscore = mapAhlBoxscore(
    JSON.parse(readFixtureText('pwhl', 'gamesummary.json')),
  );
  for (const side of ['homeTeam', 'awayTeam']) {
    const { forwards, defense } = boxscore.playerByGameStats[side];
    assert.equal(defense.length, 1);
    assert.equal(defense[0].position, 'D');
    assert.ok(forwards.every((skater) => skater.position !== 'D'));
    assert.equal(forwards.length, 2);
  }
});

test('API-PWHL-01 Verify: game 326 is a shootout final in the schedule and the boxscore', () => {
  const [regulation, overtime, shootout] = scheduleGames.map((feedGame) =>
    mapAhlScheduleGame(feedGame, 2, teamsById),
  );
  assert.equal(regulation.periodType, 'REG');
  assert.equal(overtime.periodType, 'OT');
  assert.equal(shootout.gameId, 326);
  assert.equal(shootout.periodType, 'SO');
  assert.equal(shootout.gameState, 'OFF');

  const boxscore = mapAhlBoxscore(
    JSON.parse(readFixtureText('pwhl', 'gamesummary.json')),
  );
  assert.equal(boxscore.periodDescriptor.periodType, 'SO');
  assert.deepEqual(boxscore.gameOutcome, { lastPeriodType: 'SO' });

  // Only "0", empty or missing mean no shootout.
  for (const [shootoutValue, periodType] of [
    ['1', 'SO'],
    ['2', 'SO'],
    ['0', 'REG'],
    ['', 'REG'],
    [undefined, 'REG'],
  ]) {
    assert.equal(
      mapAhlScheduleGame(
        { ...scheduleGames[0], shootout: shootoutValue },
        2,
        teamsById,
      ).periodType,
      periodType,
    );
  }
});

test('API-PWHL-01 Verify: PWHL point percentage is points / (3 x games played); the AHL keeps 2 points a game', () => {
  const standingsPayload = readSiteKit('standings.json');
  const teamsPayload = readSiteKit('teamsbyseason.json');
  const standings = mapAhlStandings(standingsPayload, teamsPayload, {
    pointsPerGame: PWHL.pointsPerGame,
  });
  assert.deepEqual(
    standings.map((row) => [row.teamId, row.pointPctg]),
    [
      ['MTL', 0.68889],
      ['BOS', 0.68889],
    ],
  );
  const [summary] = mapAhlTeamSummary(standingsPayload, 20252026, 3, {
    pointsPerGame: PWHL.pointsPerGame,
  });
  assert.equal(summary.pointPct, 0.68889);
  // Without options the AHL's 2 points a game apply.
  assert.equal(
    mapAhlStandings(standingsPayload, teamsPayload)[0].pointPctg,
    1.03333,
  );

  const ahlStandings = readSiteKit('standings.json', 'ahl');
  assert.equal(
    mapAhlStandings(ahlStandings, {}, { pointsPerGame: 2 })[0].pointPctg,
    0.77778,
  );
  // No games played: the feed's value stays.
  const noGames = {
    Statviewtype: [
      {
        team_id: '1',
        games_played: '0',
        points: '0',
        percentage_full: '0.00000',
      },
      { team_id: '2', points: '0', percentage_full: '0.50000' },
    ],
  };
  assert.deepEqual(
    mapAhlTeamSummary(noGames, 1).map((row) => row.pointPct),
    [0, 0.5],
  );
});

test('mapAhlTeams reads the 8 PWHL teams of 2025-26', () => {
  assert.deepEqual(
    mapAhlTeams(readSiteKit('teamsbyseason.json'))
      .map((team) => team.teamCode)
      .sort(),
    ['BOS', 'MIN', 'MTL', 'NY', 'OTT', 'SEA', 'TOR', 'VAN'],
  );
});

test('API-PWHL-01 Verify: PWHL refresh caches under pwhl: keys and stores under league pwhl', async () => {
  const cache = makeCacheStub();
  const transaction = makeTransactionStub();
  // Season 11 (2026-27 regular) starts 2026-12-04, so only the 2025-26 seasons are current and started.
  const ahlService = makeService({
    ahlApi: makeFeedStub(),
    cache,
    transaction,
    currentSeasonId: '20252026',
  });
  await ahlService.refreshCurrentSeason();
  await ahlService.whenTasksDone();

  const cachedKeys = [...cache.cachedEntries.keys()].map((cacheId) =>
    cacheId.slice(cacheId.indexOf(':') + 1),
  );
  assert.ok(cachedKeys.length > 0);
  assert.ok(
    cachedKeys.every((key) => key.startsWith('pwhl:')),
    cachedKeys.join(),
  );

  assert.ok(transaction.queries.length > 0);
  for (const query of transaction.queries) {
    assert.match(query.sql, /hockeytech_/);
    assert.doesNotMatch(query.sql, /\bahl_/);
    assert.equal(query.params.at(-1), 'pwhl', query.sql);
  }
  const storedReports = transaction.queries
    .filter((query) => query.sql.includes('hockeytech_team_stat_reports'))
    .map((query) => query.params.slice(0, 3));
  // Playoffs (9), regular season (8) and the preseason (7, now filed under 20252026), in feed order.
  assert.deepEqual(
    storedReports,
    [9, 8, 7].flatMap((hockeytechSeasonId) => [
      [hockeytechSeasonId, 0, AHL_REPORTS.STANDINGS],
      [hockeytechSeasonId, 0, AHL_REPORTS.SKATERS],
      [hockeytechSeasonId, 0, AHL_REPORTS.GOALIES],
    ]),
  );
});

test('API-PWHL-01 Verify: with the feed down, PWHL refresh does not throw and cached and stored data are still read', async () => {
  const cache = makeCacheStub();
  await makeService({
    ahlApi: makeFeedStub(),
    cache,
    transaction: makeTransactionStub(),
    currentSeasonId: '20252026',
  }).refreshCurrentSeason();

  const storedStandings = { stored: true };
  const offlineService = makeService({
    ahlApi: makeFeedStub({ isDown: true }),
    cache,
    transaction: makeTransactionStub({ storedReport: storedStandings }),
    currentSeasonId: '20252026',
  });
  await offlineService.refreshCurrentSeason();
  assert.equal((await offlineService.getSchedule(8)).Schedule.length, 3);
  assert.equal(await offlineService.findHockeytechSeasonId('20252026'), 8);
  assert.equal(await offlineService.findHockeytechSeasonId('20252026', 1), 7);
  assert.equal(
    await offlineService.getLeagueReport(8, AHL_REPORTS.STANDINGS),
    storedStandings,
  );
});

test('API-PWHL-01 Verify: PWHL refresh is skipped and writes nothing without a feed key', async () => {
  const transaction = makeTransactionStub();
  const cache = makeCacheStub();
  await makeService({
    ahlApi: { ...makeFeedStub(), isFeedConfigured: () => false },
    cache,
    transaction,
    currentSeasonId: '20252026',
  }).refreshCurrentSeason();
  assert.equal(transaction.queries.length, 0);
  assert.equal(cache.cachedEntries.size, 0);
});
