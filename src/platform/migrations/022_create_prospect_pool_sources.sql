-- Prospect pool coverage (API-TEAMCARD-09). NHL's /v1/prospects/{team}
-- lists leave out many prospects, so each team's pool also comes from the
-- NHL draft records (records.nhl.com, which carry player ids) and from
-- players whose rights moved to the team.
--
-- draft_records: one raw records.nhl.com draft payload per draft year.
-- prospect_rights: players seen, in a refresh, held by a team other than
-- the one that drafted them (each player landing's currentTeamAbbrev), so
-- the team holding them now also looks them up.
CREATE TABLE IF NOT EXISTS draft_records (
	draft_year integer PRIMARY KEY,
	fetched_at timestamptz NOT NULL,
	payload jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS prospect_rights (
	player_id integer PRIMARY KEY,
	tri_code text NOT NULL,
	updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS prospect_rights_tri_code_idx ON prospect_rights (tri_code);
