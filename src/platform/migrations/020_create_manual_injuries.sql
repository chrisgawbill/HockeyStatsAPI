-- Injuries entered by hand (API-TEAMCARD-05), the fallback to ESPN's
-- unofficial injuries list: added to it (replacing ESPN's entry for the same
-- player), and served alone when ESPN is down. Managed with
-- `pnpm injuries:manual`. An entry whose expected return has passed is no
-- longer served.
CREATE TABLE IF NOT EXISTS manual_injuries (
	tri_code text NOT NULL,
	name_key text NOT NULL,
	name text NOT NULL,
	player_id integer,
	position text,
	status text NOT NULL,
	detail text,
	expected_return date,
	updated_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (tri_code, name_key)
);
