const assert = require('node:assert/strict');
const { test } = require('node:test');

const { makeTestApp, request } = require('./testApp.js');
const {
  ageOn,
  selectYoungCore,
  mapLast10,
} = require('#slices/youngCore/mappers/youngCoreMapper.js');
const {
  createYoungCoreService,
} = require('#slices/youngCore/youngCoreService.js');
const { createTeamRouter } = require('#presentation/routes/team.js');

// Live NHL game logs saved 2026-12-13 (season 20262027, regular season),
// trimmed to the fields read plus a few for context.
const HUTSON = require('./fixtures/youngCore/game_log_8483457_hutson.json');
const DEMIDOV = require('./fixtures/youngCore/game_log_8484984_demidov.json');
const FOWLER = require('./fixtures/youngCore/game_log_8484170_fowler.json');

const SEASON = '20262027';
const SEASON_START = '2026-09-29';

const ROSTER = {
  players: [
    { id: 8483457, position: 'D', birthDate: '2004-02-14' }, // Hutson, 22
    { id: 8476981, position: 'R', birthDate: '1994-05-07' }, // Anderson, 32
    { id: 8484984, position: 'R', birthDate: '2005-12-10' }, // Demidov, 20
    { id: 8484170, position: 'G', birthDate: '2004-11-24' }, // Fowler, 21
    { id: 9000001, position: 'C', birthDate: '2000-09-29' }, // 26 that day
    { id: 9000002, position: 'C', birthDate: '2000-09-30' }, // 25 that day
    { id: 9000003, position: 'C', birthDate: null },
  ],
};

function httpError(status) {
  const error = new Error(`HTTP ${status}`);
  error.response = { status };
  return error;
}

/** A young core service on stubbed NHL, roster and season index. */
function createHarness({ gameLogs = {}, seasonStart = SEASON_START } = {}) {
  const calls = [];
  const cacheKeys = [];
  const service = createYoungCoreService({
    nhlApi: {
      axiosNhl: {
        async get(path) {
          calls.push(path);
          const id = Number(path.split('/')[2]);
          const log = gameLogs[id];
          if (log === undefined) throw httpError(404);
          if (log instanceof Error) throw log;
          return { data: log };
        },
      },
    },
    cache: {
      CACHE_TYPES: { PLAYER: 'player' },
      async getOrFetchCached(type, key, fetcher) {
        cacheKeys.push(`${type}:${key}`);
        return fetcher();
      },
    },
    rosterService: { getRoster: async () => ROSTER },
    standingsService: { getSeasonStartDate: async () => seasonStart },
  });
  return { service, calls, cacheKeys };
}

test('API-TEAMCARD-08 Verify: age on the season start, 25 vs 26 on the cut-off', () => {
  assert.equal(ageOn('2000-09-29', SEASON_START), 26, 'birthday that day');
  assert.equal(ageOn('2000-09-30', SEASON_START), 25, 'birthday next day');
  assert.equal(ageOn(null, SEASON_START), null);
  assert.deepEqual(
    selectYoungCore(ROSTER.players, SEASON_START).map((player) => player.id),
    [8483457, 8484984, 8484170, 9000002],
    'over 25 and no birth date left out; roster order kept',
  );
});

test('API-TEAMCARD-08 Verify: last-10 totals match the saved game logs', () => {
  // Hutson's 10 games from 2026-11-23 to 2026-12-12: 1 goal, 7 assists.
  assert.deepEqual(mapLast10(HUTSON, false), {
    gamesPlayed: 10,
    goals: 1,
    assists: 7,
    points: 8,
  });
  // Demidov has played 5 games: what exists, with the real games played.
  assert.deepEqual(mapLast10(DEMIDOV, false), {
    gamesPlayed: 5,
    goals: 1,
    assists: 1,
    points: 2,
  });
  // Fowler, a goalie: 260 shots and 30 goals against in his last 10.
  assert.deepEqual(mapLast10(FOWLER, true), {
    gamesPlayed: 10,
    saves: 230,
    shotsAgainst: 260,
  });
  // The newest games count, whatever the payload's order.
  const shuffled = { gameLog: [...HUTSON.gameLog].reverse() };
  assert.deepEqual(mapLast10(shuffled, false), mapLast10(HUTSON, false));
  assert.deepEqual(mapLast10({}, false), {
    gamesPlayed: 0,
    goals: 0,
    assists: 0,
    points: 0,
  });
});

test('API-TEAMCARD-08 Verify: the service serves the young core with cached game logs', async () => {
  const harness = createHarness({
    gameLogs: {
      8483457: HUTSON,
      8484984: DEMIDOV,
      8484170: FOWLER,
      9000002: httpError(500),
    },
  });
  const result = await harness.service.getYoungCoreRecent('mtl', SEASON);
  assert.deepEqual(result, {
    players: [
      { playerId: 8483457, last10: mapLast10(HUTSON, false) },
      { playerId: 8484984, last10: mapLast10(DEMIDOV, false) },
      { playerId: 8484170, last10: mapLast10(FOWLER, true) },
      { playerId: 9000002, last10: null },
    ],
  });
  assert.deepEqual(
    harness.calls.sort(),
    [8483457, 8484170, 8484984, 9000002]
      .map((id) => `/player/${id}/game-log/${SEASON}/2`)
      .sort(),
    'one game log call per young player, none for the others',
  );
  assert.ok(
    harness.cacheKeys.every((key) => key.startsWith('player:game-log_')),
    'game logs go through the daily player cache',
  );
});

test('API-TEAMCARD-08 Verify: no game log yet means no games', async () => {
  const harness = createHarness({ gameLogs: { 8483457: HUTSON } });
  const result = await harness.service.getYoungCoreRecent('MTL', SEASON);
  assert.deepEqual(result.players[1], {
    playerId: 8484984,
    last10: { gamesPlayed: 0, goals: 0, assists: 0, points: 0 },
  });
  assert.deepEqual(result.players[2].last10, {
    gamesPlayed: 0,
    saves: 0,
    shotsAgainst: 0,
  });
});

test('API-TEAMCARD-08 Verify: an unknown season start falls back to October 1', async () => {
  const harness = createHarness({ seasonStart: null });
  const ids = (
    await harness.service.getYoungCoreRecent('MTL', SEASON)
  ).players.map((player) => player.playerId);
  // On 2026-10-01 the player born 2000-09-30 is 26.
  assert.deepEqual(ids, [8483457, 8484984, 8484170]);
});

test('API-TEAMCARD-08 Verify: GET /team/young-core-recent/:triCode', async () => {
  const harness = createHarness({
    gameLogs: { 8483457: HUTSON, 8484984: DEMIDOV, 8484170: FOWLER },
  });
  const app = makeTestApp(
    '/team',
    createTeamRouter({ youngCoreService: harness.service }),
  );
  const found = await request(
    app,
    `/team/young-core-recent/MTL?season=${SEASON}`,
  );
  assert.equal(found.status, 200);
  assert.deepEqual(Object.keys(found.body), ['players']);
  assert.deepEqual(found.body.players[0], {
    playerId: 8483457,
    last10: { gamesPlayed: 10, goals: 1, assists: 7, points: 8 },
  });
  assert.equal((await request(app, '/team/young-core-recent/M1L')).status, 400);
  assert.equal(
    (await request(app, '/team/young-core-recent/MTL?league=ahl')).status,
    404,
  );
});

test('API-TEAMCARD-08 Verify: the season start comes from the NHL season index', async () => {
  const {
    createStandingsService,
  } = require('#slices/standings/standingsService.js');
  const service = createStandingsService({
    nhlApi: {
      axiosNhl: {
        get: async () => ({
          data: {
            seasons: [
              {
                id: 20262027,
                standingsStart: '2026-09-29',
                standingsEnd: '2026-12-12',
              },
            ],
          },
        }),
      },
    },
    cache: {
      CACHE_TYPES: { STANDINGS: 'standings' },
      getOrFetchCached: async (type, key, fetcher) => fetcher(),
    },
    seasons: { getCurrentSeasonId: () => '20262027' },
  });
  assert.equal(await service.getSeasonStartDate('20262027'), '2026-09-29');
  assert.equal(await service.getSeasonStartDate('19001901'), null);
});
