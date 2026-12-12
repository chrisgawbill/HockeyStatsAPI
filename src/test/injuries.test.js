const assert = require('node:assert/strict');
const { test } = require('node:test');

const { makeTestApp, request } = require('./testApp.js');
const {
  toNameKey,
  buildRosterMatcher,
  listEspnTeamEntries,
  describeInjury,
  mapEspnInjury,
  listActiveManualRows,
  mergeInjuries,
  mapManualInjury,
} = require('#slices/injuries/mappers/injuryMapper.js');
const { createInjuryService } = require('#slices/injuries/injuryService.js');
const { createTeamRouter } = require('#presentation/routes/team.js');

// A trimmed copy of ESPN's real league injuries payload read 2026-12-12
// (Anaheim, Boston, Los Angeles, New Jersey and Tampa Bay; athlete links
// left out).
const ESPN = require('./fixtures/injuries/espn_injuries_trimmed.json');

// 2026-12-12 16:00 Eastern.
const NOW = Date.parse('2026-12-12T21:00:00Z');
const CACHE_TYPES = { INJURIES: 'injuries' };

function httpError(status) {
  return Object.assign(new Error(`HTTP ${status}`), { response: { status } });
}

function manualRow(overrides = {}) {
  return {
    tri_code: 'BOS',
    name: 'Nikita Zadorov',
    player_id: null,
    position: 'D',
    status: 'out',
    detail: 'Forearm',
    expected_return: '2027-02-01',
    updated_at: new Date('2026-12-12T18:00:00Z'),
    ...overrides,
  };
}

/** A cache that only ever holds fresh entries (expired ones read as null). */
function createCache() {
  const entries = new Map();
  return {
    entries,
    CACHE_TYPES,
    async readCache(type, key) {
      return entries.get(`${type}:${key}`) ?? null;
    },
    async writeCache(type, key, value) {
      entries.set(`${type}:${key}`, value);
    },
  };
}

function createHarness({
  espn = () => ESPN,
  manualRows = [],
  roster = { players: [] },
} = {}) {
  const harness = { espnCalls: 0, manualRows, saved: [], deleted: [] };
  harness.cache = createCache();
  harness.service = createInjuryService({
    espnApi: {
      axiosEspnNhl: {
        async get(path) {
          assert.equal(path, '/injuries');
          harness.espnCalls += 1;
          return { data: espn() };
        },
      },
    },
    cache: harness.cache,
    withTransaction: (callback) => callback({}),
    rosterService: {
      getRoster: async () => {
        if (roster instanceof Error) throw roster;
        return roster;
      },
    },
    seasons: { getCurrentSeasonId: () => '20262027' },
    repository: {
      async listManualInjuries(client, triCode) {
        return harness.manualRows.filter(
          (row) => triCode === null || row.tri_code === triCode,
        );
      },
      async saveManualInjury(client, entry) {
        harness.saved.push(entry);
      },
      async deleteManualInjury(client, entry) {
        harness.deleted.push(entry);
        return true;
      },
    },
    now: () => NOW,
  });
  return harness;
}

test('API-TEAMCARD-05 Verify: maps saved ESPN entries to the route contract', () => {
  const [zadorov, pastrnak, lindholm] = listEspnTeamEntries(ESPN, 'BOS');
  assert.equal(listEspnTeamEntries(ESPN, 'BOS').length, 3);
  assert.deepEqual(
    mapEspnInjury(
      zadorov,
      buildRosterMatcher([{ id: 101, name: 'Nikita Zadorov' }]),
    ),
    {
      playerId: 101,
      name: 'Nikita Zadorov',
      position: 'D',
      status: 'out',
      detail: 'Right Forearm (Fracture)',
      expectedReturn: '2027-02-13',
      lastUpdated: '2026-12-12T15:07:00.000Z',
      source: 'espn',
    },
  );
  const mapped = mapEspnInjury(pastrnak);
  assert.equal(mapped.playerId, null, 'ESPN ids are not NHL ids');
  assert.equal(mapped.position, 'R', 'RW is the NHL R');
  assert.equal(mapped.status, 'injured-reserve');
  assert.equal(mapped.detail, 'Lower Body');
  assert.equal(mapEspnInjury(lindholm).detail, 'Right Wrist (Surgery)');

  const [byfield] = listEspnTeamEntries(ESPN, 'LAK');
  assert.equal(mapEspnInjury(byfield).status, 'day-to-day');
  const nj = listEspnTeamEntries(ESPN, 'NJD').map((entry) =>
    mapEspnInjury(entry),
  );
  assert.equal(nj.length, 5);
  assert.equal(
    nj.find((player) => player.name === 'Jesper Bratt').detail,
    'Face',
    '"Not Specified" left out',
  );
  assert.equal(
    nj.find((player) => player.name === 'Jesper Bratt').position,
    'L',
  );
  assert.equal(listEspnTeamEntries(ESPN, 'TBL').length, 7);
  assert.deepEqual(listEspnTeamEntries(ESPN, 'CBJ'), [], 'a healthy team');
});

test('API-TEAMCARD-05 Verify: missing ESPN fields map to null', () => {
  assert.deepEqual(mapEspnInjury({}), {
    playerId: null,
    name: null,
    position: null,
    status: null,
    detail: null,
    expectedReturn: null,
    lastUpdated: null,
    source: 'espn',
  });
  assert.equal(
    mapEspnInjury({ status: 'Suspension', details: { returnDate: 'soon' } })
      .status,
    'suspension',
  );
  assert.equal(
    mapEspnInjury({ details: { returnDate: 'soon' } }).expectedReturn,
    null,
  );
  assert.equal(
    describeInjury({ type: 'Undisclosed', detail: 'Surgery' }),
    'Undisclosed (Surgery)',
  );
  assert.equal(describeInjury({ detail: 'Illness' }), 'Illness');
  assert.equal(describeInjury({ type: 'Not Specified' }), null);
});

test('API-TEAMCARD-05 Verify: names match across sources despite accents and case', () => {
  assert.equal(toNameKey('Nikita Zádorov.'), toNameKey('NIKITA  ZADOROV'));
  assert.equal(toNameKey('Tim Stützle'), toNameKey('TIM STUTZLE'));
  assert.equal(toNameKey("Sam O'Reilly"), 'samoreilly');
});

test('API-TEAMCARD-05 Verify: roster matching takes short first names, never a guess', () => {
  // Seen live 2026-12-12: ESPN's Joe Veleno and Sam Montembeault are
  // Joseph and Samuel on the NHL rosters.
  const match = buildRosterMatcher([
    { id: 1, name: 'Joseph Veleno' },
    { id: 2, name: 'Samuel Montembeault' },
    { id: 3, name: 'James van Riemsdyk' },
    { id: 4, name: 'Matthew Tkachuk' },
    { id: 5, name: 'Matthias Tkachuk' },
  ]);
  assert.equal(
    match({ name: 'Joe Veleno', firstName: 'Joe', lastName: 'Veleno' }),
    1,
  );
  assert.equal(
    match({
      name: 'Sam Montembeault',
      firstName: 'Sam',
      lastName: 'Montembeault',
    }),
    2,
  );
  assert.equal(
    match({
      name: 'James van Riemsdyk',
      firstName: 'James',
      lastName: 'van Riemsdyk',
    }),
    3,
  );
  assert.equal(
    match({ name: 'Matt Tkachuk', firstName: 'Matt', lastName: 'Tkachuk' }),
    null,
    'two fit',
  );
  assert.equal(
    match({
      name: 'Matthew Tkachuk',
      firstName: 'Matthew',
      lastName: 'Tkachuk',
    }),
    4,
  );
  assert.equal(
    match({ name: 'Max Domi', firstName: 'Max', lastName: 'Domi' }),
    null,
  );
  assert.equal(buildRosterMatcher()({ name: 'Joe Veleno' }), null);
});

test('API-TEAMCARD-05 Verify: manual entries replace or add, and expire after their return date', () => {
  const rows = [
    manualRow(),
    manualRow({ name: 'Charlie Coyle', expected_return: null }),
    manualRow({ name: 'Old Injury', expected_return: '2026-12-11' }),
    manualRow({ name: 'Back Today', expected_return: '2026-12-12' }),
  ];
  const active = listActiveManualRows(rows, '2026-12-12').map(mapManualInjury);
  assert.deepEqual(
    active.map((player) => player.name),
    ['Nikita Zadorov', 'Charlie Coyle', 'Back Today'],
  );
  const espn = listEspnTeamEntries(ESPN, 'BOS').map((entry) =>
    mapEspnInjury(
      entry,
      buildRosterMatcher([{ id: 101, name: 'Nikita Zadorov' }]),
    ),
  );
  const merged = mergeInjuries(espn, active);
  assert.equal(merged.length, 5);
  const zadorov = merged.find((player) => player.name === 'Nikita Zadorov');
  assert.equal(zadorov.source, 'manual');
  assert.equal(zadorov.expectedReturn, '2027-02-01');
  assert.equal(zadorov.playerId, 101, 'keeps the id ESPN matched');
  assert.equal(merged.filter((player) => player.source === 'espn').length, 2);
});

test('API-TEAMCARD-05 Verify: ESPN is called once per cache lifetime for every team', async () => {
  const harness = createHarness({
    roster: { players: [{ id: 101, name: 'Nikita Zadorov' }] },
  });
  const [bos, tbl, cbj] = await Promise.all([
    harness.service.getTeamInjuries('BOS'),
    harness.service.getTeamInjuries('tbl'),
    harness.service.getTeamInjuries('CBJ'),
  ]);
  assert.equal(harness.espnCalls, 1, 'concurrent reads share one fetch');
  await harness.service.getTeamInjuries('NJD');
  assert.equal(harness.espnCalls, 1, 'later reads use the cached payload');
  assert.deepEqual(
    harness.cache.entries.get('injuries:nhl'),
    ESPN,
    'raw payload cached',
  );

  assert.equal(bos.updatedAt, '2026-12-12T20:46:59.000Z', "ESPN's feed time");
  assert.equal(bos.source, 'espn');
  assert.equal(bos.players.length, 3);
  assert.equal(bos.players[0].playerId, 101);
  assert.equal(tbl.players.length, 7);
  assert.deepEqual(cbj.players, [], 'a healthy team is an empty list');
  assert.equal(cbj.source, 'espn');
});

test('API-TEAMCARD-05 Verify: ESPN down is a clear error, or the manual entries', async () => {
  const down = () => {
    throw httpError(503);
  };
  const noManual = createHarness({ espn: down });
  await assert.rejects(noManual.service.getTeamInjuries('BOS'), (error) => {
    assert.equal(error.status, 503);
    assert.match(error.message, /ESPN could not be reached/);
    return true;
  });

  const withManual = createHarness({ espn: down, manualRows: [manualRow()] });
  const response = await withManual.service.getTeamInjuries('BOS');
  assert.equal(response.source, 'manual');
  assert.equal(response.updatedAt, '2026-12-12T18:00:00.000Z');
  assert.deepEqual(
    response.players.map((player) => [player.name, player.source]),
    [['Nikita Zadorov', 'manual']],
  );
  await assert.rejects(withManual.service.getTeamInjuries('TBL'), {
    status: 503,
  });

  const malformed = createHarness({ espn: () => ({ status: 'error' }) });
  await assert.rejects(malformed.service.getTeamInjuries('BOS'), {
    status: 503,
  });
  assert.equal(malformed.cache.entries.size, 0, 'a bad payload is not cached');
});

test('API-TEAMCARD-05 Verify: a roster failure only leaves NHL ids null', async () => {
  const harness = createHarness({ roster: new Error('NHL down') });
  const response = await harness.service.getTeamInjuries('BOS');
  assert.equal(response.players.length, 3);
  assert.ok(response.players.every((player) => player.playerId === null));
});

test('API-TEAMCARD-05 Verify: manual entries are validated and matched to the roster', async () => {
  const harness = createHarness({
    roster: { players: [{ id: 202, name: 'Charlie Coyle' }] },
  });
  assert.deepEqual(
    await harness.service.saveManualInjury({
      triCode: 'bos',
      name: ' Charlie Coyle ',
      status: 'day-to-day',
      expectedReturn: '2026-12-14',
    }),
    { triCode: 'BOS', name: 'Charlie Coyle', playerId: 202 },
  );
  assert.equal(harness.saved[0].nameKey, 'charliecoyle');
  await assert.rejects(
    harness.service.saveManualInjury({
      triCode: 'BOS',
      name: 'X',
      status: 'hurt',
    }),
    { status: 400 },
  );
  await assert.rejects(
    harness.service.saveManualInjury({
      triCode: 'BOS',
      name: 'X',
      status: 'out',
      expectedReturn: '12/14',
    }),
    { status: 400 },
  );
  await assert.rejects(
    harness.service.saveManualInjury({
      triCode: 'BOSTON',
      name: 'X',
      status: 'out',
    }),
    { status: 400 },
  );
  assert.equal(
    await harness.service.removeManualInjury({
      triCode: 'BOS',
      name: 'charlie coyle',
    }),
    true,
  );
  assert.deepEqual(harness.deleted, [
    { triCode: 'BOS', nameKey: 'charliecoyle' },
  ]);
});

test('API-TEAMCARD-05 Verify: GET /team/injuries/:triCode', async () => {
  const harness = createHarness();
  const app = makeTestApp(
    '/team',
    createTeamRouter({ injuryService: harness.service }),
  );
  const found = await request(app, '/team/injuries/BOS');
  assert.equal(found.status, 200);
  assert.deepEqual(Object.keys(found.body), ['updatedAt', 'source', 'players']);
  assert.deepEqual(Object.keys(found.body.players[0]), [
    'playerId',
    'name',
    'position',
    'status',
    'detail',
    'expectedReturn',
    'lastUpdated',
    'source',
  ]);
  assert.equal(
    (await request(app, '/team/injuries/CBJ')).body.players.length,
    0,
  );
  assert.equal((await request(app, '/team/injuries/B0S')).status, 400);
  assert.equal(
    (await request(app, '/team/injuries/BOS?league=ahl')).status,
    404,
  );

  const down = createHarness({
    espn: () => {
      throw httpError(500);
    },
  });
  const downApp = makeTestApp(
    '/team',
    createTeamRouter({ injuryService: down.service }),
  );
  const unavailable = await request(downApp, '/team/injuries/BOS');
  assert.equal(unavailable.status, 503);
  assert.match(unavailable.body.error, /unavailable/);
});
