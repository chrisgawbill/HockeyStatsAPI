const defaultRepository = require('#slices/playoffOdds/playoffOddsRepository.js');
const {
  simulatePlayoffOdds,
  compareNhlStandingsOrder,
} = require('#slices/playoffOdds/playoffSimulation.js');

/**
 * The NHL day a call belongs to is the Eastern date 12 hours earlier, so the
 * night's calls (evening through early morning) all count for the day whose
 * games they wait on.
 */
const NHL_DAY_OFFSET_MS = 12 * 60 * 60 * 1000;
const NHL_DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
});
/** Scoreboard states that let the night's run go ahead (a postponed game is not waited on). */
const SETTLED_GAME_STATES = new Set(['FINAL', 'OFF', 'PPD']);
const POSTPONED_GAME_STATE = 'PPD';

/** The NHL day (Eastern YYYY-MM-DD) whose games a call at `nowMs` waits on. */
function getNhlDay(nowMs) {
  return NHL_DAY_FORMAT.format(new Date(nowMs - NHL_DAY_OFFSET_MS));
}

/** A raw NHL standings row as the simulation reads it. */
function readStandingsTeam(standingsRow) {
  return {
    triCode: standingsRow.teamAbbrev?.default,
    conference: standingsRow.conferenceName,
    division: standingsRow.divisionName,
    gamesPlayed: standingsRow.gamesPlayed ?? 0,
    points: standingsRow.points ?? 0,
    wins: standingsRow.wins ?? 0,
    regulationWins: standingsRow.regulationWins ?? 0,
    regulationPlusOtWins: standingsRow.regulationPlusOtWins ?? 0,
    goalDifferential: standingsRow.goalDifferential ?? 0,
    leagueSequence: standingsRow.leagueSequence ?? 0,
  };
}

/**
 * Regular-season games still to play after `nhlDay`: every later game, plus
 * earlier ones that were postponed and not yet replayed.
 */
function listRemainingGames(scheduleGames, nhlDay) {
  return scheduleGames.filter(
    (game) =>
      !game.isPlayoff &&
      !game.isPreseason &&
      (game.date > nhlDay || game.gameState === POSTPONED_GAME_STATE),
  );
}

/**
 * Why the standings and schedule cannot be simulated together, or null when
 * they can. Every team's games played plus games left must be the same
 * season length; otherwise the standings have not caught up with the night's
 * finals yet (the next call tries again).
 */
function findLeagueMismatch(teams, remainingGames, seasonId, standingsRows) {
  if (teams.length === 0) return 'no-standings';
  if (
    standingsRows.some(
      (row) => row.seasonId != null && String(row.seasonId) !== seasonId,
    )
  ) {
    return 'standings-not-current-season';
  }
  const gamesLeftByTriCode = new Map(teams.map((team) => [team.triCode, 0]));
  for (const game of remainingGames) {
    for (const triCode of [game.homeTeam, game.awayTeam]) {
      if (!gamesLeftByTriCode.has(triCode)) return 'schedule-team-unknown';
      gamesLeftByTriCode.set(triCode, gamesLeftByTriCode.get(triCode) + 1);
    }
  }
  const seasonLengths = new Set(
    teams.map(
      (team) => team.gamesPlayed + gamesLeftByTriCode.get(team.triCode),
    ),
  );
  if (seasonLengths.size !== 1) return 'standings-behind-schedule';
  if (seasonLengths.has(0)) return 'no-schedule';
  return null;
}

/** A stored row in the route's shape. */
function mapPlayoffOddsRow(playoffOddsRow) {
  return {
    simulatedAt: new Date(playoffOddsRow.simulated_at).toISOString(),
    basedOnGamesThrough: playoffOddsRow.based_on_games_through,
    runs: playoffOddsRow.runs,
    teams: playoffOddsRow.teams,
  };
}

/**
 * Nightly playoff odds (API-TEAMCARD-04): the notifier's scheduled call runs
 * one simulation per NHL day once all of that day's games are final, stores
 * it, and every request reads the stored result.
 *
 * @param {{
 *   withTransaction: (callback: (client: any) => Promise<any>) => Promise<any>,
 *   seasons: typeof import('#platform/seasonHelper.js'),
 *   standingsService: { fetchCurrentStandingsRows: () => Promise<any[]> },
 *   scheduleService: { getSeasonSchedule: (seasonId: string) => Promise<{ games: any[] }> },
 *   fetchScoreboardGames: (date: string) => Promise<any[]>,
 *   repository?: typeof defaultRepository,
 *   simulate?: typeof simulatePlayoffOdds,
 * }} deps
 */
function createPlayoffOddsService({
  withTransaction,
  seasons,
  standingsService,
  scheduleService,
  fetchScoreboardGames,
  repository = defaultRepository,
  simulate = simulatePlayoffOdds,
}) {
  /** The season's stored odds row, or null before its first run. */
  function readStoredOdds(seasonId) {
    return withTransaction((client) =>
      repository.readPlayoffOdds(client, seasonId),
    );
  }

  /** Why tonight's run should not happen yet, or null when it should. */
  async function findReasonToWait(storedOdds, nhlDay) {
    if (storedOdds?.season_over) return 'season-over';
    if (storedOdds && storedOdds.based_on_games_through >= nhlDay) {
      return 'already-ran';
    }
    const nhlDayGames = await fetchScoreboardGames(nhlDay);
    const isEveryGameSettled = nhlDayGames.every((game) =>
      SETTLED_GAME_STATES.has(game.gameState),
    );
    return isEveryGameSettled ? null : 'games-not-final';
  }

  /** Simulates from fresh standings and the season schedule and stores the result. */
  async function simulateAndStore({ seasonId, nhlDay, nowMs }) {
    const [standingsRows, seasonSchedule] = await Promise.all([
      standingsService.fetchCurrentStandingsRows(),
      scheduleService.getSeasonSchedule(seasonId),
    ]);
    const teams = standingsRows.map(readStandingsTeam);
    const remainingGames = listRemainingGames(seasonSchedule.games, nhlDay);
    const mismatch = findLeagueMismatch(
      teams,
      remainingGames,
      seasonId,
      standingsRows,
    );
    if (mismatch) return { ran: false, reason: mismatch };

    const isSeasonOver = remainingGames.length === 0;
    const startedMs = Date.now();
    const simulation = await simulate({
      teams,
      remainingGames,
      compareRecords: isSeasonOver ? compareNhlStandingsOrder : undefined,
      seed: Number(nhlDay.replaceAll('-', '')),
    });
    const durationMs = Date.now() - startedMs;
    await withTransaction((client) =>
      repository.savePlayoffOdds(client, {
        seasonId,
        basedOnGamesThrough: nhlDay,
        simulatedAt: new Date(nowMs).toISOString(),
        runs: simulation.runs,
        seasonOver: isSeasonOver,
        teams: simulation.teams,
      }),
    );
    return {
      ran: true,
      basedOnGamesThrough: nhlDay,
      runs: simulation.runs,
      seasonOver: isSeasonOver,
      durationMs,
    };
  }

  return {
    /** The stored odds for the current season; `simulatedAt: null` before the first run. */
    async getPlayoffOdds() {
      const storedOdds = await readStoredOdds(seasons.getCurrentSeasonId());
      return storedOdds
        ? mapPlayoffOddsRow(storedOdds)
        : { simulatedAt: null, teams: [] };
    },

    /**
     * The notifier's scheduled call. Runs at most once per NHL day, only when
     * every game of that day is final (or none were scheduled). Once the
     * regular season is over it stores the final seeds once, with Cup odds
     * from the actual bracket, and stops. A failure throws and leaves the
     * previous result in place.
     */
    async runNightlySimulation(nowMs = Date.now()) {
      const seasonId = seasons.getCurrentSeasonId(new Date(nowMs));
      const nhlDay = getNhlDay(nowMs);
      const storedOdds = await readStoredOdds(seasonId);
      const reasonToWait = await findReasonToWait(storedOdds, nhlDay);
      if (reasonToWait) return { ran: false, reason: reasonToWait };
      return await simulateAndStore({ seasonId, nhlDay, nowMs });
    },
  };
}

module.exports = {
  createPlayoffOddsService,
  getNhlDay,
  listRemainingGames,
  readStandingsTeam,
};
