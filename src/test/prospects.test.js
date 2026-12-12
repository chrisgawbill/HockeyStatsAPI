const assert = require('node:assert/strict');
const { test } = require('node:test');

const { makeTestApp, request } = require('./testApp.js');
const {
  repairMojibake,
  pickCurrentClub,
  mapProspect,
  mapTeamProspects,
  readDraftStartDate,
} = require('#slices/prospects/mappers/prospectMapper.js');
const {
  createProspectService,
  REFRESH_AFTER_MS,
  TEAMS_PER_CALL,
} = require('#slices/prospects/prospectService.js');
const { createTeamRouter } = require('#presentation/routes/team.js');

// Trimmed copies of real api-web.nhle.com payloads read 2026-12-12: five
// Montréal prospects and one undrafted Dallas prospect (8484523); each
// landing keeps its last five seasonTotals rows.
const PROSPECTS = require('./fixtures/prospects/prospects_MTL_trimmed.json');
const {
  REFERENCE,
  seedRows,
} = require('./fixtures/prospects/scoringReference.js');
const LANDINGS = require('./fixtures/prospects/landings_MTL_trimmed.json');

// Draft payload headers as read live 2026-12-12 (picks lists left out):
// only the 2023 draft on carries a start time.
const DRAFTS = {
  2022: { draftYear: 2022, state: 'over', picks: [] },
  2023: {
    broadcastStartTimeUTC: '2023-06-29T02:00:00Z',
    draftYear: 2023,
    state: 'over',
    picks: [],
  },
  2024: {
    broadcastStartTimeUTC: '2024-06-28T23:00:00Z',
    draftYear: 2024,
    state: 'over',
    picks: [],
  },
};

const CRON = 'cron-secret-value';
const NOW = Date.parse('2026-12-12T15:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function storedRow(overrides = {}) {
  return {
    tri_code: 'MTL',
    fetched_at: new Date(NOW - DAY_MS),
    prospects: PROSPECTS,
    landings: LANDINGS,
    ...overrides,
  };
}

function byId(response) {
  return Object.fromEntries(
    [...response.prospects, ...(response.youngPlayers ?? [])].map(
      (prospect) => [prospect.playerId, prospect],
    ),
  );
}

function httpError(status) {
  return Object.assign(new Error(`HTTP ${status}`), { response: { status } });
}

/** An in-memory `team_prospects` table behind the repository interface. */
function createMemoryRepository(rows = {}, draftRows = {}) {
  const table = new Map(Object.entries(rows));
  const drafts = new Map(
    Object.entries(draftRows).map(([year, payload]) => [Number(year), payload]),
  );
  const reference = seedRows();
  const draftRecords = new Map();
  const rights = new Map();
  return {
    table,
    drafts,
    reference,
    referenceReads: 0,
    draftRecords,
    rights,
    async readScoringReference() {
      this.referenceReads += 1;
      return reference;
    },
    async saveLeagueFactor(client, row) {
      reference.factors = [
        ...reference.factors.filter((entry) => entry.league !== row.league),
        row,
      ];
    },
    async saveConference(client, row) {
      reference.conferences = [
        ...reference.conferences.filter((entry) => entry.school !== row.school),
        row,
      ];
    },
    async saveScoreSetting(client, row) {
      reference.settings = [
        ...reference.settings.filter((entry) => entry.name !== row.name),
        row,
      ];
    },
    async saveBenchmark(client, row) {
      reference.benchmarks = [
        ...reference.benchmarks.filter((entry) => entry.name !== row.name),
        { ...row, points_per_game: row.pointsPerGame },
      ];
    },
    async removeReferenceRow(client, kind, key) {
      const [list, field] = {
        factor: ['factors', 'league'],
        conference: ['conferences', 'school'],
        setting: ['settings', 'name'],
        benchmark: ['benchmarks', 'name'],
      }[kind];
      const before = reference[list].length;
      reference[list] = reference[list].filter((entry) => entry[field] !== key);
      return reference[list].length < before;
    },
    async readDraftRecords() {
      return [...draftRecords.entries()].map(([draftYear, row]) => ({
        draft_year: draftYear,
        ...row,
      }));
    },
    async saveDraftRecords(client, { draftYear, fetchedAt, payload }) {
      draftRecords.set(draftYear, { fetched_at: new Date(fetchedAt), payload });
    },
    async listRightsHeldBy(client, triCode) {
      return [...rights.entries()]
        .filter(([, holder]) => holder === triCode)
        .map(([playerId]) => playerId);
    },
    async saveRights(client, entries) {
      for (const { playerId, triCode } of entries)
        rights.set(playerId, triCode);
    },
    async readDraftYears(client, draftYears) {
      return draftYears
        .filter((year) => drafts.has(year))
        .map((year) => ({ draft_year: year, payload: drafts.get(year) }));
    },
    async saveDraftYear(client, { draftYear, payload }) {
      drafts.set(draftYear, payload);
    },
    async readTeamProspects(client, triCode) {
      return table.get(triCode) ?? null;
    },
    async listFetchTimes() {
      return [...table.values()].map(({ tri_code, fetched_at }) => ({
        tri_code,
        fetched_at,
      }));
    },
    async saveTeamProspects(
      client,
      { triCode, fetchedAt, prospects, landings },
    ) {
      table.set(triCode, {
        tri_code: triCode,
        fetched_at: new Date(fetchedAt),
        prospects,
        landings,
      });
    },
  };
}

/** NHL stub: `routes` maps a path to a payload or to a function that throws. */
function createNhlStub(routes) {
  const calls = [];
  return {
    calls,
    axiosNhl: {
      async get(path) {
        calls.push(path);
        const route = routes[path];
        if (typeof route === 'function') return { data: route() };
        if (route === undefined) throw httpError(404);
        return { data: route };
      },
    },
    // records.nhl.com: `/records/draft/{year}` in `routes`; none is no picks.
    axiosNhlRecords: {
      async get(path, { params } = {}) {
        const year = /draftYear=(\d+)/.exec(params?.cayenneExp ?? '')?.[1];
        const key = `/records${path}/${year}`;
        calls.push(key);
        const route = routes[key];
        if (typeof route === 'function') return { data: route() };
        return { data: route ?? { data: [] } };
      },
    },
  };
}

function landingRoutes(landings = LANDINGS) {
  return Object.fromEntries(
    Object.entries(landings).map(([id, landing]) => [
      `/player/${id}/landing`,
      landing,
    ]),
  );
}

function createService({
  teams = ['MTL'],
  routes = {},
  repository,
  rosterService,
} = {}) {
  const nhlApi = createNhlStub(routes);
  const service = createProspectService({
    nhlApi,
    seasons: { getCurrentSeasonId: () => '20262027' },
    standingsService: {
      getStandings: async () => ({
        standings: teams.map((teamId) => ({ teamId })),
      }),
    },
    withTransaction: (callback) => callback({}),
    repository,
    rosterService,
    now: () => NOW,
  });
  return { service, nhlApi };
}

test('API-TEAMCARD-02 Verify: repairs Latin-1 mojibake and leaves real text alone', () => {
  assert.equal(repairMojibake('MontrÃ©al'), 'Montréal');
  assert.equal(repairMojibake('LuleÃ¥ HF'), 'Luleå HF');
  assert.equal(repairMojibake('SkellefteÃ¥ AIK'), 'Skellefteå AIK');
  // Decoded as Windows-1252 (seen in live payloads, 2026-12-12).
  assert.equal(repairMojibake('Ã–stersunds IK'), 'Östersunds IK');
  assert.equal(repairMojibake('Ã„ssÃ¤t U20'), 'Ässät U20');
  assert.equal(
    repairMojibake('B\u00c3\u00adl\u00c3\u00ad Tyg\u00c5\u2122i Liberec'),
    'Bílí Tygři Liberec',
  );
  // Real text stays as it is.
  assert.equal(repairMojibake('Montréal'), 'Montréal');
  assert.equal(repairMojibake('Örebro HK'), 'Örebro HK');
  assert.equal(repairMojibake('Šimon Nemec'), 'Šimon Nemec');
  assert.equal(repairMojibake('JOÃO'), 'JOÃO');
  assert.equal(repairMojibake('Ã and Ť'), 'Ã and Ť');
  assert.equal(repairMojibake('Texas Stars'), 'Texas Stars');
  assert.equal(repairMojibake(undefined), undefined);
});

test('API-TEAMCARD-02 Verify: maps saved prospect payloads to the route contract', () => {
  const response = mapTeamProspects(
    storedRow(),
    {},
    { todayMs: NOW, reference: REFERENCE },
  );
  assert.equal(response.updatedAt, new Date(NOW - DAY_MS).toISOString());
  // Without a roster, the two whose club is the NHL are young players.
  assert.equal(response.prospects.length, 4);
  assert.deepEqual(
    response.prospects.map((prospect) => prospect.rank),
    [1, 2, 3, 4],
    'sorted by rank (API-TEAMCARD-07)',
  );
  assert.deepEqual(
    response.youngPlayers
      .map((player) => [player.rank, player.playerId])
      .sort(),
    [
      [1, 8484170],
      [2, 8483424],
    ].sort(),
    'Fowler (goalie, NHL) first since the goalie scale was eased',
  );
  const prospects = byId(response);
  const { rank: erikssonRank, ...eriksson } = prospects[8484448];
  assert.ok(erikssonRank >= 1 && erikssonRank <= 4);

  // SHL club with a broken accent on the current season's row.
  assert.deepEqual(eriksson, {
    playerId: 8484448,
    name: 'Filip Eriksson',
    position: PROSPECTS.forwards.find((p) => p.id === 8484448).positionCode,
    birthDate: PROSPECTS.forwards.find((p) => p.id === 8484448).birthDate,
    headshot: PROSPECTS.forwards.find((p) => p.id === 8484448).headshot,
    currentTeam: 'Luleå HF',
    currentLeague: 'SHL',
    draftYear: 2023,
    draftRound: 6,
    draftOverall: 165,
    draftDate: null,
    currentSeason: {
      season: '20262027',
      league: 'SHL',
      conference: null,
      gamesPlayed: 22,
      goals: 5,
      assists: 7,
      points: 12,
      savePct: null,
    },
    age: 22,
    // 12 points in 22 SHL games x 0.58 x 82 = 25.9 NHLe; aged 21 that
    // season: x 1.15 ** -1 = 22.5; (22.5 / 75) ** 0.35 = 65.7.
    score: 65.7,
    rankBasis: 'performance',
    alwaysListed: false,
    nhlEquivalentPoints: 25.9,
  });
  // With the stored draft payloads: the draft's start date, Eastern.
  const dated = byId(mapTeamProspects(storedRow(), DRAFTS));
  assert.equal(dated[8484448].draftDate, '2023-06-28');
  assert.equal(dated[8483424].draftYear, 2022);
  assert.equal(dated[8483424].draftDate, null, '2022 has no start time');
  assert.equal(dated[8484523].draftDate, null, 'undrafted');
  assert.equal(prospects[8484422].currentTeam, 'Univ. of Denver');
  assert.equal(prospects[8484422].currentLeague, 'NCAA');
  // NHL 18 games, AHL 5 this season: the NHL club.
  assert.equal(prospects[8483424].currentTeam, 'Montréal Canadiens');
  assert.equal(prospects[8483424].currentLeague, 'NHL');
  // Goalie: NHL 21 games, AHL 2.
  assert.equal(prospects[8484170].currentLeague, 'NHL');
  assert.equal(prospects[8484170].draftOverall, 69);
  // Undrafted: no draftDetails on the landing.
  assert.equal(prospects[8484523].draftYear, null);
  assert.equal(prospects[8484523].draftRound, null);
  assert.equal(prospects[8484523].draftOverall, null);
  assert.equal(prospects[8484523].currentLeague, 'AHL');
});

test('API-TEAMCARD-02 Verify: missing source fields map to null', () => {
  assert.deepEqual(mapProspect({ id: 1 }, undefined), {
    playerId: 1,
    name: null,
    position: null,
    birthDate: null,
    headshot: null,
    currentTeam: null,
    currentLeague: null,
    draftYear: null,
    draftRound: null,
    draftOverall: null,
    draftDate: null,
    currentSeason: null,
  });
  const onlyLanding = mapProspect(
    { id: 2, lastName: { default: 'Smith' } },
    { birthDate: '2006-01-02', headshot: 'h.png', seasonTotals: [] },
  );
  assert.equal(onlyLanding.name, 'Smith');
  assert.equal(onlyLanding.birthDate, '2006-01-02');
  assert.equal(onlyLanding.headshot, 'h.png');
  assert.equal(onlyLanding.currentTeam, null);
  assert.deepEqual(mapTeamProspects(null), {
    updatedAt: null,
    prospects: [],
    youngPlayers: [],
  });
  assert.deepEqual(
    mapTeamProspects(storedRow({ prospects: { forwards: [] }, landings: {} }))
      .prospects,
    [],
  );
});

test('API-TEAMCARD-02 Verify: the current club skips events and earlier seasons', () => {
  const row = (season, leagueAbbrev, gamesPlayed, gameTypeId = 2) => ({
    season,
    gameTypeId,
    leagueAbbrev,
    gamesPlayed,
    teamName: { default: leagueAbbrev },
  });
  assert.equal(
    pickCurrentClub([
      row(20252026, 'NHL', 80),
      row(20262027, 'OHL', 20),
      row(20262027, 'WJC-20', 25),
      row(20262027, 'OHL', 30, 3),
    ]).leagueAbbrev,
    'OHL',
  );
  // Only a camp so far this season: last season's club stands.
  assert.equal(
    pickCurrentClub([
      row(20252026, 'NCAA', 34),
      row(20262027, 'Prospects Challenge', 3),
    ]).leagueAbbrev,
    'NCAA',
  );
  // Split season: most games wins, the later row on a tie.
  assert.equal(
    pickCurrentClub([row(20262027, 'AHL', 3), row(20262027, 'ECHL', 9)])
      .leagueAbbrev,
    'ECHL',
  );
  assert.equal(
    pickCurrentClub([row(20262027, 'VHL', 15), row(20262027, 'KHL', 15)])
      .leagueAbbrev,
    'KHL',
  );
  assert.equal(pickCurrentClub([]), null);
  assert.equal(pickCurrentClub(undefined), null);
});

test('API-TEAMCARD-02 Verify: refresh stores raw payloads for due teams only', async () => {
  const repository = createMemoryRepository({
    TOR: storedRow({ tri_code: 'TOR', fetched_at: new Date(NOW - DAY_MS) }),
  });
  const { service, nhlApi } = createService({
    teams: ['MTL', 'TOR', 'UTA'],
    routes: {
      '/prospects/MTL': PROSPECTS,
      '/prospects/UTA': { forwards: [], defensemen: [], goalies: [] },
      ...landingRoutes(),
    },
    repository,
  });

  const result = await service.refreshDueTeams();

  assert.deepEqual(result, {
    refreshed: ['MTL', 'UTA'],
    failed: [],
    remaining: 0,
  });
  assert.ok(
    !nhlApi.calls.includes('/prospects/TOR'),
    'fresh copy not refetched',
  );
  const mtl = repository.table.get('MTL');
  assert.deepEqual(mtl.prospects, PROSPECTS, 'raw list stored as received');
  assert.deepEqual(mtl.landings, LANDINGS, 'raw landings stored by player id');
  assert.equal(mtl.fetched_at.getTime(), NOW);
  assert.equal(
    nhlApi.calls.filter((path) => path.endsWith('/landing')).length,
    Object.keys(LANDINGS).length,
    'one landing call per prospect',
  );
  assert.deepEqual(
    mapTeamProspects(repository.table.get('UTA')).prospects,
    [],
    'a team with no NHL prospects is an empty list',
  );
});

test('API-TEAMCARD-02 Verify: a failed refresh keeps the last good copy', async () => {
  const lastGood = storedRow({ fetched_at: new Date(NOW - REFRESH_AFTER_MS) });
  const repository = createMemoryRepository({ MTL: lastGood });
  const down = () => {
    throw httpError(503);
  };
  const { service } = createService({
    routes: { '/prospects/MTL': down },
    repository,
  });

  const result = await service.refreshDueTeams();

  assert.deepEqual(result, { refreshed: [], failed: ['MTL'], remaining: 1 });
  assert.equal(repository.table.get('MTL'), lastGood);
  assert.equal(
    (await service.getTeamProspects('MTL')).updatedAt,
    lastGood.fetched_at.toISOString(),
    'route serves the last good copy with its fetch time',
  );
});

test('API-TEAMCARD-02 Verify: landing failures fall back to the previous copy, or fail the team', async () => {
  const [firstId, secondId] = Object.keys(LANDINGS);
  const down = () => {
    throw httpError(500);
  };

  // With a previous copy: the failed landing comes from it.
  const repository = createMemoryRepository({
    MTL: storedRow({ fetched_at: new Date(NOW - REFRESH_AFTER_MS) }),
  });
  const { service } = createService({
    routes: {
      '/prospects/MTL': PROSPECTS,
      ...landingRoutes(),
      [`/player/${firstId}/landing`]: down,
      [`/player/${secondId}/landing`]: undefined,
    },
    repository,
  });
  assert.deepEqual((await service.refreshDueTeams()).refreshed, ['MTL']);
  const saved = repository.table.get('MTL');
  assert.deepEqual(saved.landings[firstId], LANDINGS[firstId]);
  assert.equal(saved.landings[secondId], undefined, 'NHL 404 leaves it out');

  // Without one: nothing is stored for the team.
  const empty = createMemoryRepository();
  const { service: firstRun } = createService({
    routes: {
      '/prospects/MTL': PROSPECTS,
      ...landingRoutes(),
      [`/player/${firstId}/landing`]: down,
    },
    repository: empty,
  });
  assert.deepEqual(await firstRun.refreshDueTeams(), {
    refreshed: [],
    failed: ['MTL'],
    remaining: 1,
  });
  assert.equal(empty.table.size, 0);
});

test('API-TEAMCARD-02 Verify: one call refreshes at most the stalest TEAMS_PER_CALL teams', async () => {
  const teams = Array.from(
    { length: 32 },
    (_, index) =>
      `T${String.fromCharCode(65 + Math.floor(index / 26))}${String.fromCharCode(65 + (index % 26))}`,
  );
  const stale = teams[31];
  const repository = createMemoryRepository({
    [stale]: storedRow({
      tri_code: stale,
      fetched_at: new Date(NOW - 30 * DAY_MS),
    }),
  });
  const routes = Object.fromEntries(
    teams.map((triCode) => [
      `/prospects/${triCode}`,
      { forwards: [], defensemen: [], goalies: [] },
    ]),
  );
  const { service } = createService({ teams, routes, repository });

  const first = await service.refreshDueTeams();
  assert.equal(first.refreshed.length, TEAMS_PER_CALL);
  assert.equal(first.remaining, 32 - TEAMS_PER_CALL);
  assert.ok(!first.refreshed.includes(stale), 'never-fetched teams go first');

  let calls = 1;
  let result = first;
  while (result.remaining > 0) {
    result = await service.refreshDueTeams();
    calls += 1;
  }
  assert.equal(calls, Math.ceil(32 / TEAMS_PER_CALL));
  assert.deepEqual(await service.refreshDueTeams(), {
    refreshed: [],
    failed: [],
    remaining: 0,
  });
});

test('API-TEAMCARD-02 Verify: GET /team/prospects/:triCode and the dispatch route', async () => {
  const repository = createMemoryRepository({ MTL: storedRow() });
  const { service, nhlApi } = createService({ repository });
  const app = makeTestApp(
    '/team',
    createTeamRouter({
      prospectService: service,
      dispatchRateLimiter: (req, res, next) => next(),
    }),
  );

  const found = await request(app, '/team/prospects/mtl');
  assert.equal(found.status, 200);
  assert.equal(found.body.prospects.length, 4);
  assert.equal(found.body.youngPlayers.length, 2);
  assert.equal(found.body.updatedAt, new Date(NOW - DAY_MS).toISOString());
  assert.deepEqual(nhlApi.calls, [], 'a request never calls NHL');

  const missing = await request(app, '/team/prospects/UTA');
  assert.deepEqual(missing, {
    status: 200,
    body: { updatedAt: null, prospects: [], youngPlayers: [] },
    headers: missing.headers,
  });
  assert.equal((await request(app, '/team/prospects/TORONTO')).status, 400);
  assert.equal(
    (await request(app, '/team/prospects/MTL?league=ahl')).status,
    404,
  );

  const previousSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = CRON;
  try {
    const unauthorized = await request(app, '/team/prospects/dispatch', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong' },
    });
    assert.equal(unauthorized.status, 401);
    const dispatched = await request(app, '/team/prospects/dispatch', {
      method: 'POST',
      headers: { authorization: `Bearer ${CRON}` },
    });
    assert.equal(dispatched.status, 200);
    assert.deepEqual(dispatched.body, {
      refreshed: [],
      failed: [],
      remaining: 0,
    });
  } finally {
    if (previousSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousSecret;
  }
});

test('API-TEAMCARD-02 Verify: draftDate is the draft start date in Eastern time', () => {
  assert.equal(readDraftStartDate(DRAFTS[2023]), '2023-06-28');
  assert.equal(readDraftStartDate(DRAFTS[2024]), '2024-06-28');
  assert.equal(readDraftStartDate(DRAFTS[2022]), null);
  assert.equal(readDraftStartDate({ broadcastStartTimeUTC: 'soon' }), null);
  assert.equal(readDraftStartDate(undefined), null);
});

test('API-TEAMCARD-02 Verify: refresh fetches each missing draft year once and the route dates picks', async () => {
  const repository = createMemoryRepository({}, { 2022: DRAFTS[2022] });
  const draftYears = [
    ...new Set(
      Object.values(LANDINGS)
        .map((landing) => landing.draftDetails?.year)
        .filter(Boolean),
    ),
  ];
  const down = () => {
    throw httpError(503);
  };
  const { service, nhlApi } = createService({
    routes: {
      '/prospects/MTL': PROSPECTS,
      ...landingRoutes(),
      '/draft/picks/2023/1': DRAFTS[2023],
      '/draft/picks/2025/1': down,
    },
    repository,
  });

  assert.deepEqual(
    (await service.refreshDueTeams()).refreshed,
    ['MTL'],
    'a draft failure does not fail the team',
  );
  const draftCalls = nhlApi.calls.filter((path) => path.startsWith('/draft/'));
  assert.deepEqual(
    draftCalls.sort(),
    draftYears
      .filter((year) => year !== 2022)
      .map((year) => `/draft/picks/${year}/1`)
      .sort(),
    'stored years are not refetched',
  );
  assert.ok(repository.drafts.has(2023));
  assert.ok(!repository.drafts.has(2025), 'failed year stays missing');

  const prospects = byId(await service.getTeamProspects('MTL'));
  assert.equal(prospects[8484448].draftDate, '2023-06-28');
  assert.equal(prospects[8485598].draftYear, 2025);
  assert.equal(prospects[8485598].draftDate, null, 'until 2025 is fetched');
});

test('API-TEAMCARD-07 Verify: the ranking reads the stored reference, cached, and edits apply', async () => {
  const repository = createMemoryRepository({ MTL: storedRow() });
  const { service } = createService({ repository });
  const eriksson = async () =>
    (await service.getTeamProspects('MTL')).prospects.find(
      (prospect) => prospect.playerId === 8484448,
    );
  assert.equal((await eriksson()).score, 65.7, 'SHL factor from the table');
  await service.getTeamProspects('MTL');
  assert.equal(repository.referenceReads, 1, 'read once, then cached');

  // A new SHL factor (and a stored setting) applies on the next read.
  await service.setLeagueFactor({
    league: 'SHL',
    factor: '0.6',
    source: 'Test source',
  });
  await service.setScoreSetting({ name: 'skaterCurveExponent', value: '1' });
  const changed = await eriksson();
  assert.equal(changed.nhlEquivalentPoints, 26.8);
  assert.equal(changed.score, 31.1, '26.8 / 1.15 / 75 on a straight line');
  assert.equal(repository.referenceReads, 2);

  // Without the factor, the prospect falls back to draft position.
  assert.equal(await service.removeReference('factor', 'SHL'), true);
  assert.equal((await eriksson()).nhlEquivalentPoints, null);
  assert.equal(await service.removeReference('factor', 'SHL'), false);

  // Removing a setting returns it to the code's default.
  assert.equal(
    await service.removeReference('setting', 'skaterCurveExponent'),
    true,
  );
  const results = await service.checkBenchmarks();
  assert.equal(results.length, 10);
  assert.ok(
    results.find((result) => result.name === 'OHL 1.0 ppg').meetsTarget,
  );
});

test('API-TEAMCARD-07 Verify: reference edits are validated', async () => {
  const { service } = createService({ repository: createMemoryRepository() });
  const rejects = (promiseFn, pattern) =>
    assert.rejects(promiseFn, (error) => {
      assert.equal(error.status, 400);
      assert.match(error.message, pattern);
      return true;
    });
  await rejects(
    () => service.setLeagueFactor({ league: 'USHL', factor: 0.2 }),
    /source/,
  );
  await rejects(
    () => service.setLeagueFactor({ league: 'USHL', factor: 1.2, source: 'x' }),
    /at most 1/,
  );
  await rejects(
    () => service.setLeagueFactor({ league: 'USHL', factor: 'a', source: 'x' }),
    /number/,
  );
  await rejects(
    () => service.setScoreSetting({ name: 'bogus', value: 1 }),
    /Unknown setting/,
  );
  await rejects(
    () =>
      service.setBenchmark({
        name: 'x',
        league: 'OHL',
        pointsPerGame: 1,
        target: 'elite',
      }),
    /Target/,
  );
  await rejects(() => service.removeReference('team', 'x'), /Unknown kind/);
  await rejects(
    () => service.setConference({ school: 'Maryville Univ.', conference: '' }),
    /Conference/,
  );
});

test('API-TEAMCARD-07 Verify: young players are those on the NHL roster now; older players drop out', async () => {
  // Product Owner: "he could count towards a young player if he's currently
  // playing in the NHL. If he's not, then he's still a prospect", and
  // "prospects should have an age limit of like 25".
  const rosterCalls = [];
  let rosterIds = [8484170, 8484448];
  const rosterService = {
    async getRoster(triCode, seasonId) {
      rosterCalls.push([triCode, seasonId]);
      if (!rosterIds) throw new Error('NHL down');
      return { players: rosterIds.map((id) => ({ id })) };
    },
  };
  const repository = createMemoryRepository({ MTL: storedRow() });
  const { service } = createService({ repository, rosterService });
  const ids = (list) => list.map((player) => player.playerId).sort();

  // Beck (NHL games this season) was sent down: a prospect again. Eriksson
  // was called up: a young player.
  let result = await service.getTeamProspects('MTL');
  assert.deepEqual(ids(result.youngPlayers), [8484170, 8484448]);
  assert.ok(ids(result.prospects).includes(8483424));
  assert.deepEqual(rosterCalls, [['MTL', '20262027']]);

  // Roster unavailable: the current club decides.
  rosterIds = null;
  result = await service.getTeamProspects('MTL');
  assert.deepEqual(ids(result.youngPlayers), [8483424, 8484170]);

  // Age limits (ages on 2026-12-12: Harris 23, Punnett 23, Beck 22,
  // Eriksson 22, Fowler 22, Mooney 19).
  rosterIds = [8484170];
  await service.setScoreSetting({ name: 'prospectMaxAge', value: 22 });
  await service.setScoreSetting({ name: 'youngPlayerMaxAge', value: 21 });
  result = await service.getTeamProspects('MTL');
  assert.deepEqual(ids(result.prospects), [8483424, 8484448, 8485598]);
  assert.deepEqual(result.youngPlayers, [], 'Fowler, 22, is over 21');
  assert.ok(result.prospects.every((prospect) => prospect.age <= 22));
});

/** A records.nhl.com draft payload with the given picks. */
function draftRecords(picks) {
  return {
    data: picks.map(([playerId, triCode]) => ({ playerId, triCode })),
    total: picks.length,
  };
}

/** A minimal player landing held by `triCode`. */
function landingHeldBy(playerId, triCode, lastName) {
  return {
    playerId,
    currentTeamAbbrev: triCode,
    firstName: { default: 'Test' },
    lastName: { default: lastName },
    position: 'C',
    birthDate: '2007-01-01',
    headshot: `${playerId}.png`,
    seasonTotals: [],
  };
}

test('API-TEAMCARD-09 Verify: the pool adds draft-record picks the team still holds', async () => {
  const repository = createMemoryRepository();
  const { service, nhlApi } = createService({
    teams: ['MTL', 'DET', 'UTA'],
    repository,
    routes: {
      ...landingRoutes(),
      '/prospects/MTL': PROSPECTS,
      // Arizona's 2023 pick is Utah's now; MTL's 2024 pick was traded to DET.
      '/records/draft/2023': draftRecords([[9003, 'ARI']]),
      '/records/draft/2024': draftRecords([
        [9001, 'MTL'],
        [9002, 'MTL'],
        [9004, 'MTL'],
        [9005, 'MTL'],
      ]),
      '/player/9001/landing': landingHeldBy(9001, 'MTL', 'Kept'),
      '/player/9002/landing': landingHeldBy(9002, 'DET', 'Traded'),
      '/player/9003/landing': landingHeldBy(9003, 'UTA', 'Moved'),
      '/player/9004/landing': landingHeldBy(9004, null, 'Unsigned'),
      '/player/9005/landing': () => {
        throw httpError(500);
      },
    },
  });
  const result = await service.refreshDueTeams();
  assert.deepEqual(
    result.failed,
    [],
    'a failed extra lookup never fails a team',
  );

  // Eight draft years, each fetched once.
  const recordCalls = nhlApi.calls.filter((call) =>
    call.startsWith('/records'),
  );
  assert.deepEqual(
    recordCalls,
    [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map(
      (year) => `/records/draft/${year}`,
    ),
  );

  // Both lists: the pool is checked here, not the young players split.
  const names = (triCode) => {
    const mapped = mapTeamProspects(
      repository.table.get(triCode),
      {},
      {
        todayMs: NOW,
      },
    );
    return [...mapped.prospects, ...mapped.youngPlayers].map(
      (prospect) => prospect.name,
    );
  };
  const mtl = names('MTL');
  assert.ok(mtl.includes('Test Kept'), 'a pick NHL does not list');
  assert.equal(mtl.length, Object.keys(LANDINGS).length + 1);
  assert.ok(!mtl.includes('Test Traded') && !mtl.includes('Test Unsigned'));
  assert.deepEqual(names('UTA'), ['Test Moved'], "Arizona's pick, Utah's now");
  assert.equal(repository.rights.get(9002), 'DET');

  // DET's next refresh looks up the player it holds now.
  repository.table.delete('DET');
  await service.refreshDueTeams();
  assert.deepEqual(names('DET'), ['Test Traded']);

  // Within six days the draft records are not fetched again.
  const before = nhlApi.calls.length;
  repository.table.delete('DET');
  await service.refreshDueTeams();
  assert.ok(
    !nhlApi.calls.slice(before).some((call) => call.startsWith('/records')),
  );
});

test('API-TEAMCARD-09 Verify: stored landings NHL does not list map like listed ones', () => {
  const row = storedRow({
    prospects: { forwards: [], defensemen: [], goalies: [] },
    landings: { 9001: landingHeldBy(9001, 'MTL', 'Kept') },
  });
  assert.deepEqual(mapTeamProspects(row, {}, { todayMs: NOW }).prospects, [
    {
      rank: 1,
      playerId: 9001,
      name: 'Test Kept',
      position: 'C',
      birthDate: '2007-01-01',
      headshot: '9001.png',
      currentTeam: null,
      currentLeague: null,
      draftYear: null,
      draftRound: null,
      draftOverall: null,
      draftDate: null,
      age: 19,
      currentSeason: null,
      score: 0,
      rankBasis: 'performance',
      alwaysListed: false,
      nhlEquivalentPoints: null,
    },
  ]);
});
