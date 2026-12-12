-- A user's primary favorite team (API-TEAMCARD-01): the one the home team
-- card follows. At most one per user, enforced here. Existing favorites
-- start as not primary; nothing is backfilled.
ALTER TABLE favorite_teams
	ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS favorite_teams_one_primary_per_user
	ON favorite_teams (user_id)
	WHERE is_primary;
