const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const jwt = require('jsonwebtoken');

const { makeTestApp, request, jsonRequest } = require('./testApp.js');
const { spec, findSpecPath, assertMatchesSpec } = require('./openapiContract.js');
const {
  buildSpec,
  serializeSpec,
  SPEC_PATH,
} = require('#presentation/openapi/buildSpec.js');
const { createApp } = require('#composition/app.js');
const { createAuthRouter } = require('#presentation/routes/auth.js');
const { createBoardGameRouter } = require('#presentation/routes/boardGame.js');
const { createHealthRouter } = require('#presentation/routes/health.js');
const { createTeamRouter } = require('#presentation/routes/team.js');
const { version } = require('../../package.json');

/**
 * Every route the web app calls, from the `api/` modules of HockeyStatsWebApp
 * (react/src, main on 2026-12-20). ARCH-12 generates its types from these.
 */
const WEB_APP_ROUTES = [
  'GET /schedule',
  'GET /schedule/{gameID}',
  'GET /schedule/landing/{gameID}',
  'GET /schedule/playbyplay/{gameID}',
  'GET /standings',
  'GET /standings/playoff-odds',
  'GET /player/skater/statLeaders/{statIndicator}',
  'GET /player/goalie/statLeaders/{statIndicator}',
  'GET /player/skater/summary',
  'GET /player/skater/corsi',
  'GET /player/skater/faceoffs',
  'GET /player/goalie/summary',
  'GET /player/stats/version',
  'GET /team',
  'GET /team/{teamId}',
  'GET /team/roster/{triCode}',
  'GET /team/lines/{triCode}',
  'GET /team/schedule/{triCode}',
  'GET /team/injuries/{triCode}',
  'GET /team/young-core-recent/{triCode}',
  'GET /team/prospects/{triCode}',
  'GET /health',
  'GET /health/cache-usage',
  'POST /api/auth/google',
  'POST /api/auth/discord',
  'GET /api/auth/me',
  'GET /api/board-game/streak',
  'PUT /api/board-game/streak',
  'GET /api/favorites',
  'DELETE /api/favorites/trim-notice',
  'PUT /api/favorites/{triCode}',
  'PATCH /api/favorites/{triCode}',
  'DELETE /api/favorites/{triCode}',
  'PUT /api/favorites/{triCode}/push-mute',
  'PUT /api/favorites/{triCode}/primary',
  'DELETE /api/favorites/{triCode}/primary',
  'GET /api/after-action-reports',
  'POST /api/after-action-reports/read-all',
  'POST /api/after-action-reports/{gameId}/read',
  'GET /api/push/config',
  'POST /api/push/subscriptions',
  'DELETE /api/push/subscriptions',
  'GET /api/push/notifications',
  'PUT /api/push/notifications',
  'GET /api/push/weekly-report',
  'PUT /api/push/weekly-report',
  'GET /api/favorite-players',
  'PUT /api/favorite-players/{playerId}',
  'PATCH /api/favorite-players/{playerId}',
  'DELETE /api/favorite-players/{playerId}',
  'PUT /api/favorite-players/{playerId}/push-mute',
  'GET /api/weekly-player-reports',
  'GET /api/weekly-player-reports/{weekStart}',
  'POST /api/weekly-player-reports/{weekStart}/read',
];

const SESSION_SECRET = 'openapi-test-secret';

function sessionHeaders(userId = 7) {
  process.env.SESSION_JWT_SECRET = SESSION_SECRET;
  return {
    authorization: `Bearer ${jwt.sign({ userId }, SESSION_SECRET, { expiresIn: '1h' })}`,
  };
}

/** Runs `fn` with DIAGNOSTICS_PASSPHRASE set, then restores it. */
async function withDiagnosticsKey(key, fn) {
  const previous = process.env.DIAGNOSTICS_PASSPHRASE;
  process.env.DIAGNOSTICS_PASSPHRASE = key;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.DIAGNOSTICS_PASSPHRASE;
    else process.env.DIAGNOSTICS_PASSPHRASE = previous;
  }
}

test('the committed openapi.json is what the route annotations generate', () => {
  assert.equal(
    fs.readFileSync(SPEC_PATH, 'utf8'),
    serializeSpec(buildSpec()),
    'openapi/openapi.json is out of date: run pnpm openapi:generate',
  );
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(spec.info.version, version);
});

test('every route the web app calls is documented, with its responses', () => {
  const documented = Object.entries(spec.paths).flatMap(([specPath, item]) =>
    Object.keys(item).map((method) => `${method.toUpperCase()} ${specPath}`),
  );
  for (const route of WEB_APP_ROUTES) {
    assert.ok(documented.includes(route), `${route} is not documented`);
    const [method, specPath] = route.split(' ');
    const { responses } = spec.paths[specPath][method.toLowerCase()];
    assert.ok(
      Object.keys(responses).some((status) => /^2/.test(status)),
      `${route} has no success response`,
    );
    assert.ok(responses.default, `${route} has no error response`);
  }
});

test('request paths resolve to the most specific documented path', () => {
  assert.equal(findSpecPath('/schedule/'), '/schedule');
  assert.equal(findSpecPath('/schedule/2025020001?league=nhl'), '/schedule/{gameID}');
  assert.equal(findSpecPath('/schedule/landing/2025020001'), '/schedule/landing/{gameID}');
  assert.equal(findSpecPath('/api/favorites/trim-notice'), '/api/favorites/trim-notice');
  assert.equal(findSpecPath('/api/favorites/TOR'), '/api/favorites/{triCode}');
  assert.equal(findSpecPath('/rivalries/TOR'), null);
});

test('a response that stops matching the spec fails', () => {
  const game = {
    gameId: 2025020001,
    date: '2025-10-07',
    gameTime: '2025-10-07T23:00:00Z',
    dayOfWeek: 'Tue',
    venue: 'Scotiabank Arena',
    homeTeam: 'TOR',
    homeLogo: 'home.svg',
    homeScore: null,
    awayTeam: 'MTL',
    awayLogo: 'away.svg',
    awayScore: null,
    broadcasts: [],
    ticketLink: '',
    gameCenter: '',
    isPlayoff: false,
    isPreseason: false,
    playoffRound: null,
    periodType: null,
    seriesWins: null,
    topSeedTeamAbbrev: null,
    bottomSeedTeamAbbrev: null,
    gameState: 'FUT',
  };
  const exchange = (body) => ({
    method: 'GET',
    path: '/schedule',
    status: 200,
    body: { games: [body] },
  });

  assertMatchesSpec(exchange(game));
  const { gameState, ...withoutState } = game;
  assert.ok(gameState);
  assert.throws(
    () => assertMatchesSpec(exchange(withoutState)),
    /must have required property 'gameState'/,
  );
  assert.throws(
    () => assertMatchesSpec(exchange({ ...game, gameId: '2025020001' })),
    /gameId must be integer/,
  );
  assert.throws(
    () => assertMatchesSpec({ ...exchange(game), body: { error: 'x' } }),
    /must have required property 'games'/,
  );
  assert.throws(
    () =>
      assertMatchesSpec({
        method: 'PUT',
        path: '/api/push/notifications',
        requestBody: { enabled: 'yes' },
        status: 200,
        body: { enabled: true },
      }),
    /request body does not match/,
  );
});

test('GET /openapi.json serves the document behind the diagnostics key', async () => {
  // Every service is an empty stub; rate limiters fall back to the defaults.
  const stubContainer = new Proxy(
    {},
    { get: (target, key) => (String(key).endsWith('RateLimiter') ? undefined : {}) },
  );
  const app = createApp(stubContainer);
  await withDiagnosticsKey('openapi-key', async () => {
    assert.equal((await request(app, '/openapi.json')).status, 401);
    const response = await request(app, '/openapi.json', {
      headers: { 'x-diagnostics-key': 'openapi-key' },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, spec);
  });
});

test('GET /health/cache-usage matches the spec', async () => {
  const sizes = { sections: { schedule: 2048 }, largestSection: { type: 'schedule', size: 2048 }, total: 2048 };
  const app = makeTestApp(
    '/health',
    createHealthRouter({
      cache: {
        getCacheUsage: async () => ({
          storageMode: 'filesystem',
          primaryStore: 'filesystem',
          ...sizes,
          local: sizes,
          external: {
            configured: false,
            reachable: false,
            sections: {},
            totalEntries: 0,
            totalBytes: 0,
            tableBytes: 0,
          },
        }),
      },
    }),
  );
  await withDiagnosticsKey('cache-key', async () => {
    const response = await request(app, '/health/cache-usage', {
      headers: { 'x-diagnostics-key': 'cache-key' },
    });
    assert.equal(response.status, 200);
  });
});

test('Google sign-in and the session user match the spec', async () => {
  const app = makeTestApp(
    '/api/auth',
    createAuthRouter({
      authService: {
        signInWithGoogle: async () => ({ token: 'session-token', email: 'fan@example.com' }),
        getSessionUser: async () => ({ email: 'fan@example.com' }),
      },
    }),
  );
  const signIn = await jsonRequest(app, '/api/auth/google', {
    method: 'POST',
    body: JSON.stringify({ credential: 'google-credential' }),
  });
  assert.equal(signIn.status, 200);
  const me = await request(app, '/api/auth/me', {
    headers: { authorization: 'Bearer session-token' },
  });
  assert.equal(me.status, 200);
});

test('PUT /api/board-game/streak matches the spec', async () => {
  const streak = { wins: { '2026-12-19': true }, lastWinDate: '2026-12-19' };
  const app = makeTestApp(
    '/api/board-game',
    createBoardGameRouter({
      boardGameStreakService: { putStreakForUser: async () => streak },
    }),
  );
  const response = await jsonRequest(app, '/api/board-game/streak', {
    method: 'PUT',
    headers: sessionHeaders(),
    body: JSON.stringify(streak),
  });
  assert.equal(response.status, 200);
});

test('GET /team/lines matches the spec with and without a game', async () => {
  const lines = {
    source: 'shifts',
    game: { gameId: 2025020001, gameDate: '2025-10-07', opponent: 'MTL', homeAway: 'home' },
    forwardLines: [
      {
        players: [
          { id: 1, slot: 'LW' },
          { id: 2, slot: 'C' },
          { id: 3, slot: 'RW' },
        ],
        togetherSeconds: 512,
      },
    ],
    defensePairs: [
      {
        players: [
          { id: 4, slot: 'LD' },
          { id: 5, slot: 'RD' },
        ],
        togetherSeconds: 840,
      },
    ],
    goalies: { starterId: 6 },
  };
  const empty = {
    source: 'none',
    game: null,
    forwardLines: [],
    defensePairs: [],
    goalies: { starterId: null },
  };
  for (const answer of [lines, empty]) {
    const app = makeTestApp(
      '/team',
      createTeamRouter({ lineService: { getLines: async () => answer } }),
    );
    const response = await request(app, '/team/lines/TOR');
    assert.equal(response.status, 200);
  }
});
