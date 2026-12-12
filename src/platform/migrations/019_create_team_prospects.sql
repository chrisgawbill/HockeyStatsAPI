-- Each NHL team's prospects as the NHL web API returned them (API-TEAMCARD-02):
-- the raw /v1/prospects/{team} payload and the raw /v1/player/{id}/landing
-- payload of each prospect, keyed by player id. Refreshed about weekly; a
-- failed refresh leaves the row alone, so the route serves the last good
-- copy. Mapped on read, never stored normalized.
CREATE TABLE IF NOT EXISTS team_prospects (
	tri_code text PRIMARY KEY,
	fetched_at timestamptz NOT NULL,
	prospects jsonb NOT NULL,
	landings jsonb NOT NULL
);

-- The raw /v1/draft/picks/{year}/1 payload of each draft year a stored
-- prospect was picked in, for the draft's start date
-- (`broadcastStartTimeUTC`, present from the 2023 draft on). Fetched once
-- per year by the prospects refresh.
CREATE TABLE IF NOT EXISTS draft_years (
	draft_year integer PRIMARY KEY,
	fetched_at timestamptz NOT NULL,
	payload jsonb NOT NULL
);
