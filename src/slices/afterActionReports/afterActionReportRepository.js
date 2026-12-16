/** Lists a user's favorite teams, oldest first. */
async function listFavoriteTeams(client, userId) {
  const { rows: favoriteTeamRows } = await client.query(
    `
		SELECT team_tri_code, league, created_at, push_muted, tier, label, is_primary
		FROM favorite_teams
		WHERE user_id = $1
		ORDER BY created_at, league, team_tri_code
		`,
    [userId],
  );
  return favoriteTeamRows;
}

/**
 * Adds a favorite unless the user already has `limit` teams in that league
 * (teams in other leagues do not count); re-favoriting keeps the original
 * `created_at`. Returns false only when the limit blocked a new favorite. A
 * per-user advisory lock serializes adds so two tabs cannot both pass the
 * limit check.
 */
async function insertFavoriteTeam(client, { userId, triCode, league, limit }) {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('favorite_teams'), $1::int)",
    [userId],
  );
  const {
    rows: [favoriteCounts],
  } = await client.query(
    `
		SELECT
			COALESCE(bool_or(team_tri_code = $2 AND league = $3), false) AS is_already_favorite,
			count(*) FILTER (WHERE league = $3)::int AS favorite_count
		FROM favorite_teams
		WHERE user_id = $1
		`,
    [userId, triCode, league],
  );
  if (favoriteCounts.is_already_favorite) return true;
  if (favoriteCounts.favorite_count >= limit) return false;
  await client.query(
    `
		INSERT INTO favorite_teams (user_id, team_tri_code, league)
		VALUES ($1, $2, $3)
		ON CONFLICT (user_id, league, team_tri_code) DO NOTHING
		`,
    [userId, triCode, league],
  );
  return true;
}

/** Removes a favorite team; a missing one is ignored. */
async function deleteFavoriteTeam(client, { userId, triCode, league }) {
  await client.query(
    'DELETE FROM favorite_teams WHERE user_id = $1 AND team_tri_code = $2 AND league = $3',
    [userId, triCode, league],
  );
}

/** Returns the subset of `gameIds` this user has already opened. */
async function listReadGameIds(client, { userId, gameIds }) {
  if (gameIds.length === 0) return [];
  const { rows: readGameRows } = await client.query(
    `
		SELECT game_id
		FROM after_action_report_reads
		WHERE user_id = $1 AND game_id = ANY($2::bigint[])
		`,
    [userId, gameIds],
  );
  return readGameRows.map((readGameRow) => Number(readGameRow.game_id));
}

/** Marks games as read for the user; already-read games are ignored. */
async function insertReadGameIds(client, { userId, gameIds }) {
  if (gameIds.length === 0) return;
  await client.query(
    `
		INSERT INTO after_action_report_reads (user_id, game_id)
		SELECT $1, UNNEST($2::bigint[])
		ON CONFLICT (user_id, game_id) DO NOTHING
		`,
    [userId, gameIds],
  );
}

/** Sets a favorite team's tier and/or label; returns the updated row count (0 when not a favorite). */
async function updateFavoritePushMuted(client, { userId, triCode, league, muted }) {
  const { rowCount: updatedCount } = await client.query(
    `
		UPDATE favorite_teams
		SET push_muted = $3
		WHERE user_id = $1 AND team_tri_code = $2 AND league = $4
		`,
    [userId, triCode, muted, league],
  );
  return updatedCount;
}

/** Sets a favorite team's tier and/or label; returns the updated row count (0 when not a favorite). */
async function updateFavoriteTeamCategory(
  client,
  { userId, triCode, league, changeTier, tier, changeLabel, label },
) {
  const { rowCount: updatedRowCount } = await client.query(
    `
		UPDATE favorite_teams
		SET tier = CASE WHEN $3::boolean THEN $4::text ELSE tier END,
			label = CASE WHEN $5::boolean THEN $6::text ELSE label END
		WHERE user_id = $1 AND team_tri_code = $2 AND league = $7
		`,
    [userId, triCode, changeTier, tier, changeLabel, label, league],
  );
  return updatedRowCount;
}

/**
 * Makes one favorite the user's only primary team in its league, clearing
 * the previous one in that league in the same transaction; other leagues'
 * primaries stay. Returns false when the team is not a favorite.
 * Takes the same per-user lock as adding a favorite, so two tabs cannot both
 * set a primary.
 */
async function setPrimaryFavoriteTeam(client, { userId, triCode, league }) {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('favorite_teams'), $1::int)",
    [userId],
  );
  const { rowCount: favoriteCount } = await client.query(
    `
		SELECT 1 FROM favorite_teams
		WHERE user_id = $1 AND team_tri_code = $2 AND league = $3
		`,
    [userId, triCode, league],
  );
  if (!favoriteCount) return false;
  await client.query(
    `
		UPDATE favorite_teams
		SET is_primary = false
		WHERE user_id = $1 AND league = $3 AND is_primary
			AND team_tri_code <> $2
		`,
    [userId, triCode, league],
  );
  await client.query(
    `
		UPDATE favorite_teams
		SET is_primary = true
		WHERE user_id = $1 AND team_tri_code = $2 AND league = $3
		`,
    [userId, triCode, league],
  );
  return true;
}

/** Clears a favorite's primary flag; returns the updated row count (0 when not a favorite). */
async function clearPrimaryFavoriteTeam(client, { userId, triCode, league }) {
  const { rowCount: updatedRowCount } = await client.query(
    `
		UPDATE favorite_teams
		SET is_primary = false
		WHERE user_id = $1 AND team_tri_code = $2 AND league = $3
		`,
    [userId, triCode, league],
  );
  return updatedRowCount;
}

/** The user's trim notices not yet dismissed (API-HUB-01), by league. */
async function listTrimNotices(client, userId) {
  const { rows } = await client.query(
    `
		SELECT league, kept, removed, trimmed_at
		FROM favorite_team_trim_notices
		WHERE user_id = $1 AND dismissed_at IS NULL
		ORDER BY league
		`,
    [userId],
  );
  return rows;
}

/** Dismisses the user's trim notice for a league; returns the updated row count. */
async function dismissTrimNotice(client, { userId, league }) {
  const { rowCount } = await client.query(
    `
		UPDATE favorite_team_trim_notices
		SET dismissed_at = now()
		WHERE user_id = $1 AND league = $2 AND dismissed_at IS NULL
		`,
    [userId, league],
  );
  return rowCount;
}

/** Blocks writes to favorite_teams until the trim's transaction ends. */
async function lockFavoriteTeamsForTrim(client) {
  await client.query('LOCK TABLE favorite_teams IN SHARE ROW EXCLUSIVE MODE');
}

/** Every favorite team row, for the trim plan. */
async function listAllFavoriteTeams(client) {
  const { rows } = await client.query(
    `
		SELECT user_id, league, team_tri_code, tier, is_primary, created_at
		FROM favorite_teams
		ORDER BY user_id, league, created_at, team_tri_code
		`,
  );
  return rows;
}

/** Deletes the teams a trim plan entry removes, with their tier, label and push mute. */
async function deleteTrimmedFavoriteTeams(client, { userId, league, removed }) {
  await client.query(
    `
		DELETE FROM favorite_teams
		WHERE user_id = $1 AND league = $2 AND team_tri_code = ANY($3::text[])
		`,
    [userId, league, removed],
  );
}

/** Records (or replaces) a user's trim notice for a league, shown until dismissed. */
async function saveTrimNotice(client, { userId, league, kept, removed }) {
  await client.query(
    `
		INSERT INTO favorite_team_trim_notices (user_id, league, kept, removed)
		VALUES ($1, $2, $3::text[], $4::text[])
		ON CONFLICT (user_id, league) DO UPDATE SET
			kept = EXCLUDED.kept,
			removed = EXCLUDED.removed,
			trimmed_at = now(),
			dismissed_at = NULL
		`,
    [userId, league, kept, removed],
  );
}

module.exports = {
  listTrimNotices,
  dismissTrimNotice,
  lockFavoriteTeamsForTrim,
  listAllFavoriteTeams,
  deleteTrimmedFavoriteTeams,
  saveTrimNotice,
  setPrimaryFavoriteTeam,
  clearPrimaryFavoriteTeam,
  updateFavoriteTeamCategory,
  updateFavoritePushMuted,
  listFavoriteTeams,
  insertFavoriteTeam,
  deleteFavoriteTeam,
  listReadGameIds,
  insertReadGameIds,
};
