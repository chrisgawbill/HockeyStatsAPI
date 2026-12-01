-- One set of HockeyTech tables for every HockeyTech league (AHL, PWHL). PWHL
-- ids collide with AHL ids (team id 1 is in both), so the league is part of
-- every primary key, as migration 015 did for favorites. Existing AHL rows
-- become league 'ahl'. The foreign keys are dropped first because they point
-- at primary keys that change, then recreated on (league, id).

ALTER TABLE ahl_schedule_games DROP CONSTRAINT ahl_schedule_games_hockeytech_season_id_fkey;
ALTER TABLE ahl_roster_entries DROP CONSTRAINT ahl_roster_entries_hockeytech_season_id_fkey;
ALTER TABLE ahl_roster_entries DROP CONSTRAINT ahl_roster_entries_player_id_fkey;
ALTER TABLE ahl_team_stat_reports DROP CONSTRAINT ahl_team_stat_reports_hockeytech_season_id_fkey;

ALTER TABLE ahl_seasons RENAME TO hockeytech_seasons;
ALTER TABLE ahl_teams RENAME TO hockeytech_teams;
ALTER TABLE ahl_players RENAME TO hockeytech_players;
ALTER TABLE ahl_schedule_games RENAME TO hockeytech_schedule_games;
ALTER TABLE ahl_roster_entries RENAME TO hockeytech_roster_entries;
ALTER TABLE ahl_team_stat_reports RENAME TO hockeytech_team_stat_reports;

ALTER TABLE hockeytech_seasons
	RENAME CONSTRAINT ahl_seasons_id_format_chk TO hockeytech_seasons_id_format_chk;
ALTER TABLE hockeytech_seasons
	RENAME CONSTRAINT ahl_seasons_game_type_chk TO hockeytech_seasons_game_type_chk;
ALTER INDEX ahl_seasons_season_idx RENAME TO hockeytech_seasons_season_idx;
ALTER INDEX ahl_schedule_games_season_date_idx RENAME TO hockeytech_schedule_games_season_date_idx;

ALTER TABLE hockeytech_seasons
	ADD COLUMN league text NOT NULL DEFAULT 'ahl',
	ADD CONSTRAINT hockeytech_seasons_league_chk CHECK (league IN ('ahl', 'pwhl')),
	DROP CONSTRAINT ahl_seasons_pkey,
	ADD CONSTRAINT hockeytech_seasons_pkey PRIMARY KEY (league, hockeytech_season_id);

ALTER TABLE hockeytech_teams
	ADD COLUMN league text NOT NULL DEFAULT 'ahl',
	ADD CONSTRAINT hockeytech_teams_league_chk CHECK (league IN ('ahl', 'pwhl')),
	DROP CONSTRAINT ahl_teams_pkey,
	ADD CONSTRAINT hockeytech_teams_pkey PRIMARY KEY (league, team_id);

ALTER TABLE hockeytech_players
	ADD COLUMN league text NOT NULL DEFAULT 'ahl',
	ADD CONSTRAINT hockeytech_players_league_chk CHECK (league IN ('ahl', 'pwhl')),
	DROP CONSTRAINT ahl_players_pkey,
	ADD CONSTRAINT hockeytech_players_pkey PRIMARY KEY (league, player_id);

ALTER TABLE hockeytech_schedule_games
	ADD COLUMN league text NOT NULL DEFAULT 'ahl',
	ADD CONSTRAINT hockeytech_schedule_games_league_chk CHECK (league IN ('ahl', 'pwhl')),
	DROP CONSTRAINT ahl_schedule_games_pkey,
	ADD CONSTRAINT hockeytech_schedule_games_pkey PRIMARY KEY (league, game_id),
	ADD CONSTRAINT hockeytech_schedule_games_hockeytech_season_id_fkey
		FOREIGN KEY (league, hockeytech_season_id)
		REFERENCES hockeytech_seasons (league, hockeytech_season_id) ON DELETE CASCADE;

ALTER TABLE hockeytech_roster_entries
	ADD COLUMN league text NOT NULL DEFAULT 'ahl',
	ADD CONSTRAINT hockeytech_roster_entries_league_chk CHECK (league IN ('ahl', 'pwhl')),
	DROP CONSTRAINT ahl_roster_entries_pkey,
	ADD CONSTRAINT hockeytech_roster_entries_pkey
		PRIMARY KEY (league, hockeytech_season_id, team_id, player_id),
	ADD CONSTRAINT hockeytech_roster_entries_hockeytech_season_id_fkey
		FOREIGN KEY (league, hockeytech_season_id)
		REFERENCES hockeytech_seasons (league, hockeytech_season_id) ON DELETE CASCADE,
	ADD CONSTRAINT hockeytech_roster_entries_player_id_fkey
		FOREIGN KEY (league, player_id)
		REFERENCES hockeytech_players (league, player_id) ON DELETE CASCADE;

ALTER TABLE hockeytech_team_stat_reports
	ADD COLUMN league text NOT NULL DEFAULT 'ahl',
	ADD CONSTRAINT hockeytech_team_stat_reports_league_chk CHECK (league IN ('ahl', 'pwhl')),
	DROP CONSTRAINT ahl_team_stat_reports_pkey,
	ADD CONSTRAINT hockeytech_team_stat_reports_pkey
		PRIMARY KEY (league, hockeytech_season_id, team_id, report),
	ADD CONSTRAINT hockeytech_team_stat_reports_hockeytech_season_id_fkey
		FOREIGN KEY (league, hockeytech_season_id)
		REFERENCES hockeytech_seasons (league, hockeytech_season_id) ON DELETE CASCADE;

-- League first, so a league's season lookups and schedule reads use the index.
DROP INDEX hockeytech_seasons_season_idx;
CREATE INDEX hockeytech_seasons_season_idx
	ON hockeytech_seasons (league, season_id, game_type);
DROP INDEX hockeytech_schedule_games_season_date_idx;
CREATE INDEX hockeytech_schedule_games_season_date_idx
	ON hockeytech_schedule_games (league, season_id, game_date);
