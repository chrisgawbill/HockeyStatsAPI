const assert = require('node:assert/strict');
const { test } = require('node:test');

const { SEED, REFERENCE } = require('./fixtures/prospects/scoringReference.js');
const {
  SCORE_MODEL,
  seasonAge,
  ageMultiplier,
  buildScoreModel,
  bandFor,
  scoreBenchmark,
  scoreDraftPosition,
  scoreProspect,
  rankProspects,
} = require('#slices/prospects/prospectScore.js');
const {
  mapCurrentSeason,
  pickCurrentClub,
  findLatestDraftYear,
  mapTeamProspects,
} = require('#slices/prospects/mappers/prospectMapper.js');

const LANDINGS = require('./fixtures/prospects/landings_MTL_trimmed.json');
const PROSPECTS = require('./fixtures/prospects/prospects_MTL_trimmed.json');

const TODAY_MS = Date.parse('2026-12-12T15:00:00Z');
const CONTEXT = {
  factors: REFERENCE.factors,
  todayMs: TODAY_MS,
  latestDraftYear: 2026,
};

function season(league, gamesPlayed, points, savePct = null) {
  return { league, gamesPlayed, goals: 0, assists: points, points, savePct };
}

/** A 2026 first-round pick, drafted 2026-06-26. */
function firstRounder(overall, currentSeason) {
  return {
    position: 'C',
    draftYear: 2026,
    draftRound: 1,
    draftOverall: overall,
    draftDate: '2026-06-26',
    season: currentSeason,
  };
}

test('API-TEAMCARD-07 Verify: the seeded reference data is sourced and matches the code', () => {
  assert.ok(SEED.LEAGUE_FACTORS.length > 0);
  for (const row of SEED.LEAGUE_FACTORS) {
    assert.ok(row.source?.trim(), `${row.league} names a source`);
    assert.ok(row.factor > 0 && row.factor <= 1, `${row.league} in (0, 1]`);
    assert.equal(typeof row.verified, 'boolean');
  }
  assert.equal(REFERENCE.factors.NHL.factor, 1);
  assert.equal(REFERENCE.factors.OHL.factor, 0.3);
  assert.equal(REFERENCE.factors['Hockey East'].factor, 0.38);
  for (const league of ['USHL', 'ECHL', 'CCHA', 'Atlantic Hockey America']) {
    assert.equal(REFERENCE.factors[league], undefined, `${league} unsourced`);
  }
  assert.equal(REFERENCE.conferences['Univ. of Denver'], 'NCHC');
  assert.equal(REFERENCE.conferences['Boston Univ.'], 'Hockey East');
  // The seeded settings are the code's defaults, name for name.
  assert.deepEqual(
    Object.fromEntries(SEED.SCORE_SETTINGS.map((row) => [row.name, row.value])),
    SCORE_MODEL,
  );
});

test('API-TEAMCARD-07 Verify: stored settings override the defaults', () => {
  const model = buildScoreModel([
    { name: 'skaterFullScorePoints82', value: '80' },
    { name: 'notASetting', value: 3 },
    { name: 'goalieHalfWeightGames', value: 'x' },
  ]);
  assert.equal(model.skaterFullScorePoints82, 80, 'numeric strings count');
  assert.equal(model.notASetting, undefined);
  assert.equal(model.goalieHalfWeightGames, SCORE_MODEL.goalieHalfWeightGames);
  assert.equal(buildScoreModel().draftTopScore, SCORE_MODEL.draftTopScore);
  assert.equal(bandFor(95), 'exceptional');
  assert.equal(bandFor(74.9), 'good');
  assert.equal(bandFor(59), null);
});

test('API-TEAMCARD-07 Verify: the seeded benchmarks score as reported', () => {
  const results = Object.fromEntries(
    SEED.SCORE_BENCHMARKS.map((benchmark) => [
      benchmark.name,
      scoreBenchmark(benchmark, REFERENCE),
    ]),
  );
  assert.deepEqual(results['OHL 1.0 ppg'], {
    score: 67.7,
    band: 'good',
    meetsTarget: true,
  });
  assert.equal(results['OHL 1.5 ppg'].band, 'great');
  // QMJHL 1.5 per game falls just short of great (its factor is lower).
  assert.deepEqual(
    Object.entries(results)
      .filter(([, result]) => !result.meetsTarget)
      .map(([name]) => name),
    ['QMJHL 1.5 ppg'],
  );
  assert.deepEqual(
    scoreBenchmark(
      { league: 'USHL', pointsPerGame: 1, target: 'good' },
      REFERENCE,
    ),
    { score: null, band: null, meetsTarget: false },
  );
});

test('API-TEAMCARD-07 Verify: a first-year first-rounder is listed and scored mostly by draft position', () => {
  const result = scoreProspect(
    firstRounder(5, season('USHL', 15, 10)),
    CONTEXT,
  );
  assert.equal(result.alwaysListed, true);
  assert.equal(result.rankBasis, 'draftPosition');
  // The USHL has no factor: pure draft position.
  assert.equal(result.score, Math.round(scoreDraftPosition(5) * 10) / 10);
  assert.equal(result.nhlEquivalentPoints, null);
  assert.equal(
    scoreProspect({ ...firstRounder(5), draftYear: 2025 }, CONTEXT)
      .alwaysListed,
    false,
  );
  assert.equal(
    scoreProspect({ ...firstRounder(40), draftRound: 2 }, CONTEXT).alwaysListed,
    false,
  );
});

test('API-TEAMCARD-07 Verify: stats move a first-year score as games grow', () => {
  // A 20th pick scoring at 75 NHL-equivalent points per 82 (100 on stats).
  const pointsFor = (games) => Math.round((games * 75) / (82 * 0.47));
  const scores = [0, 10, 40, 80].map(
    (games) =>
      scoreProspect(
        firstRounder(20, season('AHL', games, pointsFor(games))),
        CONTEXT,
      ).score,
  );
  for (let index = 1; index < scores.length; index += 1) {
    assert.ok(scores[index] > scores[index - 1], `${scores}`);
  }
  // Half the weight on stats at 40 games.
  const draftOnly = scoreDraftPosition(20);
  assert.ok(Math.abs(scores[2] - (draftOnly + 100) / 2) < 1.5, `${scores[2]}`);
  assert.equal(
    scoreProspect(firstRounder(20, season('AHL', 40, pointsFor(40))), CONTEXT)
      .rankBasis,
    'draftPosition',
    'exactly half is still draft based',
  );
  assert.equal(
    scoreProspect(firstRounder(20, season('AHL', 80, pointsFor(80))), CONTEXT)
      .rankBasis,
    'performance',
  );
});

test('API-TEAMCARD-07 Verify: an older prospect is scored by performance', () => {
  const older = {
    position: 'R',
    draftYear: 2022,
    draftRound: 1,
    draftOverall: 26,
    draftDate: null,
  };
  // 30 points in 30 AHL games: 1 x 0.47 x 82 = 38.5 -> (38.5 / 75) ** 0.35 = 79.2.
  const result = scoreProspect(
    { ...older, season: season('AHL', 30, 30) },
    CONTEXT,
  );
  assert.deepEqual(result, {
    score: 79.2,
    rankBasis: 'performance',
    alwaysListed: false,
    nhlEquivalentPoints: 38.5,
  });
  // Elite scoring is capped at 100.
  assert.equal(
    scoreProspect({ ...older, season: season('NHL', 30, 40) }, CONTEXT).score,
    100,
  );
  // Pick position no longer matters.
  assert.equal(
    scoreProspect(
      { ...older, draftOverall: 200, season: season('AHL', 30, 30) },
      CONTEXT,
    ).score,
    79.2,
  );
});

test('API-TEAMCARD-07 Verify: draft position alone never reaches 100', () => {
  // Product Owner: a 100 is exceptional, for only the best prospects.
  assert.equal(scoreDraftPosition(1), SCORE_MODEL.draftTopScore);
  assert.ok(SCORE_MODEL.draftTopScore < 100);
  const firstOverall = scoreProspect(
    firstRounder(1, season('USHL', 30, 40)),
    CONTEXT,
  );
  assert.equal(firstOverall.score, 90, 'no factor for the USHL: draft only');
  assert.ok(scoreDraftPosition(33) < scoreDraftPosition(1) / 2 + 0.01);
  // A strong season is not yet a 100: 60 NHL points per 82 games is 92.5.
  const strong = scoreProspect(
    {
      position: 'C',
      draftYear: 2022,
      draftRound: 2,
      draftOverall: 40,
      draftDate: null,
      season: season('NHL', 41, 30),
    },
    CONTEXT,
  );
  assert.equal(strong.score, 92.5);
});

test("API-TEAMCARD-07 Verify: the Product Owner's sense check for juniors and NCAA", () => {
  // Chris: a point per game in the NCAA is impressive; in the CHL, over a
  // point per game is good and 1.5 per game is ideal in a draft+1 or +2
  // season. Bands: good 60+, great 75+, exceptional 95+.
  const draftPlusOne = (league, ppg, conference = null) =>
    scoreProspect(
      {
        position: 'C',
        draftYear: 2025,
        draftRound: 3,
        draftOverall: 80,
        draftDate: '2025-06-27',
        season: { ...season(league, 40, 40 * ppg), conference },
      },
      CONTEXT,
    ).score;
  for (const league of ['OHL', 'WHL', 'QMJHL']) {
    const good = draftPlusOne(league, 1);
    const ideal = draftPlusOne(league, 1.5);
    assert.ok(good >= 60 && good < 75, `${league} 1.0 ppg good: ${good}`);
    assert.ok(ideal >= 70 && ideal < 95, `${league} 1.5 ppg: ${ideal}`);
  }
  assert.ok(draftPlusOne('OHL', 1.5) >= 75, 'OHL 1.5 ppg great');
  assert.ok(draftPlusOne('WHL', 1.5) >= 75, 'WHL 1.5 ppg great');
  for (const conference of ['NCHC', 'Hockey East', 'Big Ten']) {
    const impressive = draftPlusOne('NCAA', 1, conference);
    assert.ok(impressive >= 70, `NCAA ${conference} 1.0 ppg: ${impressive}`);
  }
  assert.ok(draftPlusOne('NCAA', 1, 'ECAC') >= 60, 'ECAC 1.0 ppg good');
});

test('API-TEAMCARD-07 Verify: an uncovered league falls back to draft position', () => {
  const older = {
    draftYear: 2023,
    draftRound: 3,
    draftOverall: 69,
    draftDate: '2023-06-28',
  };
  const draftScore = Math.round(scoreDraftPosition(69) * 10) / 10;

  const ushl = scoreProspect(
    { ...older, position: 'C', season: season('USHL', 20, 25) },
    CONTEXT,
  );
  assert.equal(ushl.score, draftScore);
  assert.equal(ushl.rankBasis, 'draftPosition');
  // An NCAA school without a known conference, or a conference without a
  // factor (CCHA), scores the same way.
  for (const conference of [null, 'CCHA']) {
    const ncaa = scoreProspect(
      {
        ...older,
        position: 'C',
        season: { ...season('NCAA', 20, 25), conference },
      },
      CONTEXT,
    );
    assert.equal(ncaa.score, draftScore, `conference ${conference}`);
  }
});

test('API-TEAMCARD-07 Verify: goalie stats phase in by games played', () => {
  // Product Owner: "Phase goalie stats in", so a small sample cannot top a team.
  const goalie = {
    position: 'G',
    draftYear: 2023,
    draftRound: 3,
    draftOverall: 69,
    draftDate: '2023-06-28',
  };
  const draftOnly = scoreDraftPosition(69);
  const at = (games, savePct) =>
    scoreProspect(
      { ...goalie, season: season('NCAA', games, 0, savePct) },
      CONTEXT,
    );
  const round1 = (value) => Math.round(value * 10) / 10;
  // .935 scores 100 on stats; half the weight at 8 games, three quarters at 24.
  assert.equal(at(8, 0.935).score, round1((100 + draftOnly) / 2));
  assert.equal(at(8, 0.935).rankBasis, 'draftPosition');
  assert.equal(at(24, 0.935).score, round1(0.75 * 100 + 0.25 * draftOnly));
  assert.equal(at(24, 0.935).rankBasis, 'performance');
  // One game counts a little; no save percentage is draft position alone.
  assert.ok(at(1, 0.955).score > round1(draftOnly));
  assert.equal(
    scoreProspect({ ...goalie, season: season('AHL', 0, 0, null) }, CONTEXT)
      .score,
    round1(draftOnly),
  );
  // .915 over 16 games: ((.915 - .88) / .055) ** 0.35 = 85.35 on stats,
  // weighted 2/3.
  const stats915 = 100 * (0.035 / 0.055) ** 0.35;
  assert.equal(at(16, 0.915).score, round1((2 / 3) * stats915 + draftOnly / 3));
  assert.equal(at(16, 0.915).nhlEquivalentPoints, null, 'none for goalies');
  // NHL save percentage counts .025 more: .907 there scores as .932.
  const nhl = scoreProspect(
    { ...goalie, season: season('NHL', 16, 0, 0.907) },
    CONTEXT,
  );
  const stats932 = 100 * (0.052 / 0.055) ** 0.35;
  assert.equal(nhl.score, round1((2 / 3) * stats932 + draftOnly / 3));
  // Undrafted: phased in against 0.
  assert.equal(
    scoreProspect(
      {
        ...goalie,
        draftYear: null,
        draftRound: null,
        draftOverall: null,
        draftDate: null,
        season: season('AHL', 8, 0, 0.935),
      },
      CONTEXT,
    ).score,
    50,
  );
});

test('API-TEAMCARD-07 Verify: an undrafted prospect gets a score', () => {
  const undrafted = {
    position: 'D',
    draftYear: null,
    draftRound: null,
    draftOverall: null,
    draftDate: null,
  };
  const scored = scoreProspect(
    { ...undrafted, season: season('AHL', 27, 20) },
    CONTEXT,
  );
  assert.equal(scored.rankBasis, 'performance');
  assert.ok(scored.score > 0);
  assert.equal(scored.alwaysListed, false);
  const noStats = scoreProspect(
    { ...undrafted, season: season('ECHL', 20, 15) },
    CONTEXT,
  );
  assert.equal(noStats.score, 0, 'a number even without usable stats');
});

test('API-TEAMCARD-07 Verify: currentSeason holds the real, unadjusted numbers', () => {
  // Goalie Jacob Fowler (real landing, 2026-12-12): NHL games this season.
  const fowlerClub = pickCurrentClub(LANDINGS['8484170'].seasonTotals);
  const fowler = mapCurrentSeason(fowlerClub, 'G');
  assert.equal(fowler.league, 'NHL');
  assert.equal(fowler.gamesPlayed, fowlerClub.gamesPlayed);
  assert.equal(fowler.savePct, fowlerClub.savePctg);
  assert.ok(fowler.savePct > 0.8 && fowler.savePct < 1, 'a fraction');

  const harris = mapCurrentSeason(
    pickCurrentClub(LANDINGS['8484422'].seasonTotals),
    'C',
    REFERENCE.conferences,
  );
  const harrisRow = LANDINGS['8484422'].seasonTotals.find(
    (row) => row.season === 20262027 && row.leagueAbbrev === 'NCAA',
  );
  assert.deepEqual(harris, {
    season: '20262027',
    league: 'NCAA',
    conference: 'NCHC',
    gamesPlayed: harrisRow.gamesPlayed,
    goals: harrisRow.goals,
    assists: harrisRow.assists,
    points: harrisRow.points,
    savePct: null,
  });
  assert.equal(mapCurrentSeason(null, 'C'), null);
  assert.equal(fowler.conference, null, 'only NCAA seasons have one');
  assert.equal(
    mapCurrentSeason(
      { leagueAbbrev: 'NCAA', teamName: { default: 'Maryville Univ.' } },
      'C',
      REFERENCE.conferences,
    ).conference,
    null,
    'a school not in the table',
  );

  const ranked = mapTeamProspects(
    {
      fetched_at: new Date(TODAY_MS),
      prospects: PROSPECTS,
      landings: LANDINGS,
    },
    {},
    { todayMs: TODAY_MS, reference: REFERENCE },
  ).prospects;
  const eriksson = ranked.find((prospect) => prospect.playerId === 8484448);
  assert.equal(eriksson.currentSeason.points, 12, 'not the NHL-equivalent');
  assert.equal(eriksson.nhlEquivalentPoints, 25.9);
});

test('API-TEAMCARD-07 Verify: ranking order and the latest draft year', () => {
  const ranked = rankProspects([
    { name: 'B', score: 50, draftOverall: 40 },
    { name: 'A', score: 50, draftOverall: 10 },
    { name: 'C', score: 80, draftOverall: null },
    { name: 'D', score: 10, draftOverall: null },
  ]);
  assert.deepEqual(
    ranked.map((prospect) => [prospect.rank, prospect.name]),
    [
      [1, 'C'],
      [2, 'A'],
      [3, 'B'],
      [4, 'D'],
    ],
  );
  assert.equal(findLatestDraftYear(Date.parse('2026-12-12T00:00:00Z')), 2026);
  assert.equal(findLatestDraftYear(Date.parse('2027-03-01T00:00:00Z')), 2026);
  assert.equal(findLatestDraftYear(Date.parse('2027-07-02T00:00:00Z')), 2027);
});

test('API-TEAMCARD-07 Verify: migration 021 creates the tables and seeds without overwriting', async () => {
  const calls = [];
  await SEED.up({
    async query(sql, params) {
      calls.push({ sql, params });
      return { rows: [] };
    },
  });
  for (const table of [
    'prospect_league_factors',
    'ncaa_conferences',
    'prospect_score_settings',
    'prospect_score_benchmarks',
  ]) {
    assert.ok(
      calls[0].sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
      table,
    );
  }
  const inserts = calls.slice(1);
  assert.equal(
    inserts.length,
    SEED.LEAGUE_FACTORS.length +
      SEED.NCAA_CONFERENCES.length +
      SEED.SCORE_SETTINGS.length +
      SEED.SCORE_BENCHMARKS.length,
  );
  assert.ok(inserts.every(({ sql }) => sql.includes('DO NOTHING')));
});

test('API-TEAMCARD-07 Verify: younger players get more for the same NHL-equivalent points', () => {
  // Product Owner: a 19-year-old's production counts more than a
  // 23-year-old's at the same NHLe.
  const at = (birthDate) =>
    scoreProspect(
      {
        position: 'C',
        birthDate,
        draftYear: 2024,
        draftRound: 2,
        draftOverall: 50,
        draftDate: '2024-06-28',
        season: { ...season('AHL', 40, 30), season: '20262027' },
      },
      CONTEXT,
    );
  const nineteen = at('2007-05-01');
  const twenty = at('2006-05-01');
  const twentyThree = at('2003-05-01');
  assert.equal(nineteen.nhlEquivalentPoints, twenty.nhlEquivalentPoints);
  assert.ok(nineteen.score > twenty.score && twenty.score > twentyThree.score);
  // At the reference age the points are unchanged: 30 / 40 x 0.47 x 82.
  const points = (30 / 40) * 0.47 * 82;
  assert.equal(twenty.score, Math.round(1000 * (points / 75) ** 0.35) / 10);
  assert.equal(
    nineteen.score,
    Math.round(1000 * ((points * 1.15) / 75) ** 0.35) / 10,
  );
  // Age on September 15: born on the 16th is a year younger that season.
  assert.equal(seasonAge('2006-09-15', '20262027'), 20);
  assert.equal(seasonAge('2006-09-16', '20262027'), 19);
  assert.equal(seasonAge(null, '20262027'), null);
  assert.equal(ageMultiplier(null), 1);
  assert.equal(ageMultiplier(19, { ...SCORE_MODEL, ageAdjustPerYear: 0 }), 1);
});
