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

/**
 * The ranking's reference tables (migration 021): `{ factors, conferences,
 * settings, benchmarks }` as stored rows.
 */
async function readScoringReference(client) {
  // One client runs one query at a time, so these go in turn.
  const factors = await client.query(
    'SELECT league, factor::float8 AS factor, source, verified, notes FROM prospect_league_factors ORDER BY factor DESC, league',
  );
  const conferences = await client.query(
    'SELECT school, conference FROM ncaa_conferences ORDER BY conference, school',
  );
  const settings = await client.query(
    'SELECT name, value::float8 AS value, notes FROM prospect_score_settings ORDER BY name',
  );
  const benchmarks = await client.query(
    'SELECT name, league, points_per_game::float8 AS points_per_game, target, notes FROM prospect_score_benchmarks ORDER BY name',
  );

  return {
    factors: factors.rows,
    conferences: conferences.rows,
    settings: settings.rows,
    benchmarks: benchmarks.rows,
  };
}

async function saveLeagueFactor(
  client,
  { league, factor, source, verified, notes },
) {
  await client.query(
    `
		INSERT INTO prospect_league_factors (league, factor, source, verified, notes, updated_at)
		VALUES ($1, $2, $3, $4, $5, now())
		ON CONFLICT (league) DO UPDATE SET
			factor = EXCLUDED.factor,
			source = EXCLUDED.source,
			verified = EXCLUDED.verified,
			notes = EXCLUDED.notes,
			updated_at = now()
		`,
    [league, factor, source, verified, notes],
  );
}

async function saveConference(client, { school, conference }) {
  await client.query(
    `
		INSERT INTO ncaa_conferences (school, conference, updated_at)
		VALUES ($1, $2, now())
		ON CONFLICT (school) DO UPDATE SET
			conference = EXCLUDED.conference,
			updated_at = now()
		`,
    [school, conference],
  );
}

async function saveScoreSetting(client, { name, value, notes }) {
  await client.query(
    `
		INSERT INTO prospect_score_settings (name, value, notes, updated_at)
		VALUES ($1, $2, $3, now())
		ON CONFLICT (name) DO UPDATE SET
			value = EXCLUDED.value,
			notes = COALESCE(EXCLUDED.notes, prospect_score_settings.notes),
			updated_at = now()
		`,
    [name, value, notes],
  );
}

async function saveBenchmark(
  client,
  { name, league, pointsPerGame, target, notes },
) {
  await client.query(
    `
		INSERT INTO prospect_score_benchmarks (name, league, points_per_game, target, notes, updated_at)
		VALUES ($1, $2, $3, $4, $5, now())
		ON CONFLICT (name) DO UPDATE SET
			league = EXCLUDED.league,
			points_per_game = EXCLUDED.points_per_game,
			target = EXCLUDED.target,
			notes = EXCLUDED.notes,
			updated_at = now()
		`,
    [name, league, pointsPerGame, target, notes],
  );
}

const REFERENCE_TABLES = {
  factor: { table: 'prospect_league_factors', key: 'league' },
  conference: { table: 'ncaa_conferences', key: 'school' },
  setting: { table: 'prospect_score_settings', key: 'name' },
  benchmark: { table: 'prospect_score_benchmarks', key: 'name' },
};

/** Deletes one reference row; true when there was one. */
async function removeReferenceRow(client, kind, key) {
  const { table, key: column } = REFERENCE_TABLES[kind];
  const result = await client.query(
    `DELETE FROM ${table} WHERE ${column} = $1`,
    [key],
  );
  return result.rowCount > 0;
}

/** Stored draft record payloads: `[{ draft_year, fetched_at, payload }]`. */
async function readDraftRecords(client) {
  const { rows } = await client.query(
    'SELECT draft_year, fetched_at, payload FROM draft_records ORDER BY draft_year',
  );
  return rows;
}

/** Stores (or replaces) one draft year's raw records payload. */
async function saveDraftRecords(client, { draftYear, fetchedAt, payload }) {
  await client.query(
    `
		INSERT INTO draft_records (draft_year, fetched_at, payload)
		VALUES ($1, $2, $3::jsonb)
		ON CONFLICT (draft_year) DO UPDATE SET
			fetched_at = EXCLUDED.fetched_at,
			payload = EXCLUDED.payload
		`,
    [draftYear, fetchedAt, JSON.stringify(payload)],
  );
}

/** Player ids last seen held by this team though another team drafted them. */
async function listRightsHeldBy(client, triCode) {
  const { rows } = await client.query(
    'SELECT player_id FROM prospect_rights WHERE tri_code = $1',
    [triCode],
  );
  return rows.map((row) => row.player_id);
}

/** Records who holds each player now: `[{ playerId, triCode }]`. */
async function saveRights(client, rights) {
  for (const { playerId, triCode } of rights) {
    await client.query(
      `
			INSERT INTO prospect_rights (player_id, tri_code, updated_at)
			VALUES ($1, $2, now())
			ON CONFLICT (player_id) DO UPDATE SET
				tri_code = EXCLUDED.tri_code,
				updated_at = now()
			`,
      [playerId, triCode],
    );
  }
}

module.exports = {
  readScoringReference,
  saveLeagueFactor,
  saveConference,
  saveScoreSetting,
  saveBenchmark,
  removeReferenceRow,
  readDraftRecords,
  saveDraftRecords,
  listRightsHeldBy,
  saveRights,
  readTeamProspects,
  listFetchTimes,
  saveTeamProspects,
  readDraftYears,
  saveDraftYear,
};
