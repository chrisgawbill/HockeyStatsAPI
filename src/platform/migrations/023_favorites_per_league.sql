-- Favorites per league (API-HUB-01).
-- One primary team per user in each league, not one in all: the partial
-- unique index gains the league. Existing data has at most one primary per
-- user, so it already satisfies the new index.
DROP INDEX IF EXISTS favorite_teams_one_primary_per_user;

CREATE UNIQUE INDEX IF NOT EXISTS favorite_teams_one_primary_per_league
	ON favorite_teams (user_id, league)
	WHERE is_primary;

-- What the one-time trim of accounts over the per-league limit removed, per
-- user and league, shown once in the web app until dismissed. The trim
-- itself is not a migration: it runs only on the Product Owner's go, with
-- `pnpm favorites:trim --apply`.
CREATE TABLE IF NOT EXISTS favorite_team_trim_notices (
	user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	league text NOT NULL,
	kept text[] NOT NULL,
	removed text[] NOT NULL,
	trimmed_at timestamptz NOT NULL DEFAULT now(),
	dismissed_at timestamptz,
	CONSTRAINT favorite_team_trim_notices_pkey PRIMARY KEY (user_id, league)
);
