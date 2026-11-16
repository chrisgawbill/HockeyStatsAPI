const { toJsonParam } = require('#platform/jsonParam.js');
const { batchUpsert } = require('#platform/batchSql.js');

// Every function here reads or writes one HockeyTech league (`ahl`, `pwhl`),
// passed as its last argument and sent as the last query parameter.

/** `ON CONFLICT (...) DO UPDATE` that overwrites every listed column with the incoming row. */
function overwriteOnConflict(conflictColumns, updatedColumns) {
  const assignments = updatedColumns
    .map((column) => `${column} = EXCLUDED.${column}`)
    .join(', ');
  return `ON CONFLICT (${conflictColumns.join(', ')}) DO UPDATE SET ${assignments}, updated_at = now()`;
}

/** Upserts HockeyTech seasons with their season id and game type mapping. */
async function upsertAhlSeasons(client, seasons, league) {
  const columns = [
    'hockeytech_season_id',
    'season_id',
    'game_type',
    'season_name',
    'start_date',
    'end_date',
    'source_payload',
    'league',
  ];
  return batchUpsert(
    client,
    {
      table: 'hockeytech_seasons',
      columns,
      keyFn: (season) => String(season.hockeytechSeasonId),
      onConflict: overwriteOnConflict(
        ['league', columns[0]],
        columns.slice(1, -1),
      ),
      toParams: (season) => [
        season.hockeytechSeasonId,
        season.seasonId,
        season.gameType,
        season.seasonName,
        season.startDate,
        season.endDate,
        toJsonParam(season.sourcePayload),
        league,
      ],
    },
    seasons,
  );
}

/** Upserts HockeyTech teams; the latest season's name and division win. */
async function upsertAhlTeams(client, teams, league) {
  const columns = [
    'team_id',
    'team_code',
    'full_name',
    'city',
    'nickname',
    'division_name',
    'logo_url',
    'source_payload',
    'league',
  ];
  return batchUpsert(
    client,
    {
      table: 'hockeytech_teams',
      columns,
      keyFn: (team) => String(team.teamId),
      onConflict: overwriteOnConflict(
        ['league', columns[0]],
        columns.slice(1, -1),
      ),
      toParams: (team) => [
        team.teamId,
        team.teamCode,
        team.fullName,
        team.city,
        team.nickname,
        team.divisionName,
        team.logoUrl,
        toJsonParam(team.sourcePayload),
        league,
      ],
    },
    teams,
  );
}

/** Upserts one HockeyTech season's schedule games. */
async function upsertAhlScheduleGames(client, games, league) {
  const columns = [
    'game_id',
    'hockeytech_season_id',
    'season_id',
    'game_type',
    'game_date',
    'start_time_utc',
    'status_code',
    'game_status',
    'venue_name',
    'home_team_id',
    'away_team_id',
    'home_team_code',
    'away_team_code',
    'home_score',
    'away_score',
    'source_payload',
    'league',
  ];
  return batchUpsert(
    client,
    {
      table: 'hockeytech_schedule_games',
      columns,
      keyFn: (game) => String(game.gameId),
      onConflict: overwriteOnConflict(
        ['league', columns[0]],
        columns.slice(1, -1),
      ),
      toParams: (game) => [
        game.gameId,
        game.hockeytechSeasonId,
        game.seasonId,
        game.gameType,
        game.gameDate,
        game.startTimeUtc,
        game.statusCode,
        game.gameStatus,
        game.venueName,
        game.homeTeamId,
        game.awayTeamId,
        game.homeTeamCode,
        game.awayTeamCode,
        game.homeScore,
        game.awayScore,
        toJsonParam(game.sourcePayload),
        league,
      ],
    },
    games,
  );
}

/** Upserts HockeyTech players from a roster. */
async function upsertAhlPlayers(client, players, league) {
  const columns = [
    'player_id',
    'first_name',
    'last_name',
    'full_name',
    'position_code',
    'shoots',
    'catches',
    'birth_date',
    'headshot_url',
    'source_payload',
    'league',
  ];
  return batchUpsert(
    client,
    {
      table: 'hockeytech_players',
      columns,
      keyFn: (player) => String(player.playerId),
      onConflict: overwriteOnConflict(
        ['league', columns[0]],
        columns.slice(1, -1),
      ),
      toParams: (player) => [
        player.playerId,
        player.firstName,
        player.lastName,
        player.fullName,
        player.positionCode,
        player.shoots,
        player.catches,
        player.birthDate,
        player.headshotUrl,
        toJsonParam(player.sourcePayload),
        league,
      ],
    },
    players,
  );
}

/**
 * Replaces one team's roster for a HockeyTech season, so players who left
 * the team drop off.
 */
async function replaceAhlRoster(
  client,
  hockeytechSeasonId,
  teamId,
  rosterEntries,
  league,
) {
  await client.query(
    'DELETE FROM hockeytech_roster_entries WHERE hockeytech_season_id = $1 AND team_id = $2 AND league = $3',
    [hockeytechSeasonId, teamId, league],
  );
  const columns = [
    'hockeytech_season_id',
    'team_id',
    'player_id',
    'sweater_number',
    'position_code',
    'source_payload',
    'league',
  ];
  return batchUpsert(
    client,
    {
      table: 'hockeytech_roster_entries',
      columns,
      keyFn: (rosterEntry) => String(rosterEntry.playerId),
      onConflict: overwriteOnConflict(
        ['league', ...columns.slice(0, 3)],
        columns.slice(3, -1),
      ),
      toParams: (rosterEntry) => [
        rosterEntry.hockeytechSeasonId,
        rosterEntry.teamId,
        rosterEntry.playerId,
        rosterEntry.sweaterNumber,
        rosterEntry.positionCode,
        toJsonParam(rosterEntry.sourcePayload),
        league,
      ],
    },
    rosterEntries,
  );
}

/** A stored report payload for a HockeyTech season and team (0 = league-wide), or null. */
async function getAhlStatReport(
  client,
  hockeytechSeasonId,
  teamId,
  report,
  league,
) {
  const { rows: reportRows } = await client.query(
    `
		SELECT payload
		FROM hockeytech_team_stat_reports
		WHERE hockeytech_season_id = $1 AND team_id = $2 AND report = $3 AND league = $4
		`,
    [hockeytechSeasonId, teamId, report, league],
  );
  return reportRows[0]?.payload ?? null;
}

/** Upserts one report payload for a HockeyTech season and team (0 = league-wide). */
async function upsertAhlStatReport(
  client,
  hockeytechSeasonId,
  teamId,
  report,
  payload,
  league,
) {
  await client.query(
    `
		INSERT INTO hockeytech_team_stat_reports (hockeytech_season_id, team_id, report, payload, league, updated_at)
		VALUES ($1, $2, $3, $4, $5, now())
		ON CONFLICT (league, hockeytech_season_id, team_id, report)
		DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()
		`,
    [hockeytechSeasonId, teamId, report, toJsonParam(payload), league],
  );
}

/** When any stored report of the league last changed, or null when none is stored. */
async function getLatestAhlReportUpdate(client, league) {
  const { rows } = await client.query(
    'SELECT max(updated_at) AS latest_update FROM hockeytech_team_stat_reports WHERE league = $1',
    [league],
  );
  return rows[0]?.latest_update ?? null;
}

module.exports = {
  upsertAhlSeasons,
  upsertAhlTeams,
  upsertAhlScheduleGames,
  upsertAhlPlayers,
  replaceAhlRoster,
  getAhlStatReport,
  upsertAhlStatReport,
  getLatestAhlReportUpdate,
};
