/** The stored playoff odds of one season, or null before its first run. */
async function readPlayoffOdds(client, seasonId) {
  const { rows: playoffOddsRows } = await client.query(
    `
		SELECT to_char(based_on_games_through, 'YYYY-MM-DD') AS based_on_games_through,
			simulated_at, runs, season_over, teams
		FROM playoff_odds
		WHERE season_id = $1
		`,
    [seasonId],
  );
  return playoffOddsRows[0] ?? null;
}

/**
 * Stores a season's latest odds, replacing the previous night's. An older
 * result never replaces a newer one.
 */
async function savePlayoffOdds(
  client,
  { seasonId, basedOnGamesThrough, simulatedAt, runs, seasonOver, teams },
) {
  await client.query(
    `
		INSERT INTO playoff_odds
			(season_id, based_on_games_through, simulated_at, runs, season_over, teams)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb)
		ON CONFLICT (season_id) DO UPDATE SET
			based_on_games_through = EXCLUDED.based_on_games_through,
			simulated_at = EXCLUDED.simulated_at,
			runs = EXCLUDED.runs,
			season_over = EXCLUDED.season_over,
			teams = EXCLUDED.teams
		WHERE playoff_odds.based_on_games_through <= EXCLUDED.based_on_games_through
		`,
    [
      seasonId,
      basedOnGamesThrough,
      simulatedAt,
      runs,
      seasonOver,
      JSON.stringify(teams),
    ],
  );
}

module.exports = { readPlayoffOdds, savePlayoffOdds };
