/**
 * Monte Carlo playoff odds (API-TEAMCARD-04, model approved by the Product
 * Owner 2026-12-12). Pure: no I/O, and the same seed always gives the same
 * result.
 *
 * Each run plays the remaining regular season, seeds both conferences in the
 * NHL format (top 3 per division, two wild cards) and plays the fixed NHL
 * bracket to a champion. Approximations: head-to-head points are not a
 * tiebreaker (the order is points, regulation wins, regulation plus overtime
 * wins, wins, current goal differential, then a coin flip), and every
 * overtime or shootout win counts toward regulation plus overtime wins.
 */

/** The approved model's parameters, kept together so they are easy to tune. */
const SIMULATION_MODEL = {
  runs: 10000,
  /** Games of .500 hockey added to every team's record when rating it. */
  regressionGames: 20,
  /** Added to the home team's win chance in every game. */
  homeIceEdge: 0.04,
  /** Share of regular-season games that reach overtime or a shootout. */
  overtimeShare: 0.23,
};

const MIN_WIN_CHANCE = 0.05;
const MAX_WIN_CHANCE = 0.95;
const PLAYOFF_SEEDS = 8;
const SERIES_WINS_NEEDED = 4;
/** Whether the higher seed is home in games 1-7 (2-2-1-1-1). */
const HIGHER_SEED_HOME_GAMES = [true, true, false, false, true, false, true];
/** How many runs are played between yields to the event loop. */
const RUNS_PER_BATCH = 250;

/**
 * Seeded uniform random numbers in [0, 1) (mulberry32), so tests and a
 * night's run can be reproduced.
 */
function createSeededRandom(seed) {
  let state = seed >>> 0;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Points percentage pulled toward .500 by the model's regression games. */
function rateTeamStrength(team, regressionGames) {
  return (
    (team.points + regressionGames) / (2 * (team.gamesPlayed + regressionGames))
  );
}

/** The home team's chance to win one game: log5 of the strengths plus home ice. */
function calculateHomeWinChance(homeStrength, awayStrength, homeIceEdge) {
  const homeEdgeOverAway = homeStrength * (1 - awayStrength);
  const awayEdgeOverHome = awayStrength * (1 - homeStrength);
  const evenChance =
    homeEdgeOverAway / (homeEdgeOverAway + awayEdgeOverHome || 1);
  return Math.min(
    MAX_WIN_CHANCE,
    Math.max(MIN_WIN_CHANCE, evenChance + homeIceEdge),
  );
}

/**
 * Orders two simulated season records, better first: points, regulation
 * wins, regulation plus overtime wins, wins, goal differential, coin flip.
 */
function compareSimulatedRecords(first, second) {
  return (
    second.points - first.points ||
    second.regulationWins - first.regulationWins ||
    second.regulationPlusOtWins - first.regulationPlusOtWins ||
    second.wins - first.wins ||
    second.goalDifferential - first.goalDifferential ||
    second.coinFlip - first.coinFlip
  );
}

/** Orders two finished-season records by the NHL's own league standings. */
function compareNhlStandingsOrder(first, second) {
  return first.leagueSequence - second.leagueSequence;
}

/** Copies each team's current record into a fresh per-run record. */
function startSeasonRecords(teams, random) {
  return teams.map((team) => ({
    team,
    points: team.points,
    wins: team.wins,
    regulationWins: team.regulationWins,
    regulationPlusOtWins: team.regulationPlusOtWins,
    goalDifferential: team.goalDifferential,
    coinFlip: random(),
  }));
}

/** Plays every remaining game into the records. */
function playRemainingGames(records, scheduledGames, model, random) {
  for (const game of scheduledGames) {
    const homeWins = random() < game.homeWinChance;
    const winner = records[homeWins ? game.homeIndex : game.awayIndex];
    const loser = records[homeWins ? game.awayIndex : game.homeIndex];
    winner.points += 2;
    winner.wins += 1;
    winner.regulationPlusOtWins += 1;
    if (random() < model.overtimeShare) {
      loser.points += 1;
    } else {
      winner.regulationWins += 1;
    }
  }
}

/**
 * Seeds one conference from its records in final order, best first. Seeds:
 * 1-2 division winners, 3-4 division second places, 5-6 third places, 7-8
 * wild cards (each pair in standings order). Returns the seed of every
 * qualifier and the first round as two bracket halves of two series each;
 * the better division winner's half meets the second wild card.
 */
function seedConference(rankedRecords) {
  const divisionNames = [
    ...new Set(rankedRecords.map((record) => record.team.division)),
  ];
  const divisions = divisionNames.map((divisionName) =>
    rankedRecords
      .filter((record) => record.team.division === divisionName)
      .slice(0, 3),
  );
  const divisionQualifiers = new Set(divisions.flat());
  const wildCards = rankedRecords
    .filter((record) => !divisionQualifiers.has(record))
    .slice(0, 2);
  const [topDivision, bottomDivision] = divisions.sort(
    (first, second) =>
      rankedRecords.indexOf(first[0]) - rankedRecords.indexOf(second[0]),
  );

  const seedByRecord = new Map();
  for (let place = 0; place < 3; place += 1) {
    const pair = [topDivision[place], bottomDivision[place]].sort(
      (first, second) =>
        rankedRecords.indexOf(first) - rankedRecords.indexOf(second),
    );
    seedByRecord.set(pair[0], place * 2 + 1);
    seedByRecord.set(pair[1], place * 2 + 2);
  }
  seedByRecord.set(wildCards[0], 7);
  seedByRecord.set(wildCards[1], 8);

  const bracketHalves = [
    [
      [topDivision[0], wildCards[1]],
      [topDivision[1], topDivision[2]],
    ],
    [
      [bottomDivision[0], wildCards[0]],
      [bottomDivision[1], bottomDivision[2]],
    ],
  ];
  return { seedByRecord, bracketHalves };
}

/**
 * Plays a best-of-seven series game by game; the team higher in the league
 * standings has home ice. Returns the winning record.
 */
function playSeries(firstRecord, secondRecord, leagueRank, model, random) {
  const [higherSeed, lowerSeed] =
    leagueRank.get(firstRecord) < leagueRank.get(secondRecord)
      ? [firstRecord, secondRecord]
      : [secondRecord, firstRecord];
  let higherSeedWins = 0;
  let lowerSeedWins = 0;
  for (const higherSeedIsHome of HIGHER_SEED_HOME_GAMES) {
    const [homeRecord, awayRecord] = higherSeedIsHome
      ? [higherSeed, lowerSeed]
      : [lowerSeed, higherSeed];
    const homeWins =
      random() <
      calculateHomeWinChance(
        homeRecord.team.strength,
        awayRecord.team.strength,
        model.homeIceEdge,
      );
    if ((homeRecord === higherSeed) === homeWins) higherSeedWins += 1;
    else lowerSeedWins += 1;
    if (higherSeedWins === SERIES_WINS_NEEDED) return higherSeed;
    if (lowerSeedWins === SERIES_WINS_NEEDED) return lowerSeed;
  }
  throw new Error('A best-of-seven series ended without a winner.');
}

/** Plays one conference's bracket and returns its champion record. */
function playConferenceBracket(bracketHalves, leagueRank, model, random) {
  const halfWinners = bracketHalves.map((half) => {
    const [firstSeriesWinner, secondSeriesWinner] = half.map(
      ([firstRecord, secondRecord]) =>
        playSeries(firstRecord, secondRecord, leagueRank, model, random),
    );
    return playSeries(
      firstSeriesWinner,
      secondSeriesWinner,
      leagueRank,
      model,
      random,
    );
  });
  return playSeries(halfWinners[0], halfWinners[1], leagueRank, model, random);
}

/** Per-team counters for every outcome the result reports. */
function createOutcomeTally(teams) {
  return teams.map(() => ({
    playoffRuns: 0,
    seedRuns: new Array(PLAYOFF_SEEDS + 1).fill(0),
    opponentRuns: new Map(),
    cupRuns: 0,
  }));
}

/** Adds one run's seeds, first-round opponents and champion to the tally. */
function tallyRun(tally, conferenceSeedings, champion) {
  for (const { seedByRecord, bracketHalves } of conferenceSeedings) {
    for (const [record, seed] of seedByRecord) {
      const teamTally = tally[record.team.index];
      teamTally.playoffRuns += 1;
      teamTally.seedRuns[seed] += 1;
    }
    for (const [firstRecord, secondRecord] of bracketHalves.flat()) {
      countOpponent(tally[firstRecord.team.index], secondRecord.team.triCode);
      countOpponent(tally[secondRecord.team.index], firstRecord.team.triCode);
    }
  }
  tally[champion.team.index].cupRuns += 1;
}

/** Counts one run against a first-round opponent. */
function countOpponent(teamTally, opponentTriCode) {
  teamTally.opponentRuns.set(
    opponentTriCode,
    (teamTally.opponentRuns.get(opponentTriCode) ?? 0) + 1,
  );
}

/** Plays one full run: the rest of the season, seeding, and the playoffs. */
function playOneRun({ teams, scheduledGames, compareRecords, model, random }) {
  const records = startSeasonRecords(teams, random);
  playRemainingGames(records, scheduledGames, model, random);
  const rankedRecords = [...records].sort(compareRecords);
  const leagueRank = new Map(
    rankedRecords.map((record, rankIndex) => [record, rankIndex]),
  );
  const conferenceNames = [...new Set(teams.map((team) => team.conference))];
  const conferenceSeedings = conferenceNames.map((conferenceName) =>
    seedConference(
      rankedRecords.filter(
        (record) => record.team.conference === conferenceName,
      ),
    ),
  );
  const conferenceChampions = conferenceSeedings.map(({ bracketHalves }) =>
    playConferenceBracket(bracketHalves, leagueRank, model, random),
  );
  const champion = playSeries(
    conferenceChampions[0],
    conferenceChampions[1],
    leagueRank,
    model,
    random,
  );
  return { conferenceSeedings, champion };
}

/** A count of runs as a percentage with one decimal. */
function toPercent(runCount, runs) {
  return Math.round((runCount / runs) * 1000) / 10;
}

/** The most likely seed, the lower number on a tie; null when never seeded. */
function pickProjectedSeed(seedRuns) {
  let projectedSeed = null;
  for (let seed = 1; seed <= PLAYOFF_SEEDS; seed += 1) {
    if (seedRuns[seed] > (projectedSeed ? seedRuns[projectedSeed] : 0)) {
      projectedSeed = seed;
    }
  }
  return projectedSeed;
}

/** Turns one team's counters into the route's team shape. */
function formatTeamOdds(team, teamTally, runs) {
  const seedOdds = {};
  for (let seed = 1; seed <= PLAYOFF_SEEDS; seed += 1) {
    if (teamTally.seedRuns[seed] > 0) {
      seedOdds[seed] = toPercent(teamTally.seedRuns[seed], runs);
    }
  }
  const firstRoundOpponents = [...teamTally.opponentRuns]
    .sort(
      ([firstCode, firstRuns], [secondCode, secondRuns]) =>
        secondRuns - firstRuns || firstCode.localeCompare(secondCode),
    )
    .map(([triCode, opponentRuns]) => ({
      triCode,
      pct: toPercent(opponentRuns, runs),
    }));
  return {
    triCode: team.triCode,
    playoffOdds: toPercent(teamTally.playoffRuns, runs),
    seedOdds,
    projectedSeed: pickProjectedSeed(teamTally.seedRuns),
    firstRoundOpponents,
    cupOdds: toPercent(teamTally.cupRuns, runs),
  };
}

/** Checks the league can be seeded: two conferences of two divisions each. */
function assertSeedableLeague(teams) {
  const conferenceNames = [...new Set(teams.map((team) => team.conference))];
  if (conferenceNames.length !== 2) {
    throw new Error(`Expected 2 conferences, got ${conferenceNames.length}.`);
  }
  for (const conferenceName of conferenceNames) {
    const conferenceTeams = teams.filter(
      (team) => team.conference === conferenceName,
    );
    const divisionNames = new Set(conferenceTeams.map((team) => team.division));
    const smallestDivision = Math.min(
      ...[...divisionNames].map(
        (divisionName) =>
          conferenceTeams.filter((team) => team.division === divisionName)
            .length,
      ),
    );
    if (
      divisionNames.size !== 2 ||
      smallestDivision < 3 ||
      conferenceTeams.length < PLAYOFF_SEEDS
    ) {
      throw new Error(`Conference ${conferenceName} cannot be seeded.`);
    }
  }
}

/** Indexes the teams, rates them, and resolves each game to team indexes. */
function prepareLeague(teams, remainingGames, model) {
  const preparedTeams = teams.map((team, index) => ({
    ...team,
    index,
    strength: rateTeamStrength(team, model.regressionGames),
  }));
  const indexByTriCode = new Map(
    preparedTeams.map((team) => [team.triCode, team.index]),
  );
  const scheduledGames = remainingGames.map((game) => {
    const homeIndex = indexByTriCode.get(game.homeTeam);
    const awayIndex = indexByTriCode.get(game.awayTeam);
    if (homeIndex === undefined || awayIndex === undefined) {
      throw new Error(
        `Game ${game.awayTeam} at ${game.homeTeam} has a team missing from the standings.`,
      );
    }
    return {
      homeIndex,
      awayIndex,
      homeWinChance: calculateHomeWinChance(
        preparedTeams[homeIndex].strength,
        preparedTeams[awayIndex].strength,
        model.homeIceEdge,
      ),
    };
  });
  return { preparedTeams, scheduledGames };
}

/** Resolves on the next event loop turn, so a long run does not block requests. */
function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Simulates the rest of the season and the playoffs `runs` times.
 *
 * @param {{
 *   teams: Array<{ triCode: string, conference: string, division: string,
 *     gamesPlayed: number, points: number, wins: number,
 *     regulationWins: number, regulationPlusOtWins: number,
 *     goalDifferential: number, leagueSequence: number }>,
 *   remainingGames: Array<{ homeTeam: string, awayTeam: string }>,
 *   compareRecords?: (first: any, second: any) => number,
 *   seed: number,
 *   model?: typeof SIMULATION_MODEL,
 * }} league `compareRecords` orders the final records; the default is the
 *   model's tiebreakers, `compareNhlStandingsOrder` keeps the NHL's own order.
 * @returns {Promise<{ runs: number, teams: any[] }>} percentages 0-100
 */
async function simulatePlayoffOdds({
  teams,
  remainingGames,
  compareRecords = compareSimulatedRecords,
  seed,
  model = SIMULATION_MODEL,
}) {
  assertSeedableLeague(teams);
  const { preparedTeams, scheduledGames } = prepareLeague(
    teams,
    remainingGames,
    model,
  );
  const random = createSeededRandom(seed);
  const tally = createOutcomeTally(preparedTeams);
  for (let run = 0; run < model.runs; run += 1) {
    if (run > 0 && run % RUNS_PER_BATCH === 0) await yieldToEventLoop();
    const { conferenceSeedings, champion } = playOneRun({
      teams: preparedTeams,
      scheduledGames,
      compareRecords,
      model,
      random,
    });
    tallyRun(tally, conferenceSeedings, champion);
  }
  return {
    runs: model.runs,
    teams: preparedTeams.map((team) =>
      formatTeamOdds(team, tally[team.index], model.runs),
    ),
  };
}

module.exports = {
  SIMULATION_MODEL,
  simulatePlayoffOdds,
  compareNhlStandingsOrder,
  calculateHomeWinChance,
  createSeededRandom,
};
