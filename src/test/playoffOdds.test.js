const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

const { makeTestApp, request } = require('./testApp.js');
const {
  simulatePlayoffOdds,
  compareNhlStandingsOrder,
  calculateHomeWinChance,
  SIMULATION_MODEL,
} = require('#slices/playoffOdds/playoffSimulation.js');
const {
  createPlayoffOddsService,
  getNhlDay,
  listRemainingGames,
  listUnplayedGames,
  findLastCompleteDay,
} = require('#slices/playoffOdds/playoffOddsService.js');
const { createStandingsRouter } = require('#presentation/routes/standings.js');

const CRON = 'cron-secret-value';
const TEST_RUNS = 2000;
const TEST_MODEL = { ...SIMULATION_MODEL, runs: TEST_RUNS };
const ROUNDING_TOLERANCE = 1;

/**
 * A 20-team league: two conferences of two five-team divisions, 70 games
 * played and a conference round robin left (9 games each). A1 has clinched
 * (140 points, no rival can pass 110) and P5 is eliminated (58 at most, below
 * every West rival already).
 */
const CONFERENCES = {
  Eastern: {
    Atlantic: { A1: 140, A2: 90, A3: 88, A4: 85, A5: 60 },
    Metropolitan: { M1: 92, M2: 89, M3: 87, M4: 86, M5: 84 },
  },
  Western: {
    Central: { C1: 95, C2: 91, C3: 89, C4: 86, C5: 83 },
    Pacific: { P1: 94, P2: 90, P3: 88, P4: 80, P5: 40 },
  },
};
const GAMES_PLAYED = 70;

function buildFixtureTeams() {
  const teams = [];
  for (const [conference, divisions] of Object.entries(CONFERENCES)) {
    for (const [division, pointsByTriCode] of Object.entries(divisions)) {
      for (const [triCode, points] of Object.entries(pointsByTriCode)) {
        teams.push({
          triCode,
          conference,
          division,
          gamesPlayed: GAMES_PLAYED,
          points,
          wins: Math.floor(points / 2),
          regulationWins: Math.floor(points / 3),
          regulationPlusOtWins: Math.floor(points / 2.5),
          goalDifferential: points - 85,
        });
      }
    }
  }
  return [...teams]
    .sort((first, second) => second.points - first.points)
    .map((team, index) => ({ ...team, leagueSequence: index + 1 }));
}

function buildConferenceRoundRobin(teams) {
  const games = [];
  for (const conference of Object.keys(CONFERENCES)) {
    const conferenceTeams = teams.filter(
      (team) => team.conference === conference,
    );
    conferenceTeams.forEach((home, homeIndex) => {
      conferenceTeams.slice(homeIndex + 1).forEach((away, offset) => {
        const homeFirst = offset % 2 === 0;
        games.push({
          homeTeam: homeFirst ? home.triCode : away.triCode,
          awayTeam: homeFirst ? away.triCode : home.triCode,
        });
      });
    });
  }
  return games;
}

const FIXTURE_TEAMS = buildFixtureTeams();
const FIXTURE_GAMES = buildConferenceRoundRobin(FIXTURE_TEAMS);

function sumOf(values) {
  return values.reduce((total, value) => total + value, 0);
}

function findTeam(result, triCode) {
  return result.teams.find((team) => team.triCode === triCode);
}

function assertNear(actual, expected, message) {
  assert.ok(
    Math.abs(actual - expected) <= ROUNDING_TOLERANCE,
    `${message}: ${actual} is not within ${ROUNDING_TOLERANCE} of ${expected}`,
  );
}

async function simulateFixture(overrides = {}) {
  return await simulatePlayoffOdds({
    teams: FIXTURE_TEAMS,
    remainingGames: FIXTURE_GAMES,
    seed: 20261212,
    model: TEST_MODEL,
    ...overrides,
  });
}

test('home win chance is log5 plus home ice, kept inside 5-95%', () => {
  assert.equal(calculateHomeWinChance(0.5, 0.5, 0.04), 0.54);
  assert.ok(calculateHomeWinChance(0.6, 0.5, 0.04) > 0.6);
  assert.equal(calculateHomeWinChance(1, 0, 0.04), 0.95);
  assert.equal(calculateHomeWinChance(0, 1, 0.04), 0.05);
});

test('every run fills 16 playoff spots, 8 per conference, one team per seed', async () => {
  const result = await simulateFixture();
  assert.equal(result.runs, TEST_RUNS);
  assert.equal(result.teams.length, 20);
  assertNear(
    sumOf(result.teams.map((team) => team.playoffOdds)),
    1600,
    'playoff spots',
  );
  for (const conference of Object.keys(CONFERENCES)) {
    const conferenceTeams = result.teams.filter((team) =>
      FIXTURE_TEAMS.some(
        (fixtureTeam) =>
          fixtureTeam.triCode === team.triCode &&
          fixtureTeam.conference === conference,
      ),
    );
    for (let seed = 1; seed <= 8; seed += 1) {
      assertNear(
        sumOf(conferenceTeams.map((team) => team.seedOdds[seed] ?? 0)),
        100,
        `${conference} seed ${seed}`,
      );
    }
  }
});

test("each team's seed and first-round odds sum to its playoff odds", async () => {
  const result = await simulateFixture();
  for (const team of result.teams) {
    assertNear(
      sumOf(Object.values(team.seedOdds)),
      team.playoffOdds,
      `${team.triCode} seeds`,
    );
    assertNear(
      sumOf(team.firstRoundOpponents.map((opponent) => opponent.pct)),
      team.playoffOdds,
      `${team.triCode} opponents`,
    );
  }
});

test('Cup odds sum to 100 and only playoff teams can win', async () => {
  const result = await simulateFixture();
  assertNear(sumOf(result.teams.map((team) => team.cupOdds)), 100, 'Cup');
  for (const team of result.teams) {
    assert.ok(team.cupOdds <= team.playoffOdds, team.triCode);
  }
});

test('a clinched team is 100 and an eliminated team is 0', async () => {
  const result = await simulateFixture();
  const clinched = findTeam(result, 'A1');
  assert.equal(clinched.playoffOdds, 100);
  assert.deepEqual(clinched.seedOdds, { 1: 100 });
  assert.equal(clinched.projectedSeed, 1);

  const eliminated = findTeam(result, 'P5');
  assert.equal(eliminated.playoffOdds, 0);
  assert.deepEqual(eliminated.seedOdds, {});
  assert.equal(eliminated.projectedSeed, null);
  assert.deepEqual(eliminated.firstRoundOpponents, []);
  assert.equal(eliminated.cupOdds, 0);
});

test('the seed 1 team only meets wild cards in the first round', async () => {
  const result = await simulateFixture();
  const opponents = findTeam(result, 'A1').firstRoundOpponents;
  assert.ok(opponents.length > 0);
  for (const opponent of opponents) {
    assert.ok(
      findTeam(result, opponent.triCode).seedOdds[8] > 0,
      `${opponent.triCode} is never a second wild card`,
    );
  }
});

test('the same seed gives the same result and another seed does not', async () => {
  const first = await simulateFixture();
  const again = await simulateFixture();
  const otherSeed = await simulateFixture({ seed: 7 });
  assert.deepEqual(again, first);
  assert.notDeepEqual(otherSeed, first);
});

test('with the season over the odds are 100/0 from the NHL order', async () => {
  const result = await simulateFixture({
    remainingGames: [],
    compareRecords: compareNhlStandingsOrder,
  });
  const qualifiers = result.teams.filter((team) => team.playoffOdds === 100);
  assert.equal(qualifiers.length, 16);
  for (const team of result.teams) {
    assert.ok([0, 100].includes(team.playoffOdds), team.triCode);
    if (team.playoffOdds === 100) {
      assert.deepEqual(Object.values(team.seedOdds), [100]);
      assert.equal(team.firstRoundOpponents.length, 1);
      assert.equal(team.firstRoundOpponents[0].pct, 100);
    }
  }
  // East: A1 and M1 win their divisions, M4 (86) and A4 (85) are the wild
  // cards, M5 (84) and A5 miss.
  assert.equal(findTeam(result, 'A1').projectedSeed, 1);
  assert.equal(findTeam(result, 'M1').projectedSeed, 2);
  assert.equal(findTeam(result, 'A2').projectedSeed, 3);
  assert.equal(findTeam(result, 'M2').projectedSeed, 4);
  assert.equal(findTeam(result, 'M4').projectedSeed, 7);
  assert.equal(findTeam(result, 'A4').projectedSeed, 8);
  assert.equal(findTeam(result, 'M5').playoffOdds, 0);
  assert.equal(findTeam(result, 'A5').playoffOdds, 0);
  assert.equal(findTeam(result, 'A1').firstRoundOpponents[0].triCode, 'A4');
  assert.equal(findTeam(result, 'M1').firstRoundOpponents[0].triCode, 'M4');
  assert.equal(findTeam(result, 'A2').firstRoundOpponents[0].triCode, 'A3');
  assertNear(sumOf(result.teams.map((team) => team.cupOdds)), 100, 'Cup');
});

test('a league that cannot be seeded is an error', async () => {
  await assert.rejects(
    simulateFixture({
      teams: FIXTURE_TEAMS.filter((team) => team.conference === 'Eastern'),
      remainingGames: [],
    }),
    /Expected 2 conferences/,
  );
  await assert.rejects(
    simulateFixture({
      remainingGames: [{ homeTeam: 'A1', awayTeam: 'XXX' }],
    }),
    /missing from the standings/,
  );
});

// --- Nightly dispatch ---

// 2027-01-15 23:30 ET (04:30 UTC on the 16th): the NHL day is 2027-01-15.
const NIGHT = Date.parse('2027-01-16T04:30:00Z');
const NHL_DAY = '2027-01-15';
const SEASON = '20262027';

function toStandingsRow(team) {
  return {
    seasonId: Number(SEASON),
    teamAbbrev: { default: team.triCode },
    conferenceName: team.conference,
    divisionName: team.division,
    gamesPlayed: team.gamesPlayed,
    points: team.points,
    wins: team.wins,
    regulationWins: team.regulationWins,
    regulationPlusOtWins: team.regulationPlusOtWins,
    goalDifferential: team.goalDifferential,
    leagueSequence: team.leagueSequence,
  };
}

function toScheduleGame(game, date) {
  return {
    ...game,
    date,
    isPlayoff: false,
    isPreseason: false,
    gameState: 'FUT',
  };
}

function createDispatchHarness({
  scoreboardGames = [{ gameState: 'OFF' }],
  standingsRows = FIXTURE_TEAMS.map(toStandingsRow),
  scheduleGames = FIXTURE_GAMES.map((game) =>
    toScheduleGame(game, '2027-01-16'),
  ),
} = {}) {
  const harness = {
    storedRows: new Map(),
    simulateCalls: 0,
    failSimulation: false,
    scoreboardGames,
    scoreboardDates: [],
  };
  const fakeRepository = {
    async readPlayoffOdds(client, seasonId) {
      return harness.storedRows.get(seasonId) ?? null;
    },
    async savePlayoffOdds(client, odds) {
      harness.storedRows.set(odds.seasonId, {
        based_on_games_through: odds.basedOnGamesThrough,
        simulated_at: new Date(odds.simulatedAt),
        runs: odds.runs,
        season_over: odds.seasonOver,
        teams: odds.teams,
      });
    },
  };
  harness.service = createPlayoffOddsService({
    withTransaction: (callback) => callback({}),
    seasons: { getCurrentSeasonId: () => SEASON },
    standingsService: { fetchCurrentStandingsRows: async () => standingsRows },
    scheduleService: {
      getSeasonSchedule: async () => ({ games: scheduleGames }),
    },
    fetchScoreboardGames: async (date) => {
      harness.scoreboardDates.push(date);
      return harness.scoreboardGames;
    },
    repository: fakeRepository,
    simulate: async (league) => {
      harness.simulateCalls += 1;
      if (harness.failSimulation) throw new Error('simulation failed');
      return await simulatePlayoffOdds({ ...league, model: TEST_MODEL });
    },
  });
  return harness;
}

test('the NHL day rolls over at noon Eastern', () => {
  assert.equal(getNhlDay(NIGHT), NHL_DAY);
  assert.equal(getNhlDay(Date.parse('2027-01-15T23:00:00Z')), NHL_DAY);
  assert.equal(getNhlDay(Date.parse('2027-01-16T10:30:00Z')), NHL_DAY);
  assert.equal(getNhlDay(Date.parse('2027-01-16T17:30:00Z')), '2027-01-16');
});

test('remaining games are later regular-season games and postponed ones', () => {
  const games = [
    { date: '2027-01-14', gameState: 'OFF' },
    { date: '2027-01-14', gameState: 'PPD' },
    { date: '2027-01-15', gameState: 'FUT' },
    { date: '2027-01-16', gameState: 'FUT' },
    { date: '2027-04-20', gameState: 'FUT', isPlayoff: true },
  ].map((game) => ({ isPlayoff: false, isPreseason: false, ...game }));
  assert.deepEqual(
    listRemainingGames(games, NHL_DAY).map((game) => game.date),
    ['2027-01-14', '2027-01-16'],
  );
});

test('before the first run the odds are empty, not an error', async () => {
  const harness = createDispatchHarness();
  assert.deepEqual(await harness.service.getPlayoffOdds(), {
    simulatedAt: null,
    teams: [],
  });
});

test('a game still live means no run tonight', async () => {
  const harness = createDispatchHarness({
    scoreboardGames: [{ gameState: 'OFF' }, { gameState: 'LIVE' }],
  });
  assert.deepEqual(await harness.service.runNightlySimulation(NIGHT), {
    ran: false,
    reason: 'games-not-final',
  });
  assert.equal(harness.simulateCalls, 0);
  assert.equal(harness.storedRows.size, 0);
});

test('all games final runs once and the second call that night does not', async () => {
  const harness = createDispatchHarness({
    scoreboardGames: [{ gameState: 'OFF' }, { gameState: 'FINAL' }],
  });
  const firstCall = await harness.service.runNightlySimulation(NIGHT);
  assert.equal(firstCall.ran, true);
  assert.equal(firstCall.basedOnGamesThrough, NHL_DAY);
  assert.equal(firstCall.seasonOver, false);
  assert.deepEqual(harness.scoreboardDates, [NHL_DAY]);

  const secondCall = await harness.service.runNightlySimulation(
    NIGHT + 60 * 60 * 1000,
  );
  assert.deepEqual(secondCall, { ran: false, reason: 'already-ran' });
  assert.equal(harness.simulateCalls, 1);

  const odds = await harness.service.getPlayoffOdds();
  assert.equal(odds.simulatedAt, new Date(NIGHT).toISOString());
  assert.equal(odds.basedOnGamesThrough, NHL_DAY);
  assert.equal(odds.runs, TEST_RUNS);
  assert.equal(odds.teams.length, 20);
  assert.equal(harness.simulateCalls, 1, 'reading never simulates');
});

test('a night with no games scheduled still runs once', async () => {
  const harness = createDispatchHarness({ scoreboardGames: [] });
  assert.equal((await harness.service.runNightlySimulation(NIGHT)).ran, true);
});

test('a failed run keeps the previous night', async () => {
  const harness = createDispatchHarness();
  await harness.service.runNightlySimulation(NIGHT - 24 * 60 * 60 * 1000);
  const previousNight = await harness.service.getPlayoffOdds();
  assert.equal(previousNight.basedOnGamesThrough, '2027-01-14');

  harness.failSimulation = true;
  await assert.rejects(
    harness.service.runNightlySimulation(NIGHT),
    /simulation failed/,
  );
  assert.deepEqual(await harness.service.getPlayoffOdds(), previousNight);
});

test('standings behind the schedule wait for the next call', async () => {
  const standingsRows = FIXTURE_TEAMS.map(toStandingsRow);
  standingsRows[0] = { ...standingsRows[0], gamesPlayed: GAMES_PLAYED - 1 };
  const harness = createDispatchHarness({ standingsRows });
  assert.deepEqual(await harness.service.runNightlySimulation(NIGHT), {
    ran: false,
    reason: 'standings-behind-schedule',
  });
  assert.equal(harness.simulateCalls, 0);
});

test("last season's standings are not simulated against a new schedule", async () => {
  const standingsRows = FIXTURE_TEAMS.map((team) => ({
    ...toStandingsRow(team),
    seasonId: 20252026,
  }));
  const harness = createDispatchHarness({ standingsRows });
  assert.deepEqual(await harness.service.runNightlySimulation(NIGHT), {
    ran: false,
    reason: 'standings-not-current-season',
  });
});

test('season over stores the final seeds once and then stops', async () => {
  const harness = createDispatchHarness({ scheduleGames: [] });
  const firstCall = await harness.service.runNightlySimulation(NIGHT);
  assert.equal(firstCall.ran, true);
  assert.equal(firstCall.seasonOver, true);
  const odds = await harness.service.getPlayoffOdds();
  assert.ok(odds.teams.every((team) => [0, 100].includes(team.playoffOdds)));

  const nextDay = await harness.service.runNightlySimulation(
    NIGHT + 24 * 60 * 60 * 1000,
  );
  assert.deepEqual(nextDay, { ran: false, reason: 'season-over' });
  assert.equal(harness.simulateCalls, 1);
});

// --- Routes ---

beforeEach(() => {
  process.env.CRON_SECRET = CRON;
});

function createRouterHarness() {
  const calls = { dispatch: 0 };
  const router = createStandingsRouter({
    standingsService: {},
    hockeytechReadServices: {},
    dispatchRateLimiter: (req, res, next) => next(),
    playoffOddsService: {
      getPlayoffOdds: async () => ({ simulatedAt: null, teams: [] }),
      runNightlySimulation: async () => {
        calls.dispatch += 1;
        return { ran: false, reason: 'games-not-final' };
      },
    },
  });
  return { app: makeTestApp('/standings', router), calls };
}

test('GET /standings/playoff-odds serves the stored odds', async () => {
  const { app } = createRouterHarness();
  const response = await request(app, '/standings/playoff-odds');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { simulatedAt: null, teams: [] });
});

test('playoff odds are NHL only', async () => {
  const { app } = createRouterHarness();
  const response = await request(app, '/standings/playoff-odds?league=ahl');
  assert.equal(response.status, 404);
});

test('the dispatch needs the cron secret', async () => {
  const { app, calls } = createRouterHarness();
  const unauthorized = await request(app, '/standings/playoff-odds/dispatch', {
    method: 'POST',
    headers: { authorization: 'Bearer wrong' },
  });
  assert.equal(unauthorized.status, 401);
  assert.equal(calls.dispatch, 0);

  const authorized = await request(app, '/standings/playoff-odds/dispatch', {
    method: 'POST',
    headers: { authorization: `Bearer ${CRON}` },
  });
  assert.equal(authorized.status, 200);
  assert.deepEqual(authorized.body, { ran: false, reason: 'games-not-final' });
  assert.equal(calls.dispatch, 1);
});

// --- Run on demand (pnpm playoff-odds:run) ---

// 2027-01-16 16:00 ET: today's first game is final, its second is live.
const AFTERNOON = Date.parse('2027-01-16T21:00:00Z');
const TODAY = '2027-01-16';

/** The round robin with game ids: games 0 and 1 today, the rest tomorrow. */
function buildOnDemandSchedule() {
  return FIXTURE_GAMES.map((game, index) => ({
    ...toScheduleGame(game, index < 2 ? TODAY : '2027-01-17'),
    gameId: index,
  }));
}

/** Standings with game 0 counted (its two teams one game further on). */
function standingsAfterGameZero() {
  const [{ homeTeam, awayTeam }] = FIXTURE_GAMES;
  return FIXTURE_TEAMS.map((team) =>
    toStandingsRow(
      [homeTeam, awayTeam].includes(team.triCode)
        ? { ...team, gamesPlayed: team.gamesPlayed + 1 }
        : team,
    ),
  );
}

test('unplayed games follow the freshest state; live games are not played', () => {
  const games = [
    { gameId: 1, date: TODAY, gameState: 'FUT' },
    { gameId: 2, date: TODAY, gameState: 'FUT' },
    { gameId: 3, date: '2027-01-15', gameState: 'OFF' },
    { gameId: 4, date: '2027-01-14', gameState: 'PPD' },
    { gameId: 5, date: TODAY, gameState: 'FUT', isPreseason: true },
  ];
  const fresh = new Map([
    [1, 'FINAL'],
    [2, 'LIVE'],
  ]);
  const unplayed = listUnplayedGames(games, fresh);
  assert.deepEqual(
    unplayed.map((game) => game.gameId),
    [2, 4],
  );
  assert.equal(findLastCompleteDay(unplayed, fresh, TODAY), '2027-01-15');
  assert.equal(
    findLastCompleteDay(
      [{ gameId: 9, date: '2027-01-20', gameState: 'FUT' }],
      new Map(),
      TODAY,
    ),
    TODAY,
    'no game left today: through today',
  );
  assert.equal(
    findLastCompleteDay(
      [{ gameId: 4, date: '2027-01-14', gameState: 'PPD' }],
      new Map(),
      TODAY,
    ),
    TODAY,
    'a postponed game does not hold the date back',
  );
  assert.equal(
    findLastCompleteDay(
      [{ gameId: 8, date: '2027-03-01', gameState: 'FUT' }],
      new Map(),
      '2027-03-01',
    ),
    '2027-02-28',
  );
});

test('a run on demand counts each game once, with games still live', async () => {
  const harness = createDispatchHarness({
    standingsRows: standingsAfterGameZero(),
    scheduleGames: buildOnDemandSchedule(),
    scoreboardGames: [
      { id: 0, gameState: 'FINAL' },
      { id: 1, gameState: 'LIVE' },
    ],
  });

  const result = await harness.service.runNow(AFTERNOON);

  assert.equal(result.ran, true, JSON.stringify(result));
  assert.equal(result.basedOnGamesThrough, '2027-01-15');
  assert.deepEqual(harness.scoreboardDates, [TODAY]);
  const stored = harness.storedRows.get(SEASON);
  assert.equal(stored.based_on_games_through, '2027-01-15');
  assert.equal(stored.teams.length, FIXTURE_TEAMS.length);

  // That evening's nightly run still goes ahead once every game is final.
  harness.scoreboardGames = [
    { id: 0, gameState: 'OFF' },
    { id: 1, gameState: 'OFF' },
  ];
  const nightly = await harness.service.runNightlySimulation(
    Date.parse('2027-01-17T04:30:00Z'),
  );
  assert.notEqual(nightly.reason, 'already-ran');
});

test('a run on demand waits when a final is not in the standings yet', async () => {
  const harness = createDispatchHarness({
    standingsRows: FIXTURE_TEAMS.map(toStandingsRow),
    scheduleGames: buildOnDemandSchedule(),
    scoreboardGames: [{ id: 0, gameState: 'FINAL' }],
  });
  assert.deepEqual(await harness.service.runNow(AFTERNOON), {
    ran: false,
    reason: 'standings-behind-schedule',
  });
  assert.equal(harness.simulateCalls, 0);
  assert.equal(harness.storedRows.size, 0);
});

test('a run on demand never reruns a finished season', async () => {
  const harness = createDispatchHarness();
  harness.storedRows.set(SEASON, { season_over: true });
  assert.deepEqual(await harness.service.runNow(AFTERNOON), {
    ran: false,
    reason: 'season-over',
  });
});
