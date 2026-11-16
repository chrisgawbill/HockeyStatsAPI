const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const express = require('express');

const { request } = require('./testApp.js');
const { parseStatviewBody } = require('#platform/ahlApiClient.js');
const { HOCKEYTECH_LEAGUES } = require('#slices/ahl/hockeytechLeagues.js');
const { createAhlService } = require('#slices/ahl/ahlService.js');
const { createAhlReadService } = require('#slices/ahl/ahlReadService.js');
const { createStandingsRouter } = require('#presentation/routes/standings.js');
const { createScheduleRouter } = require('#presentation/routes/schedule.js');
const { createTeamRouter } = require('#presentation/routes/team.js');
const { createPlayerRouter } = require('#presentation/routes/player.js');

// Real HockeyTech payloads recorded 2026-11-15, trimmed and with the key removed.
const FIXTURE_DIR = path.join(__dirname, 'fixtures/pwhl');
const readFixtureText = (fileName) =>
  fs.readFileSync(path.join(FIXTURE_DIR, fileName), 'utf8');
const readSiteKit = (fileName) => JSON.parse(readFixtureText(fileName)).SiteKit;

const SEASON = 'league=pwhl&season=20252026';

/** Feed stub serving the PWHL fixtures; records each call's view and params. */
function makeFeedStub() {
  const calls = [];
  const fixtureByView = {
    seasons: 'seasons.json',
    teamsbyseason: 'teamsbyseason.json',
    schedule: 'schedule.json',
    roster: 'roster.json',
    statviewtype: 'standings.json',
  };
  return {
    calls,
    isFeedConfigured: () => true,
    fetchModulekit: async (view, params) => {
      calls.push({ view, params });
      return readSiteKit(fixtureByView[view]);
    },
    fetchStatview: async (view, params) => {
      calls.push({ view, params });
      return parseStatviewBody(readFixtureText(`${params.position}.jsonp`))[0];
    },
    fetchGameSummary: async (gameId) => {
      calls.push({ view: 'gameSummary', params: { gameId } });
      return JSON.parse(readFixtureText('gamesummary.json'));
    },
  };
}

/** PWHL read service over the real service, with the feed stubbed and nothing stored. */
function makePwhlReadService() {
  const ahlApi = makeFeedStub();
  const cacheKeys = [];
  const ahlService = createAhlService({
    ahlApi,
    cache: {
      CACHE_TYPES: {
        SCHEDULE: 'schedule',
        TEAM: 'team',
        ROSTER: 'roster',
        PLAYER: 'player',
        STANDINGS: 'standings',
        STAT_LEADERS: 'stat-leaders',
      },
      getOrFetchCached: async (type, key, fetcher) => {
        cacheKeys.push(key);
        return fetcher();
      },
      readCache: async () => null,
      writeCache: async () => {},
    },
    seasons: { getCurrentSeasonId: () => '20252026' },
    runServiceTask: () => {},
    withTransaction: (callback) =>
      callback({ query: async () => ({ rows: [] }) }),
    league: HOCKEYTECH_LEAGUES.pwhl,
  });
  return {
    ahlApi,
    cacheKeys,
    pwhlReadService: createAhlReadService({
      ahlService,
      league: HOCKEYTECH_LEAGUES.pwhl,
    }),
  };
}

/** NHL service stub: every method answers `{ nhl: <method name> }`. */
function makeNhlStub() {
  return new Proxy(
    {},
    { get: (target, method) => async () => ({ nhl: method }) },
  );
}

/** The four league-capable routers on one app, NHL services stubbed. */
function makeApp() {
  const { ahlApi, cacheKeys, pwhlReadService } = makePwhlReadService();
  const nhl = makeNhlStub();
  const services = {
    hockeytechReadServices: { pwhl: pwhlReadService },
    standingsService: nhl,
    scheduleService: nhl,
    teamService: nhl,
    rosterService: nhl,
    lineService: nhl,
    playerStatsService: nhl,
    statLeaderService: nhl,
  };
  const app = express();
  app.use('/standings', createStandingsRouter(services));
  app.use('/schedule', createScheduleRouter(services));
  app.use('/team', createTeamRouter(services));
  app.use('/player', createPlayerRouter(services));
  app.use((error, req, res, next) => {
    res.status(error.status || 500).json({ error: error.message });
  });
  return { app, ahlApi, cacheKeys };
}

test('API-PWHL-01 Verify: every league=pwhl read route answers 200 in the AHL shape with league pwhl', async () => {
  const { app, ahlApi, cacheKeys } = makeApp();
  const routes = [
    '/standings',
    '/schedule',
    '/schedule/326',
    '/team/3',
    '/team/roster/BOS',
    '/team/schedule/MTL',
    '/player/skater/summary',
    '/player/goalie/summary',
    '/player/skater/statLeaders/points',
    '/player/goalie/statLeaders/wins',
  ];
  for (const route of routes) {
    const { status, body } = await request(app, `${route}?${SEASON}`);
    assert.equal(status, 200, route);
    const rows = Array.isArray(body) ? body : [body];
    assert.ok(rows.length > 0, route);
    assert.ok(
      rows.every((row) => row.league === 'pwhl'),
      route,
    );
    assert.equal(body.nhl, undefined, route);
  }
  const version = await request(app, '/player/stats/version?league=pwhl');
  assert.equal(version.status, 200);
  assert.equal(version.body.league, 'pwhl');
  assert.ok('version' in version.body);

  assert.ok(ahlApi.calls.length > 0);
  assert.ok(cacheKeys.length > 0);
  assert.ok(
    cacheKeys.every((key) => key.startsWith('pwhl:')),
    cacheKeys.join(),
  );
});

test('API-PWHL-01 Verify: ?season=20252026 resolves to HockeyTech season 8 (the fixture keeps two of its 8 teams)', async () => {
  const { app, ahlApi } = makeApp();
  const { body } = await request(app, `/standings?${SEASON}`);
  assert.equal(body.league, 'pwhl');
  assert.deepEqual(
    body.standings.map((row) => row.teamId),
    ['MTL', 'BOS'],
  );
  assert.ok(
    ahlApi.calls.some(
      (call) => call.view === 'statviewtype' && call.params.season_id === 8,
    ),
  );
  assert.deepEqual(
    (await request(app, '/standings?league=pwhl&season=19001901')).body,
    { standings: [], league: 'pwhl' },
  );
});

test('API-PWHL-01 Verify: PWHL defenders are D in the roster, skater summary and boxscore defense', async () => {
  const { app, ahlApi } = makeApp();
  const roster = (await request(app, `/team/roster/BOS?${SEASON}`)).body;
  assert.deepEqual(
    roster.players.map((player) => player.position),
    ['G', 'D', 'C'],
  );
  const rosterCall = ahlApi.calls.find((call) => call.view === 'roster');
  assert.equal(rosterCall.params.team_id, '1');
  assert.equal((await request(app, `/team/roster/XXX?${SEASON}`)).status, 404);

  const skaters = (await request(app, `/player/skater/summary?${SEASON}`)).body;
  assert.equal(skaters.find((skater) => skater.playerId === 12).position, 'D');

  const { body } = await request(app, '/schedule/326?league=pwhl');
  for (const side of ['homeTeam', 'awayTeam']) {
    const { forwards, defense } = body.playerByGameStats[side];
    assert.equal(defense.length, 1);
    assert.ok(defense.every((skater) => skater.position === 'D'));
    assert.ok(forwards.every((skater) => skater.position !== 'D'));
  }
});

test('API-PWHL-01 Verify: game 326 is a shootout final in the schedule and boxscore', async () => {
  const { app } = makeApp();
  const { body } = await request(app, `/schedule?${SEASON}`);
  const game = body.games.find((scheduled) => scheduled.gameId === 326);
  assert.equal(game.periodType, 'SO');
  assert.equal(game.gameState, 'OFF');
  assert.equal(
    body.games.find((scheduled) => scheduled.gameId === 327).periodType,
    'OT',
  );

  const boxscore = (await request(app, '/schedule/326?league=pwhl')).body;
  assert.equal(boxscore.league, 'pwhl');
  assert.equal(boxscore.periodDescriptor.periodType, 'SO');
  assert.deepEqual(boxscore.gameOutcome, { lastPeriodType: 'SO' });
  assert.equal((await request(app, '/schedule/abc?league=pwhl')).status, 404);

  const teamSchedule = await request(app, `/team/schedule/MTL?${SEASON}`);
  // The stub serves the same schedule for each of the season's three HockeyTech seasons.
  assert.deepEqual(
    [...new Set(teamSchedule.body.games.map((scheduled) => scheduled.gameId))],
    [326],
  );
});

test('API-PWHL-01 Verify: Montreal point percentage is 0.68889 on the standings and team summary', async () => {
  const { app } = makeApp();
  const standings = (await request(app, `/standings?${SEASON}`)).body;
  assert.equal(standings.standings[0].pointPctg, 0.68889);
  const summary = (await request(app, `/team/3?${SEASON}`)).body;
  assert.equal(summary.total, 1);
  assert.equal(summary.data[0].pointPct, 0.68889);
  assert.equal(summary.data[0].teamId, 3);
  assert.equal(summary.data[0].seasonId, 20252026);
});

test('API-PWHL-01 Verify: NHL-only routes are a 404 for league=pwhl', async () => {
  const { app, ahlApi } = makeApp();
  for (const route of [
    '/team/lines/BOS',
    '/schedule/landing/326',
    '/schedule/playbyplay/326',
    '/player/skater/corsi',
    '/player/skater/faceoffs',
  ]) {
    const response = await request(app, `${route}?league=pwhl`);
    assert.equal(response.status, 404, route);
  }
  assert.equal(ahlApi.calls.length, 0);
});
