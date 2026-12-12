const assert = require('node:assert/strict');
const createError = require('http-errors');
const { beforeEach, test } = require('node:test');
const jwt = require('jsonwebtoken');

const { makeTestApp, request } = require('./testApp.js');
const {
  buildAfterActionReports,
  createAfterActionReportService,
  mergeTeamGames,
} = require('#slices/afterActionReports/afterActionReportService.js');
const {
  createAfterActionReportsRouter,
  createFavoritesRouter,
} = require('#presentation/routes/afterActionReports.js');

const SECRET = 'test-session-secret';

beforeEach(() => {
  process.env.SESSION_JWT_SECRET = SECRET;
});

function authHeaders(userId = 7) {
  return {
    authorization: `Bearer ${jwt.sign({ userId }, SECRET, { expiresIn: '1h' })}`,
  };
}

function game(overrides) {
  return {
    gameId: 1,
    date: '2026-10-18',
    gameTime: '2026-10-18T23:00:00Z',
    homeTeam: 'TOR',
    homeLogo: 'tor.svg',
    homeScore: 4,
    awayTeam: 'MTL',
    awayLogo: 'mtl.svg',
    awayScore: 2,
    periodType: 'REG',
    isPlayoff: false,
    gameState: 'OFF',
    ...overrides,
  };
}

test('buildAfterActionReports reports completed games since favoriting, newest first, capped', () => {
  const { reports, unreadCount } = buildAfterActionReports({
    favorites: [{ triCode: 'TOR', since: '2026-10-15T18:30:00.000Z' }],
    gamesByTeam: {
      TOR: [
        game({ gameId: 1, date: '2026-10-14', gameTime: '2026-10-14T23:00:00Z' }),
        game({ gameId: 2, date: '2026-10-15', gameTime: '2026-10-15T23:00:00Z' }),
        game({ gameId: 3, date: '2026-10-18', gameTime: '2026-10-18T23:00:00Z', gameState: 'FINAL' }),
        game({ gameId: 4, date: '2026-10-19', gameTime: '2026-10-19T23:00:00Z', gameState: 'LIVE' }),
        game({ gameId: 5, date: '2026-10-21', gameTime: '2026-10-21T23:00:00Z', gameState: 'FUT' }),
      ],
    },
    readGameIds: [2],
  });

  assert.deepEqual(
    reports.map((report) => [report.gameId, report.read]),
    [
      [3, false],
      [2, true],
    ],
  );
  assert.equal(unreadCount, 1);

  // Favorited at 8:30pm Eastern (already Oct 19 UTC): tonight's game still
  // counts, last night's does not.
  const favorites = [{ triCode: 'TOR', since: '2026-10-19T00:30:00.000Z' }];
  const tonight = game({ gameId: 1, date: '2026-10-18', gameTime: '2026-10-18T23:00:00Z' });
  const lastNight = game({ gameId: 2, date: '2026-10-17', gameTime: '2026-10-17T23:00:00Z' });

  const { reports: late } = buildAfterActionReports({
    favorites,
    gamesByTeam: { TOR: [tonight, lastNight] },
    readGameIds: [],
  });

  assert.deepEqual(
    late.map((report) => report.gameId),
    [1],
  );

  // The inbox is capped and keeps the newest.
  const games = Array.from({ length: 30 }, (_, i) =>
    game({ gameId: i + 1, date: `2026-11-${String(i + 1).padStart(2, '0')}` }),
  );
  const { reports: capped } = buildAfterActionReports({
    favorites: [{ triCode: 'TOR', since: '2026-10-01T00:00:00.000Z' }],
    gamesByTeam: { TOR: games },
    readGameIds: [],
    limit: 25,
  });

  assert.equal(capped.length, 25);
  assert.equal(capped[0].gameId, 30);
});


test('a game between two favorites is one report; recent copies override season copies', () => {
  const shared = game({ gameId: 9 });
  const { reports } = buildAfterActionReports({
    favorites: [
      { triCode: 'TOR', since: '2026-10-01T00:00:00.000Z' },
      { triCode: 'MTL', since: '2026-10-01T00:00:00.000Z' },
    ],
    gamesByTeam: { TOR: [shared], MTL: [shared] },
    readGameIds: [],
  });

  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0].favoriteTeams, ['TOR', 'MTL']);

  // mergeTeamGames prefers the fresher recent copy of a game.
  const merged = mergeTeamGames(
    [game({ gameId: 1, gameState: 'LIVE' }), game({ gameId: 2 })],
    [game({ gameId: 1, gameState: 'OFF' })],
  );

  assert.equal(merged.length, 2);
  assert.equal(merged.find((game) => game.gameId === 1).gameState, 'OFF');
});



/** In-memory stand-in for the two tables, driven through the real repository SQL shape. */
function fakeStore() {
  const favorites = [];
  const reads = new Set();
  const client = {
    async query(sql, params) {
      if (sql.includes('SELECT team_tri_code')) {
        return {
          rows: favorites
            .filter((favorite) => favorite.user_id === params[0])
            .map((favorite) => ({ ...favorite })),
        };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('AS favorite_count')) {
        const userFavorites = favorites.filter((favorite) => favorite.user_id === params[0]);
        return {
          rows: [
            {
              is_already_favorite: userFavorites.some(
                (favorite) => favorite.team_tri_code === params[1] && favorite.league === params[2],
              ),
              favorite_count: userFavorites.length,
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO favorite_teams')) {
        if (
          !favorites.some(
            (favorite) =>
              favorite.user_id === params[0] &&
              favorite.team_tri_code === params[1] &&
              favorite.league === params[2],
          )
        ) {
          favorites.push({
            user_id: params[0],
            team_tri_code: params[1],
            league: params[2],
            created_at: '2026-10-10T12:00:00.000Z',
            tier: 'fan',
            label: null,
          });
        }
        return { rows: [] };
      }
      if (sql.includes('DELETE FROM favorite_teams')) {
        const index = favorites.findIndex(
          (favorite) =>
            favorite.user_id === params[0] &&
            favorite.team_tri_code === params[1] &&
            favorite.league === params[2],
        );
        if (index >= 0) favorites.splice(index, 1);
        return { rows: [] };
      }
      if (sql.includes('UPDATE favorite_teams') && sql.includes('tier =')) {
        const [user_id, triCode, changeTier, tier, changeLabel, label] = params;
        const favoriteRow = favorites.find(
          (favorite) => favorite.user_id === user_id && favorite.team_tri_code === triCode,
        );
        if (!favoriteRow) return { rows: [], rowCount: 0 };
        if (changeTier) favoriteRow.tier = tier;
        if (changeLabel) favoriteRow.label = label;
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT 1 FROM favorite_teams')) {
        const [user_id, triCode, league] = params;
        const rowCount = favorites.filter(
          (favorite) =>
            favorite.user_id === user_id &&
            favorite.team_tri_code === triCode &&
            favorite.league === league,
        ).length;
        return { rows: [], rowCount };
      }
      if (sql.includes('SET is_primary = false') && sql.includes('AND is_primary')) {
        const [user_id, triCode, league] = params;
        for (const favorite of favorites) {
          const isTarget = favorite.team_tri_code === triCode && favorite.league === league;
          if (favorite.user_id === user_id && favorite.is_primary && !isTarget) {
            favorite.is_primary = false;
          }
        }
        return { rows: [] };
      }
      if (sql.includes('SET is_primary')) {
        const [user_id, triCode, league] = params;
        const favoriteRow = favorites.find(
          (favorite) =>
            favorite.user_id === user_id &&
            favorite.team_tri_code === triCode &&
            favorite.league === league,
        );
        if (!favoriteRow) return { rows: [], rowCount: 0 };
        favoriteRow.is_primary = sql.includes('SET is_primary = true');
        if (
          favorites.filter((favorite) => favorite.user_id === user_id && favorite.is_primary)
            .length > 1
        ) {
          throw new Error('duplicate key value violates favorite_teams_one_primary_per_user');
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT game_id')) {
        return {
          rows: params[1]
            .filter((id) => reads.has(`${params[0]}:${id}`))
            .map((game_id) => ({ game_id: String(game_id) })),
        };
      }
      if (sql.includes('INSERT INTO after_action_report_reads')) {
        for (const id of params[1]) reads.add(`${params[0]}:${id}`);
        return { rows: [] };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
  return { withTransaction: (fn) => fn(client), favorites, reads };
}

/** AHL teams the fake AHL read service knows; TOR doubles as an NHL code. */
const AHL_TEAM_CODES = new Set(['TOR', 'BEL', 'ABB']);

function buildService({ scheduleService } = {}) {
  const store = fakeStore();
  const service = createAfterActionReportService({
    withTransaction: store.withTransaction,
    seasons: { getCurrentSeasonId: () => '20262027' },
    ahlReadService: {
      async findTeam(triCode) {
        if (!AHL_TEAM_CODES.has(triCode)) throw createError(404, 'Unknown AHL team.');
        return {};
      },
    },
    scheduleService: scheduleService ?? {
      getTeamSchedule: async () => ({
        games: [game({ gameId: 11, date: '2026-10-12' })],
      }),
      getRecentTeamGames: async () => ({
        games: [game({ gameId: 12, date: '2026-10-18' })],
      }),
    },
  });
  return { service, store };
}

test('service favorites round-trip with tri-code validation, and reports track read state', async () => {
  const { service } = buildService();

  const added = await service.addFavorite(7, 'tor');
  assert.deepEqual(
    added.favorites.map((favorite) => favorite.triCode),
    ['TOR'],
  );
  await service.addFavorite(7, 'TOR');
  assert.equal((await service.listFavorites(7)).length, 1);

  await assert.rejects(service.addFavorite(7, 'TORONTO'), { status: 400 });

  // At most five teams; re-favoriting one of them still works at the cap.
  for (const triCode of ['MTL', 'BOS', 'OTT', 'BUF']) await service.addFavorite(7, triCode);
  await assert.rejects(service.addFavorite(7, 'DET'), {
    status: 409,
    message: 'You can favorite at most 5 teams.',
  });
  assert.equal((await service.listFavorites(7)).length, 5);
  await service.addFavorite(7, 'TOR');
  for (const triCode of ['MTL', 'BOS', 'OTT', 'BUF']) await service.removeFavorite(7, triCode);


  // Reports carry read state and can be marked read one by one or all at once.

  let inbox = await service.listReports(7);
  assert.deepEqual(
    inbox.reports.map((report) => report.gameId),
    [12, 11],
  );
  assert.equal(inbox.unreadCount, 2);

  await service.markRead(7, '12');
  inbox = await service.listReports(7);
  assert.equal(inbox.unreadCount, 1);
  assert.equal(inbox.reports.find((report) => report.gameId === 12).read, true);

  const all = await service.markAllRead(7);
  assert.equal(all.unreadCount, 0);
  assert.equal((await service.listReports(7)).unreadCount, 0);

  await assert.rejects(service.markRead(7, 'abc'), { status: 400 });

  const removed = await service.removeFavorite(7, 'TOR');
  assert.deepEqual(removed.favorites, []);
});


test('service returns an empty inbox without favorites and survives a failed team', async () => {
  const { service } = buildService({
    scheduleService: {
      getTeamSchedule: async (triCode) => {
        if (triCode === 'BOS') throw new Error('NHL down');
        return { games: [game({ gameId: 21 })] };
      },
      getRecentTeamGames: async (triCode) => {
        if (triCode === 'BOS') throw new Error('NHL down');
        return { games: [] };
      },
    },
  });

  assert.deepEqual(await service.listReports(7), {
    reports: [],
    unreadCount: 0,
  });

  await service.addFavorite(7, 'BOS');
  await service.addFavorite(7, 'TOR');
  const inbox = await service.listReports(7);
  assert.deepEqual(
    inbox.reports.map((report) => report.gameId),
    [21],
  );
});

test('favorites and report routes require a session', async () => {
  const neverCalled = new Proxy(
    {},
    {
      get: () => async () => {
        throw new Error('should not be called without auth');
      },
    },
  );

  const favorites = makeTestApp(
    '/api/favorites',
    createFavoritesRouter({ afterActionReportService: neverCalled }),
  );
  const reports = makeTestApp(
    '/api/after-action-reports',
    createAfterActionReportsRouter({ afterActionReportService: neverCalled }),
  );

  assert.equal((await request(favorites, '/api/favorites')).status, 401);
  assert.equal(
    (await request(reports, '/api/after-action-reports')).status,
    401,
  );
});

test('routes pass the session user through to the service', async () => {
  const calls = [];
  const afterActionReportService = {
    listFavorites: async (userId) => {
      calls.push(['list', userId]);
      return [];
    },
    addFavorite: async (userId, triCode) => {
      calls.push(['add', userId, triCode]);
      return { favorites: [{ triCode, since: 'x' }] };
    },
    removeFavorite: async (userId, triCode) => {
      calls.push(['remove', userId, triCode]);
      return { favorites: [] };
    },
    listReports: async (userId) => {
      calls.push(['reports', userId]);
      return { reports: [], unreadCount: 0 };
    },
    markRead: async (userId, gameId) => {
      calls.push(['read', userId, gameId]);
    },
    markAllRead: async (userId) => {
      calls.push(['readAll', userId]);
      return { reports: [], unreadCount: 0 };
    },
  };
  const favorites = makeTestApp(
    '/api/favorites',
    createFavoritesRouter({ afterActionReportService }),
  );
  const reports = makeTestApp(
    '/api/after-action-reports',
    createAfterActionReportsRouter({ afterActionReportService }),
  );
  const headers = authHeaders(7);

  assert.deepEqual((await request(favorites, '/api/favorites', { headers })).body, {
    favorites: [],
  });
  assert.equal(
    (
      await request(favorites, '/api/favorites/TOR', {
        method: 'PUT',
        headers,
      })
    ).body.favorites[0].triCode,
    'TOR',
  );
  await request(favorites, '/api/favorites/TOR', { method: 'DELETE', headers });
  await request(reports, '/api/after-action-reports', { headers });
  const readResponse = await request(
    reports,
    '/api/after-action-reports/2026020001/read',
    { method: 'POST', headers },
  );
  assert.equal(readResponse.status, 204);
  await request(reports, '/api/after-action-reports/read-all', {
    method: 'POST',
    headers,
  });

  assert.deepEqual(calls, [
    ['list', 7],
    ['add', 7, 'TOR'],
    ['remove', 7, 'TOR'],
    ['reports', 7],
    ['read', 7, '2026020001'],
    ['readAll', 7],
  ]);
});


test('favorite teams default to fan, PATCH edits tier/label, and re-PUT keeps them', async () => {
  const { service } = buildService();
  const added = await service.addFavorite(7, 'TOR');
  assert.equal(added.favorites[0].tier, 'fan');
  assert.equal(added.favorites[0].label, null);
  assert.equal(added.favorites[0].pushMuted, false);

  const tierOnly = await service.updateCategory(7, 'tor', { tier: 'diehard' });
  assert.deepEqual(
    [tierOnly.favorites[0].tier, tierOnly.favorites[0].label],
    ['diehard', null],
  );
  const afterLabelOnlyPatch = await service.updateCategory(7, 'TOR', {
    label: '  My West Coast team  ',
  });
  assert.deepEqual(
    [afterLabelOnlyPatch.favorites[0].tier, afterLabelOnlyPatch.favorites[0].label],
    ['diehard', 'My West Coast team'],
  );
  const afterEmojiPatch = await service.updateCategory(7, 'TOR', {
    tier: 'curious',
    label: '\u2764\uFE0F',
  });
  assert.deepEqual(
    [afterEmojiPatch.favorites[0].tier, afterEmojiPatch.favorites[0].label],
    ['curious', '\u2764\uFE0F'],
  );
  const twentyFourHearts = '\u2764\uFE0F'.repeat(24);
  assert.equal(
    (await service.updateCategory(7, 'TOR', { label: twentyFourHearts })).favorites[0]
      .label,
    twentyFourHearts,
  );

  // A family emoji is one character but five code points.
  const twentyFourFamilyEmoji = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'.repeat(24);
  assert.equal(
    (await service.updateCategory(7, 'TOR', { label: twentyFourFamilyEmoji })).favorites[0]
      .label,
    twentyFourFamilyEmoji,
  );
  await assert.rejects(
    service.updateCategory(7, 'TOR', { label: 'a' + '\u0301'.repeat(600) }),
    { status: 400 },
  );
  await service.updateCategory(7, 'TOR', { label: twentyFourHearts });

  const afterRefavorite = await service.addFavorite(7, 'TOR');
  assert.deepEqual(
    [afterRefavorite.favorites[0].tier, afterRefavorite.favorites[0].label],
    ['curious', twentyFourHearts],
  );

  for (const clearingBody of [{ label: null }, { label: '   ' }, { label: '' }]) {
    await service.updateCategory(7, 'TOR', { label: 'x' });
    const afterClear = await service.updateCategory(7, 'TOR', clearingBody);
    assert.equal(afterClear.favorites[0].label, null);
    assert.equal(afterClear.favorites[0].tier, 'curious');
  }
});

test('favorite team PATCH validation: 400 for bad input, 404 when not a favorite', async () => {
  const { service } = buildService();
  await service.addFavorite(7, 'TOR');
  const bad = [
    ['TOR', { tier: 'superfan' }],
    ['TOR', { tier: null }],
    ['TOR', { label: 'a'.repeat(25) }],
    ['TOR', { label: '\u2764\uFE0F'.repeat(25) }],
    ['TOR', { label: 5 }],
    ['TOR', {}],
    ['TOR', undefined],
    ['TOR', []],
    ['XX', { tier: 'fan' }],
  ];
  for (const [code, body] of bad) {
    await assert.rejects(service.updateCategory(7, code, body), { status: 400 });
  }
  await assert.rejects(service.updateCategory(7, 'MTL', { tier: 'fan' }), {
    status: 404,
  });
  await assert.rejects(service.updateCategory(8, 'TOR', { tier: 'fan' }), {
    status: 404,
  });
});

test('PATCH /api/favorites/:triCode requires a session and returns the full list', async () => {
  const { service } = buildService();
  const app = makeTestApp(
    '/api/favorites',
    createFavoritesRouter({ afterActionReportService: service }),
  );
  const headers = authHeaders(7);
  const patch = (path, body) =>
    request(app, path, {
      method: 'PATCH',
      headers: {
        ...headers,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(JSON.stringify(body))),
      },
      body: JSON.stringify(body),
    });

  assert.equal(
    (await request(app, '/api/favorites/TOR', { method: 'PATCH' })).status,
    401,
  );
  await request(app, '/api/favorites/TOR', { method: 'PUT', headers });

  const ok = await patch('/api/favorites/TOR', { tier: 'diehard', label: 'Home' });
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.body), ['favorites']);
  assert.deepEqual(ok.body.favorites[0], {
    league: 'nhl',
    triCode: 'TOR',
    since: '2026-10-10T12:00:00.000Z',
    pushMuted: false,
    tier: 'diehard',
    label: 'Home',
    isPrimary: false,
  });
  const got = await request(app, '/api/favorites', { headers });
  assert.deepEqual(got.body, ok.body);

  assert.equal((await patch('/api/favorites/TOR', { tier: 'bad' })).status, 400);
  assert.equal((await patch('/api/favorites/TOR', {})).status, 400);
  assert.equal(
    (await patch('/api/favorites/TOR', { label: 'a'.repeat(25) })).status,
    400,
  );
  assert.equal((await patch('/api/favorites/MTL', { tier: 'fan' })).status, 404);
});

test('API-AHL-03 Verify: favorite teams share the cap of 5 across leagues, key on league, and only NHL ones report', async () => {
  const scheduledTeams = [];
  const { service } = buildService({
    scheduleService: {
      getTeamSchedule: async (triCode) => {
        scheduledTeams.push(triCode);
        return { games: [game({ gameId: 11 })] };
      },
      getRecentTeamGames: async () => ({ games: [] }),
    },
  });

  await assert.rejects(service.addFavorite(7, 'XYZ', 'ahl'), { status: 404 });
  await assert.rejects(service.addFavorite(7, 'TORONTO', 'ahl'), { status: 400 });
  for (const triCode of ['TOR', 'MTL', 'BOS']) await service.addFavorite(7, triCode);
  await service.addFavorite(7, 'tor', 'ahl');
  const { favorites } = await service.addFavorite(7, 'BEL', 'ahl');
  assert.deepEqual(
    favorites.map((favorite) => `${favorite.league}:${favorite.triCode}`),
    ['nhl:TOR', 'nhl:MTL', 'nhl:BOS', 'ahl:TOR', 'ahl:BEL'],
  );

  await assert.rejects(service.addFavorite(7, 'OTT'), { status: 409 });
  await assert.rejects(service.addFavorite(7, 'ABB', 'ahl'), { status: 409 });
  await service.addFavorite(7, 'TOR', 'ahl');

  // Only NHL favorites load schedules and produce reports.
  const { reports } = await service.listReports(7);
  assert.deepEqual(scheduledTeams.sort(), ['BOS', 'MTL', 'TOR']);
  assert.deepEqual(reports[0].favoriteTeams, ['TOR', 'MTL', 'BOS']);

  const afterRemoval = await service.removeFavorite(7, 'TOR', 'ahl');
  assert.deepEqual(
    afterRemoval.favorites.map((favorite) => `${favorite.league}:${favorite.triCode}`),
    ['nhl:TOR', 'nhl:MTL', 'nhl:BOS', 'ahl:BEL'],
  );
});

function primaryTriCodes(favorites) {
  return favorites.filter((favorite) => favorite.isPrimary).map((favorite) => favorite.triCode);
}

test('API-TEAMCARD-01 Verify: setting B after A leaves only B primary', async () => {
  const { service } = buildService();
  await service.addFavorite(7, 'TOR');
  await service.addFavorite(7, 'MTL');
  const fresh = await service.listFavorites(7);
  assert.deepEqual(primaryTriCodes(fresh), [], 'nothing is primary by default');

  const afterA = await service.setPrimary(7, 'tor');
  assert.deepEqual(primaryTriCodes(afterA.favorites), ['TOR']);
  const afterB = await service.setPrimary(7, 'MTL');
  assert.deepEqual(primaryTriCodes(afterB.favorites), ['MTL']);
  const again = await service.setPrimary(7, 'MTL');
  assert.deepEqual(primaryTriCodes(again.favorites), ['MTL'], 'setting it twice is harmless');
});

test('API-TEAMCARD-01 Verify: clearing and unfavoriting leave no primary', async () => {
  const { service } = buildService();
  await service.addFavorite(7, 'TOR');
  await service.setPrimary(7, 'TOR');
  const cleared = await service.clearPrimary(7, 'TOR');
  assert.deepEqual(primaryTriCodes(cleared.favorites), []);

  await service.setPrimary(7, 'TOR');
  await service.removeFavorite(7, 'TOR');
  await service.addFavorite(7, 'TOR');
  assert.deepEqual(primaryTriCodes(await service.listFavorites(7)), [], 'refavoriting does not restore it');
});

test('API-TEAMCARD-01 Verify: primary is per user and needs an NHL favorite', async () => {
  const { service } = buildService();
  await service.addFavorite(7, 'TOR');
  await service.addFavorite(8, 'MTL');
  await service.addFavorite(7, 'BEL', 'ahl');
  await service.setPrimary(7, 'TOR');
  await service.setPrimary(8, 'MTL');
  assert.deepEqual(primaryTriCodes(await service.listFavorites(7)), ['TOR']);
  assert.deepEqual(primaryTriCodes(await service.listFavorites(8)), ['MTL']);

  await assert.rejects(service.setPrimary(7, 'MTL'), { status: 404 });
  await assert.rejects(service.clearPrimary(7, 'MTL'), { status: 404 });
  await assert.rejects(service.setPrimary(7, 'BEL', 'ahl'), { status: 409 });
  await assert.rejects(service.setPrimary(7, 'TORONTO'), { status: 400 });
  assert.deepEqual(primaryTriCodes(await service.listFavorites(7)), ['TOR']);
});

test('API-TEAMCARD-01 Verify: primary routes need a session and return the full list', async () => {
  const { service } = buildService();
  const app = makeTestApp(
    '/api/favorites',
    createFavoritesRouter({ afterActionReportService: service }),
  );
  const headers = authHeaders(7);
  assert.equal((await request(app, '/api/favorites/TOR/primary', { method: 'PUT' })).status, 401);
  assert.equal(
    (await request(app, '/api/favorites/TOR/primary', { method: 'PUT', headers })).status,
    404,
  );
  await request(app, '/api/favorites/TOR', { method: 'PUT', headers });
  await request(app, '/api/favorites/BEL?league=ahl', { method: 'PUT', headers });

  const set = await request(app, '/api/favorites/TOR/primary', { method: 'PUT', headers });
  assert.equal(set.status, 200);
  assert.deepEqual(Object.keys(set.body), ['favorites']);
  assert.deepEqual(primaryTriCodes(set.body.favorites), ['TOR']);
  assert.equal(
    (await request(app, '/api/favorites/BEL/primary?league=ahl', { method: 'PUT', headers })).status,
    409,
  );
  assert.equal(
    (await request(app, '/api/favorites/TOR/primary?league=xyz', { method: 'PUT', headers })).status,
    400,
  );

  const cleared = await request(app, '/api/favorites/TOR/primary', { method: 'DELETE', headers });
  assert.equal(cleared.status, 200);
  assert.deepEqual(primaryTriCodes(cleared.body.favorites), []);
  const listed = await request(app, '/api/favorites', { headers });
  assert.ok(listed.body.favorites.every((favorite) => favorite.isPrimary === false));
});
