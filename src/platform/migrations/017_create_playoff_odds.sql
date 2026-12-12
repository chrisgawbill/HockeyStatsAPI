-- The latest nightly playoff odds simulation per season (API-TEAMCARD-04).
-- One row per season, replaced by each night's run; the route serves it as
-- stored, so requests never trigger a simulation.
CREATE TABLE IF NOT EXISTS playoff_odds (
	season_id text PRIMARY KEY,
	based_on_games_through date NOT NULL,
	simulated_at timestamptz NOT NULL,
	runs integer NOT NULL,
	season_over boolean NOT NULL DEFAULT false,
	teams jsonb NOT NULL
);
