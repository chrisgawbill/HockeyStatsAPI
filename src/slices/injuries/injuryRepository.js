const SELECT_COLUMNS = `
	tri_code, name, player_id, position, status, detail,
	to_char(expected_return, 'YYYY-MM-DD') AS expected_return, updated_at`;

/** A team's manual injury entries, or every team's when `triCode` is null. */
async function listManualInjuries(client, triCode = null) {
  const { rows } = await client.query(
    `
		SELECT ${SELECT_COLUMNS}
		FROM manual_injuries
		WHERE $1::text IS NULL OR tri_code = $1
		ORDER BY tri_code, name
		`,
    [triCode],
  );
  return rows;
}

/** Adds a manual entry, or replaces the team's entry for the same player. */
async function saveManualInjury(
  client,
  {
    triCode,
    nameKey,
    name,
    playerId,
    position,
    status,
    detail,
    expectedReturn,
  },
) {
  await client.query(
    `
		INSERT INTO manual_injuries
			(tri_code, name_key, name, player_id, position, status, detail, expected_return, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
		ON CONFLICT (tri_code, name_key) DO UPDATE SET
			name = EXCLUDED.name,
			player_id = EXCLUDED.player_id,
			position = EXCLUDED.position,
			status = EXCLUDED.status,
			detail = EXCLUDED.detail,
			expected_return = EXCLUDED.expected_return,
			updated_at = now()
		`,
    [
      triCode,
      nameKey,
      name,
      playerId,
      position,
      status,
      detail,
      expectedReturn,
    ],
  );
}

/** Removes a team's entry for a player; true when one was there. */
async function deleteManualInjury(client, { triCode, nameKey }) {
  const { rowCount } = await client.query(
    'DELETE FROM manual_injuries WHERE tri_code = $1 AND name_key = $2',
    [triCode, nameKey],
  );
  return rowCount > 0;
}

module.exports = { listManualInjuries, saveManualInjury, deleteManualInjury };
