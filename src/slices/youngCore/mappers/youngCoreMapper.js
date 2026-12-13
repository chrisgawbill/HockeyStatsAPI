/**
 * Young core recent form (API-TEAMCARD-08): which roster players count as the
 * young core, and their totals over their last 10 games from the raw NHL
 * player game log (`/v1/player/{id}/game-log/{season}/2`).
 */

/** The young core is players this age or younger on the season's start date. */
const YOUNG_CORE_MAX_AGE = 25;

/** How many of the most recent games are totalled. */
const RECENT_GAMES = 10;

/** Whole years of age on `date` (both `YYYY-MM-DD`), or null without a birth date. */
function ageOn(birthDate, date) {
  const born = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthDate ?? '');
  const on = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '');
  if (!born || !on) return null;
  const [, bornYear, bornMonth, bornDay] = born.map(Number);
  const [, year, month, day] = on.map(Number);
  const hadBirthday =
    month > bornMonth || (month === bornMonth && day >= bornDay);
  return year - bornYear - (hadBirthday ? 0 : 1);
}

/** Roster players (RosterContract entries) 25 and under on `seasonStart`. */
function selectYoungCore(rosterPlayers, seasonStart) {
  return (rosterPlayers ?? []).filter((player) => {
    const age = ageOn(player.birthDate, seasonStart);
    return age != null && age <= YOUNG_CORE_MAX_AGE;
  });
}

/** The game log's most recent games, newest first. */
function recentGames(gameLogPayload) {
  return [...(gameLogPayload?.gameLog ?? [])]
    .sort((a, b) => String(b.gameDate).localeCompare(String(a.gameDate)))
    .slice(0, RECENT_GAMES);
}

/** Sums a numeric game log field, treating a missing value as 0. */
function sum(games, read) {
  return games.reduce((total, game) => total + (Number(read(game)) || 0), 0);
}

/**
 * Last-10 totals from a raw game log payload. A skater gets
 * `{ gamesPlayed, goals, assists, points }`; a goalie
 * `{ gamesPlayed, saves, shotsAgainst }`. With fewer than 10 games it totals
 * what exists, with the real `gamesPlayed`.
 */
function mapLast10(gameLogPayload, isGoalie) {
  const games = recentGames(gameLogPayload);
  if (isGoalie) {
    const shotsAgainst = sum(games, (game) => game.shotsAgainst);
    return {
      gamesPlayed: games.length,
      saves: shotsAgainst - sum(games, (game) => game.goalsAgainst),
      shotsAgainst,
    };
  }
  return {
    gamesPlayed: games.length,
    goals: sum(games, (game) => game.goals),
    assists: sum(games, (game) => game.assists),
    points: sum(games, (game) => game.points),
  };
}

module.exports = {
  YOUNG_CORE_MAX_AGE,
  RECENT_GAMES,
  ageOn,
  selectYoungCore,
  mapLast10,
};
