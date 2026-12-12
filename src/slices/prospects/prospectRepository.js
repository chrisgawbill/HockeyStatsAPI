/** A team's stored raw payloads, or null before its first refresh. */
async function readTeamProspects(client, triCode) {
  const { rows } = await client.query(
    `
		SELECT tri_code, fetched_at, prospects, landings
		FROM team_prospects
		WHERE tri_code = $1
		`,
    [triCode],
  );
  return rows[0] ?? null;
}

/** When each stored team was last refreshed: `[{ tri_code, fetched_at }]`. */
async function listFetchTimes(client) {
  const { rows } = await client.query(
    'SELECT tri_code, fetched_at FROM team_prospects',
  );
  return rows;
}

/** Replaces a team's stored payloads with a successful refresh. */
async function saveTeamProspects(
  client,
  { triCode, fetchedAt, prospects, landings },
) {
  await client.query(
    `
		INSERT INTO team_prospects (tri_code, fetched_at, prospects, landings)
		VALUES ($1, $2, $3::jsonb, $4::jsonb)
		ON CONFLICT (tri_code) DO UPDATE SET
			fetched_at = EXCLUDED.fetched_at,
			prospects = EXCLUDED.prospects,
			landings = EXCLUDED.landings
		`,
    [triCode, fetchedAt, JSON.stringify(prospects), JSON.stringify(landings)],
  );
}

/** Stored draft payloads of the given years: `[{ draft_year, payload }]`. */
async function readDraftYears(client, draftYears) {
  if (draftYears.length === 0) return [];
  const { rows } = await client.query(
    'SELECT draft_year, payload FROM draft_years WHERE draft_year = ANY($1::int[])',
    [draftYears],
  );
  return rows;
}

/** Stores (or replaces) one draft year's raw payload. */
async function saveDraftYear(client, { draftYear, fetchedAt, payload }) {
  await client.query(
    `
		INSERT INTO draft_years (draft_year, fetched_at, payload)
		VALUES ($1, $2, $3::jsonb)
		ON CONFLICT (draft_year) DO UPDATE SET
			fetched_at = EXCLUDED.fetched_at,
			payload = EXCLUDED.payload
		`,
    [draftYear, fetchedAt, JSON.stringify(payload)],
  );
}

module.exports = {
  readTeamProspects,
  listFetchTimes,
  saveTeamProspects,
  readDraftYears,
  saveDraftYear,
};
