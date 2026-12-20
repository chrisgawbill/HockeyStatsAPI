# HockeyStatsAPI

Independent Express API service for HockeyStatsWebApp. It fetches and maps NHL data, manages the optional filesystem/Postgres cache and normalized domain persistence, serves the board-game auth/streak endpoints, and hosts the team-history AI endpoint.

## Local setup

This service uses Node, pnpm, and Python for the AI endpoint.

```bash
pnpm install
cp .env.example .env
pnpm test
pnpm start
```

The server listens on `PORT`, defaulting to `9000`.

`pnpm test` needs no database. Tests that need a real Postgres run only when `TEST_DATABASE_URL` names a database with `test` in its name (they drop and recreate its `public` schema), for example `TEST_DATABASE_URL=postgres://postgres:pw@localhost:5432/hub_test pnpm test`; otherwise they are skipped.

## Database migrations

Set `CACHE_DATABASE_URL` in `.env`, then run:

```bash
pnpm run db:migrate
```

Pending migrations also run automatically on `pnpm start`, before the server listens. When `CACHE_DATABASE_URL` is unset (filesystem-cache mode) the step is skipped; if a migration fails, the process exits non-zero and the server does not start. A Postgres advisory lock keeps concurrent instances from applying the same migration twice, and the connection uses the same SSL settings as the app (`DATABASE_CA_CERT` is required when SSL is on). `pnpm run db:migrate` still works for manual runs and fails if `CACHE_DATABASE_URL` is missing.

Migrations live in `src/platform/migrations` and run in filename order. Each is either a `.sql` file or a `.js` module exporting `async up(client)`; both run inside one transaction together with their `schema_migrations` row, so a failure leaves nothing applied.

Migration 009 (`009_add_user_identities.js`) moves sign-in identities into `user_identities` (`provider` `google`/`discord`, `subject`, unique per pair) and drops `users.google_sub`, `users.discord_id` and the plaintext `users.email`. User ids do not change, so favorites, push subscriptions, streaks and reports stay attached. It also encrypts any plaintext email still left from before migration 008 (this replaces the old start-up `db:encrypt-emails` step, which is gone); `EMAIL_ENCRYPTION_KEY` and `EMAIL_LOOKUP_KEY` are needed only when such rows exist, and the migration fails naming those variables otherwise. `email_lookup` becomes unique: where several users share one, the lowest user id keeps it and the others keep only their encrypted email (no accounts are merged).

To roll back 009: take a `pg_dump` before deploying it. If needed, run `node bin/rollback-009.js` (same `.env`, `CACHE_DATABASE_URL` and SSL settings as `db:migrate`; needs `EMAIL_ENCRYPTION_KEY` when emails are stored). In one transaction it restores `google_sub`, `discord_id` and plaintext `email` (decrypted) with their old constraints and index, drops `user_identities` and removes 009 from `schema_migrations`. Then revert the change on `main` and redeploy; otherwise the next start re-applies 009. A user who linked two identities of one provider keeps the oldest, and lookups cleared by 009 stay empty; restore the dump if that matters.

`DATABASE_URL` is used for normalized domain persistence when set; otherwise the service falls back to `CACHE_DATABASE_URL`. See `.env.example` for cache, database, AI, diagnostics, CORS-related deployment, and Google auth configuration.

## API

The service exposes standings, schedules, game details, teams, rosters, player statistics, stat leaders, diagnostics, team-history AI, and optional Google-authenticated features: board-game streak sync, favorite teams, the After Action Report inbox, favorite players, and the Weekly Player Report.

### OpenAPI spec

`openapi/openapi.json` is an OpenAPI 3.1 description of every route the web app calls (API-OPENAPI-01). It is generated from the `@openapi` JSDoc blocks above the route handlers and the schema files in `src/presentation/openapi/*.yaml`, and its version is `package.json`'s. After changing a documented route or response, run:

```
pnpm openapi:generate   # rewrite openapi/openapi.json
pnpm openapi:check      # fail when the committed file is out of date
```

`pnpm test` fails when the committed file is out of date, and it checks every route test's response (and the request body of every 2xx) against the document, so a response that stops matching its schema fails the test that produced it. A test whose stubbed service answers a placeholder rather than a real shape passes `{ contract: false }` to `request`. The running API serves the document at `GET /openapi.json` with the `x-diagnostics-key` header, like `/health`.

After Action Reports are computed on request, not by a background job (the hosted service sleeps when idle). For each of the user's favorite teams, the service merges the current season's club schedule (12-hour cache) with the current NHL week (10-minute cache) and reports every completed game that started no more than 12 hours before the team was favorited (so favoriting mid-game or just after the final horn still counts). Only favorites (`favorite_teams`) and read receipts (`after_action_report_reads`) are stored; run `pnpm run db:migrate` to create them.

| Route | Purpose |
| --- | --- |
| `GET /api/favorites` | `{ favorites: [{ league, triCode, since, pushMuted, tier, label, isPrimary }], trimNotices: [{ league, kept, removed, trimmedAt }] }`, both leagues |
| `PUT /api/favorites/:triCode` / `DELETE /api/favorites/:triCode` | Add or remove a favorite; returns `{ favorites }` (re-PUT keeps tier and label); 404 unknown AHL team; 409 past the league's limit, with `{ error: "favorite_team_limit", league, limit, message }` |
| `DELETE /api/favorites/trim-notice?league=nhl\|ahl` | Dismiss that league's trim notice; returns `{ trimNotices }`; 404 when there is none |
| `PATCH /api/favorites/:triCode` | Body `{ tier?, label? }` (at least one); returns `{ favorites }`; 400 bad tier/label/empty body/bad code, 404 if not a favorite |
| `PUT /api/favorites/:triCode/primary` / `DELETE /api/favorites/:triCode/primary` | Make that favorite the user's only primary team in its league (the league's previous one is cleared in the same transaction; other leagues' primaries stay), or clear it; returns `{ favorites }`; 404 if not a favorite |
| `GET /api/after-action-reports` | `{ reports, unreadCount }`, newest first, at most 25 |
| `POST /api/after-action-reports/:gameId/read` | Mark one report read (204) |
| `POST /api/after-action-reports/read-all` | Mark the whole inbox read |

`GET /api/favorites` and the favorites routes also return `pushMuted: boolean` per favorite. Every favorite team and favorite player also carries a fan category (migration 006, display only: no effect on reports or push): `tier` is `diehard`, `fan` (default for new and existing favorites) or `curious`, and `label` is optional free text (emoji allowed) or `null`. `PATCH` trims the label, caps it at 24 user-perceived characters, and treats `null` or an empty string as clearing it. All of these require `Authorization: Bearer <session token>` from `POST /api/auth/google` or `POST /api/auth/discord`.

Each favorite team also carries `isPrimary` (migration 018): the team the home favorite team card follows in its league. At most one per user in each league (API-HUB-01, migration 023), enforced by a partial unique index on user and league; existing favorites start as not primary, unfavoriting the primary team leaves none, and refavoriting it does not bring the flag back.

**Favorites per league (API-HUB-01).** A user can favorite at most 3 teams in each league; teams in other leagues do not count. The limits and the leagues that allow a primary live in one place, `src/platform/favoriteTeamRules.js` (`FAVORITE_TEAM_RULES`), which the service takes as `favoriteTeamRules` and the trim command reads; nothing else hard-codes them. Accounts already over a limit keep their teams until the one-time trim runs:

```
pnpm favorites:trim            # dry run: counts of affected accounts and teams, changes nothing
pnpm favorites:trim --list     # dry run, with each account's kept and removed teams
pnpm favorites:trim --apply    # the trim, only after the Product Owner's go
```

Per user and league it keeps, up to the limit, the primary team, then by fan tier (Diehard, Fan, Curious), then the earliest added (ties by tri-code). The rest are deleted with their tiers, labels and push mutes, so their After Action Reports and game pushes stop like any unfavorited team's. Each trimmed user and league gets a row in `favorite_team_trim_notices`, served in `GET /api/favorites` as `trimNotices` until dismissed. The dry run reads in a read-only transaction; the trim locks `favorite_teams` against writes while it runs, and running it again changes nothing. The trim is a command, not a migration, because migrations run on every start.

AHL and NHL favorites share one list each (migration 015 adds `league`, `nhl` for existing rows, to `favorite_teams` and `favorite_players` and to their keys, since AHL tri-codes and player ids can match NHL ones). Every favorite team and player route with a tri-code or player id, `/push-mute` included, takes `?league=nhl|ahl` (default `nhl`; anything else is a 400), so the same code or id can be favorited once per league. The team limit is per league (above); the 10-player limit counts both leagues together. AHL team codes are 2-4 letters (Coachella Valley is `CV`) and must be an AHL team this season; an AHL player must appear in this season's AHL skater or goalie table (so one without a game yet is a 404), and AHL favorites have no headshot. After Action Reports, game pushes and the Weekly Player Report read only NHL favorites; AHL favorites are listed but produce no reports or pushes.

The frontend should consume these routes through its configured `VITE_API_URL`; this repository does not contain frontend or design-library code.

`GET /team/lines/:triCode?season=` returns forward lines, defense pairs and the starting goalie derived from the team's most recent completed game's NHL shift chart (`source: "shifts"`, or `source: "none"` with empty arrays when there is no completed game or the chart is unavailable). Every response is built from a single `gameId`. To keep the NHL call budget low it reuses the existing schedule caches (10-minute current-week cache, 12-hour season cache) and the roster cache, and fetches one shift chart per game from `api.nhle.com` plus one play-by-play per game from `api-web.nhle.com` (about 2 NHL calls per game; faceoffs taken pick each line's center, falling back to roster positions if the play-by-play is unavailable, and only the faceoff plays are cached): official (`OFF`) charts and faceoff data are cached permanently and shared by both teams, while `FINAL`-but-not-official games use a 5-minute cache. Empty charts are never cached permanently, and only raw NHL payloads are cached (lines are computed on read).

### Schedule and game data

| Route | Purpose |
| --- | --- |
| `GET /schedule?season=` | Season schedule as `{ games }` |
| `GET /schedule/landing/:gameId` | Raw NHL gamecenter landing payload |
| `GET /schedule/:gameId` | Raw NHL gamecenter boxscore payload |
| `GET /schedule/playbyplay/:gameId` | A game's shots and goals for shot maps and game flow (below); 404 for a malformed or unknown game id |

`GET /schedule/playbyplay/:gameId` returns `{ gameId, gameState, homeTeam: { id, triCode }, awayTeam, events }`. Each event is `{ eventId, period, periodType ("REG"/"OT"), timeInPeriod ("MM:SS"), elapsedSeconds, type, teamTriCode, shooterId, shooterName, goalieId, x, y, shotType, strength }`, in game order:

- `type` is `goal`, `shot` (on goal), `miss` or `block`. Every other NHL play type is dropped, and shootout attempts are left out. A game that has not started has no events.
- `teamTriCode` is the shooting team, also for a blocked shot (which the NHL credits to the blocking team). `goalieId` is `null` on an empty net.
- `elapsedSeconds` counts from puck drop with 20-minute periods, so overtime starts at 3600.
- `strength` (`ev`/`pp`/`sh`, `null` without a situation code) is from the shooting team's side. A team that pulled its goalie counts one skater fewer, so an extra attacker alone is `ev`.
- **Coordinates:** NHL rink feet from center ice, `x` from -100 to 100 along the rink and `y` from -42.5 to 42.5 across it. The NHL switches ends each period; the response always has the **home team shooting toward +x and the away team toward -x**, so in a period where home attacks the other end both `x` and `y` are negated (a 180° turn). A period's ends come from the NHL's `homeTeamDefendingSide`, or, when no play has it, from which side the period's offensive-zone events are on. An event with no coordinates, or in a period whose ends cannot be told, keeps `x` and `y` as `null`.

The raw NHL payload is cached (permanently once the game is official, `OFF`; 1 minute while it is live; otherwise 5 minutes) and mapped on every read.

#### Live game poll

`POST /schedule/poll` (`Bearer CRON_SECRET`; 503 when unset, 401 on a bad secret, rate-limited) polls every game in the current season schedule that has started, is not official (`OFF`) yet, and started within the last 12 hours, whoever follows it. For each it refreshes the boxscore cache (at most once a minute per game, shared with `GET /schedule/:gameId`) and writes the game's state, score and period to `schedule_games`, so the table follows each game live and through its final. It returns `{ polled, live, final, failed }`; a failed game is retried on the next poll. The NHL is not called on a night with no started games.

Every schedule read (season, club season, club week) overlays these boxscores, so After Action Reports and push dispatch see a final without fetching per user or per team; dispatch runs the poll itself before reading. A schedule upsert never moves a stored game back to an earlier state (`FUT` < `PRE` < `LIVE`/`CRIT` < `FINAL` < `OFF`), so the hours-old cached season payload cannot undo a polled final. Rows are created by the season schedule persistence; the poll only updates them.

### Playoff odds

`GET /standings/playoff-odds` serves the latest nightly simulation, the same for everyone, as `{ simulatedAt, basedOnGamesThrough (YYYY-MM-DD), runs, teams: [{ triCode, playoffOdds, seedOdds: { [seed]: pct }, projectedSeed, firstRoundOpponents: [{ triCode, pct }], cupOdds }] }`. Percentages are 0-100 with one decimal, so sums can be off by rounding. Seeds are per conference: 1-2 division winners, 3-4 division second places, 5-6 third places, 7-8 wild cards (each pair in standings order). `projectedSeed` is the most likely seed (`null` for a team that never made it); opponents are listed most likely first, each as a share of all runs, so they sum to the team's playoff odds. Before the season's first run it returns `{ simulatedAt: null, teams: [] }`. Requests only read the stored row (migration 017, `playoff_odds`, one row per season); they never simulate. `?league=ahl|pwhl` is a 404. These are estimates; clients label them that way.

`POST /standings/playoff-odds/dispatch` (`Bearer CRON_SECRET`, rate-limited) is the notifier's nightly call. A call belongs to the NHL day of the Eastern date 12 hours earlier. It returns `{ ran: false, reason }` without work when that day already has a result (`already-ran`), a game of that day on the NHL scoreboard is not final or postponed (`games-not-final`), the standings have not caught up with the schedule (`standings-behind-schedule`: every team's games played plus games left must match), the standings are from another season, or the season is over and stored. Otherwise it fetches fresh standings (`/standings/now`, skipping the cache), takes the regular-season games after that day (and postponed ones) from the season schedule, simulates, stores, and returns `{ ran: true, basedOnGamesThrough, runs, seasonOver, durationMs }`. A failure is an error response and the previous night's result stays.

#### Run the odds by hand

On the server, from the project folder (`cd /home/chris_dev/projects/HockeyStatsAPI`), run:

```bash
pnpm playoff-odds:run
```

It simulates now and stores the result exactly where the nightly run does, so `GET /standings/playoff-odds` serves it straight away; it takes a few seconds and uses the API's `.env` (the API itself can keep running). It works at any time of day, games live or not, from one cutoff: **now**. Standings are fetched fresh from the NHL, today's and the NHL day's scoreboards give each game's current state, and every regular-season game that is not `FINAL` or `OFF` is still to play (a live game counts as not played, as the NHL standings do not count it yet). So no game is counted twice or missed, and the run checks that: every team's games played plus games left must agree.

It prints the result as JSON and exits `0` when it stored a run. Exit `1` means it did not run, with the reason: `standings-behind-schedule` right after a game goes final, before the NHL standings catch up (wait a few minutes and run it again), or `season-over`. Exit `2` is an error (no database configured, NHL unreachable); nothing is stored then. The result is stored as through the last day whose games are all played (yesterday during an evening of games), so that night's nightly run still goes ahead, and its seed is that date.

The model (approved by the Product Owner, 2026-12-12; parameters in `SIMULATION_MODEL` in `src/slices/playoffOdds/playoffSimulation.js`): 10,000 runs seeded by the NHL day, so a night can be reproduced. Team strength is points percentage pulled toward .500 by 20 games of .500 hockey. A game's home win chance is log5 of the two strengths plus 4 points of home ice (kept within 5-95%), and 23% of games reach overtime or a shootout (the loser gets a point). Seeding is the NHL format (top 3 per division, two wild cards per conference) with ties broken by points, regulation wins, regulation plus overtime wins, wins, current goal differential, then a coin flip. Approximated: head-to-head is skipped, and every overtime or shootout win counts as a regulation plus overtime win. The playoffs are the fixed NHL bracket (the better division winner meets the second wild card; no re-seeding), best of seven, 2-2-1-1-1 with home ice to the team higher in the league standings, every game played with the same strengths. Once no regular-season game is left, the seeds come from the NHL's final standings order (playoff, seed and opponent odds are 100 or 0), Cup odds come from simulating that bracket once, and the result is not recomputed. A full run with the whole season left takes about 0.6 s and yields to the event loop every 250 runs.

### Team roster

`GET /team/roster/:triCode?season=` serves `{ players: [{ id, name, number, position, headshot, birthDate }] }` from the cached NHL roster. `birthDate` is `YYYY-MM-DD` from the roster payload, or `null` when it is missing (API-TEAMCARD-03); there is no age computation in the API.

### Young core recent form

`GET /team/young-core-recent/:triCode?season=` serves each NHL roster player 25 and under on the regular season's first day (the NHL season index's `standingsStart`), with totals over their last 10 regular-season games (API-TEAMCARD-08): `{ players: [{ playerId, last10 }] }` in roster order, where `last10` is `{ gamesPlayed, goals, assists, points }` for skaters and `{ gamesPlayed, saves, shotsAgainst }` for goalies. Under 10 games totals what exists; a player whose game log can't be read has `last10: null`. It reads the roster and each player's `/v1/player/{id}/game-log/{season}/2`, cached raw for 24 hours (about 15 calls per team, at most daily). A tri-code that is not three letters is a 400; `?league=ahl|pwhl` is a 404.

### Team prospects

`GET /team/prospects/:triCode` serves a team's prospects from a weekly copy of the unofficial NHL web API and the NHL records API, as `{ updatedAt, prospects: [{ playerId, name, position, birthDate, headshot, currentTeam, currentLeague, draftYear, draftRound, draftOverall, draftDate }], youngPlayers: [same shape] }`, each list ranked by one blended score (API-TEAMCARD-07, below). `youngPlayers` are the organization's prospects on its NHL roster now (NHL roster through the shared 24-hour roster cache; if the roster can't be read, those whose current club is the NHL). Sent down, a player is a prospect again. Players older than 25 are in neither list (settings `prospectMaxAge` and `youngPlayerMaxAge`). Each player also has `age`, `rank`, `score` (0-100), `rankBasis` (`draftPosition` or `performance`), `alwaysListed`, `currentSeason` and `nhlEquivalentPoints`. `updatedAt` is when that team's copy was fetched; a team with no copy is `{ updatedAt: null, prospects: [], youngPlayers: [] }`. A tri-code that is not three letters is a 400; `?league=ahl|pwhl` is a 404. Requests read `team_prospects`, `draft_years` (migration 019) and the reference tables (migration 021). The only NHL call one can cause is the team's roster, at most daily through the roster cache.

**The pool (API-TEAMCARD-09).** NHL's `/v1/prospects/{team}` list leaves out most top prospects, and on 2026-12-12 it was empty for Utah, Detroit and Vancouver. So each team's pool is that list plus:
- every pick the team made in the last eight drafts, from `records.nhl.com/site/api/draft` (it carries player ids). Arizona's picks count as Utah's;
- players another team drafted whose rights it now holds, seen in an earlier refresh.

A player outside NHL's list is kept only while their landing's `currentTeamAbbrev` is the team, so traded and unsigned picks drop out. A player held by another team is recorded in `prospect_rights` (migration 022) for that team's next refresh. On 2026-12-12 the pool grew from 638 players to 1,474. Draft records are stored raw in `draft_records` and refetched weekly, 8 calls. Players drafted in the window who are on the NHL roster now are served as `youngPlayers`.

Fields the source lacks are `null`. `currentTeam`/`currentLeague` are the club a prospect plays for, not the NHL organization: the latest season's regular-season row of the player landing's `seasonTotals` with the most games (international tournaments and camps such as `WJC-20` and `Prospects Challenge` left out). `draftDate` is the Eastern date the prospect's draft started (its first day, not the day of the pick), from `/v1/draft/picks/{year}/1` `broadcastStartTimeUTC`; NHL has that from the 2023 draft on, so earlier picks are `null`. Each draft year is fetched once by the refresh and stored raw in `draft_years` (migration 019); a year that failed is tried again on the next refresh. Names and clubs repair UTF-8 text NHL serves mis-decoded as Windows-1252 or Latin-1 (`LuleÃ¥ HF` → `Luleå HF`).

**Ranking (API-TEAMCARD-07).** It is computed on read from the stored payloads, never stored.
- `currentSeason` is `{ season, league, conference, gamesPlayed, goals, assists, points, savePct }`: the real, unadjusted totals of the current club row. `season` is last season's for a player with no games yet this season. `savePct` is a goalie's save percentage as a fraction (`0.915`), `null` for skaters. `conference` is an NCAA school's conference (from the `ncaa_conferences` table, by school name), else `null`.
- `nhlEquivalentPoints` is points per game times the league's NHLe factor, per 82 games. It is `null` for goalies and for leagues without a factor. It is for ranking; clients show the real stats.
- The NHLe factors live in the `prospect_league_factors` table, keyed by the NHL API's league names, with NCAA keyed by conference. Every factor names its source, and there are none without one. Leagues not listed, and NCAA schools whose conference is unknown or has no factor, score by draft position.
- The score (`src/slices/prospects/prospectScore.js`, default parameters in `SCORE_MODEL`, set with the Product Owner on 2026-12-12 so that a 100 is exceptional; rows in `prospect_score_settings` override them):
  - **Draft position:** 90 for the first pick, halving every 32 picks (draft position alone never reaches 100).
  - **Skater stats:** NHL-equivalent points per 82 games on a curve, 100 × (points / 75)^0.35, so 75 or more scores 100. Bands: good 60+, great 75+, exceptional 95+. For example, a point per game in the OHL scores 68 and 1.5 per game scores 78.
  - **Age adjustment:** before the curve, NHL-equivalent points are multiplied by 1.15 for each year the skater is younger than 20 that season, and divided by 1.15 for each year older. Age is taken on September 15 (settings `ageAdjustPerYear`, `ageReference`). The examples above are at age 20.
  - **Goalie stats:** save percentage from .880 (0) to .935 (100) on the same 0.35 curve, with NHL save percentage counted .025 higher (`goalieNhlSavePctBonus`). Phased in by games played against draft position, games / (games + 8), so a small sample cannot top a team.
  - **First year** (within 365 days of the draft): draft position with stats phased in by games played, half at 40 games. After that, a skater by stats only. Where stats cannot count (a league without a factor), the score falls back to draft position.
  - **Undrafted:** stats only (a goalie's phased in against 0), 0 when they cannot count.
  - `rankBasis` says which part carries more than half the score. `alwaysListed` marks first-round picks of the latest draft (this year's from July on, else last year's).
  - **Ties:** broken by the earlier draft pick, then by name.

`POST /team/prospects/dispatch` (`Bearer CRON_SECRET`, rate-limited) is the notifier's weekly call. Each call refreshes up to 4 teams whose copy is missing or older than six days (never-fetched first, then oldest), and returns `{ refreshed, failed, remaining }`; a full refresh is eight calls of roughly 10-13 s. A team refresh fetches `/v1/prospects/{team}` and `/v1/player/{id}/landing` for every candidate (about 60-100 calls per team, 6 at a time) and stores the raw payloads; it is mapped on read. A failed team keeps its last good copy and is retried on the next call. A listed prospect's landing that fails is taken from the previous copy; with none, the team fails rather than storing a half-fetched copy. Any other candidate whose landing fails uses the previous copy, else is skipped until the next refresh. NHL's 404 for a team list means no prospects; for a landing, that player's landing fields are `null`.

#### Prospect ranking reference data

The ranking's reference data lives in our own tables (migration 021), seeded with the values agreed with the Product Owner on 2026-12-12: `prospect_league_factors` (NHLe factor by league or NCAA conference, with source, verified flag and notes), `ncaa_conferences` (school to conference), `prospect_score_settings` (overrides of `SCORE_MODEL` by name) and `prospect_score_benchmarks` (sense checks such as "OHL, 1.5 points per game, great"). Change it from the project folder on the server, with no code change. The API picks changes up within 5 minutes:

```bash
pnpm prospects:reference list [factors|conferences|settings|benchmarks]
pnpm prospects:reference check                      # scores each benchmark; exits 1 on a miss
pnpm prospects:reference set-factor USHL 0.2 --source "Who, publication, date" [--verified] [--notes TEXT]
pnpm prospects:reference set-conference "Maryville Univ." "Independent"
pnpm prospects:reference set-setting skaterCurveExponent 0.35
pnpm prospects:reference set-benchmark "USHL 1.0 ppg" USHL 1 --target good
pnpm prospects:reference remove factor|conference|setting|benchmark KEY
```

A factor needs a source and must be above 0 and at most 1. A setting must be one of `SCORE_MODEL`'s names, and removing one returns it to the code default.

### Team injuries

`GET /team/injuries/:triCode` serves an NHL team's injured players as `{ updatedAt, source, players: [{ playerId, name, position, status, detail, expectedReturn, lastUpdated, source }] }`, in ESPN's order (clients sort, for example soonest back first). It is an empty list for a team with no injuries. A tri-code that is not three letters is a 400, and `?league=ahl|pwhl` is a 404.

- **Source:** ESPN's unofficial, undocumented injuries list (`site.api.espn.com/apis/site/v2/sports/hockey/nhl/injuries`, no key). One call covers the whole league. The raw payload is cached for 30 minutes (cache type `injuries`) and mapped on read. `updatedAt` is ESPN's feed time. ESPN may change or close it without notice.
- **Fields:**
  - `status` is `injured-reserve`, `out` or `day-to-day` (any other ESPN status, lowercased and hyphenated).
  - `detail` reads like `Right Forearm (Fracture)` or `Lower Body`.
  - `expectedReturn` is ESPN's estimated return date (YYYY-MM-DD) or `null`; for day-to-day players it is usually today.
  - `lastUpdated` is when ESPN last changed the entry.
  - `position` uses NHL codes (C, L, R, D, G).
  - `playerId` is the NHL id, matched by name on the team's NHL roster (ESPN ids are not NHL ids). The name must match apart from accents and case, or the last name must match with one first name the short form of the other (`Sam`/`Samuel`, `Joe`/`Joseph`). Players the NHL roster does not list (long-term injured, just traded) have `playerId: null`. 100 of 111 matched on 2026-12-12.
- **ESPN down:** an expired copy is never served as current. Without a fresh copy, the route serves the team's manual entries with `source: "manual"` and `updatedAt` set to the latest of them. With no manual entries it is a 503 with `Injury data is unavailable right now: ESPN could not be reached.`

#### Manual injuries

Manual entries (migration 020, `manual_injuries`) are the fallback. Each one replaces ESPN's entry for the same player (by name), or is added when ESPN lacks the player, with `source: "manual"`. ESPN-down responses are made of them alone. An entry stops showing once its return date has passed. Manage them on the server, from the project folder:

```bash
pnpm injuries:manual list [TEAM]
pnpm injuries:manual add BOS "Nikita Zadorov" --status out --return 2027-02-20 --detail "Right Forearm (Fracture)"
pnpm injuries:manual remove BOS "Nikita Zadorov"
```

`--status` is `out`, `day-to-day` or `injured-reserve`. `--return` (YYYY-MM-DD), `--detail`, `--position` and `--player-id` are optional; without `--player-id` the NHL id is looked up on the team's roster by name. Adding a player again replaces the entry. The command uses the API's `.env` and exits `0` on success, `1` when `remove` finds nothing, and `2` on bad input or an error.

### Sign-in (Google and Discord)

| Route | Body | Response |
| --- | --- | --- |
| `POST /api/auth/google` | `{ credential }` (Google Identity Services ID token) | `{ token, email }` |
| `POST /api/auth/discord` | `{ code, codeVerifier, redirectUri }` | `{ token, email }` |
| `GET /api/auth/me` | `Authorization: Bearer <session token>` | `{ email }` |

Discord uses the authorization code flow with PKCE (scopes `identify email`): the frontend sends the user to Discord with an S256 `code_challenge`, then posts the code with its `codeVerifier` (43-128 characters of `A-Z a-z 0-9 - . _ ~`, RFC 7636) and a `redirectUri` listed in `DISCORD_REDIRECT_URIS`. The API exchanges it with `DISCORD_CLIENT_ID`/`DISCORD_CLIENT_SECRET`; the Discord token is never stored or returned. A missing or invalid field is a 400; any provider failure is a 401 with the fixed message `Invalid Google credential.` or `Invalid Discord authorization.`

Each Google or Discord identity maps to one account in `user_identities`. A new identity joins an existing account only when its email is verified (Google `email_verified`, Discord `verified`) and matches that account's verified email; otherwise it gets a new account. An unverified email never links accounts (an unverified Discord email is not stored at all). On a returning sign-in a changed verified email replaces the account's email unless another account already holds it. Emails are stored encrypted (`email_encrypted`) with a keyed hash (`email_lookup`) for matching, and are never logged.

### Web Push for After Action Reports

Migration 004 adds `push_subscriptions`, the sent ledger `after_action_report_pushes`, and `favorite_teams.push_muted`. Push is disabled unless `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` are all set (generate keys with `npx web-push generate-vapid-keys`); `POST /api/push/dispatch` additionally needs `CRON_SECRET`.

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /api/push/config` | none | `{ enabled, publicKey }` (`false`/`null` when VAPID env is unset) |
| `POST /api/push/subscriptions` | session | Body `PushSubscription.toJSON()`; upserts by endpoint to the caller. A device new to the account records every report already in the inbox as sent (opt-in never pushes old reports); re-sending a device the account already has (the web app re-syncs on every load) changes nothing else. 204, 400 on bad input, 503 when push is unconfigured |
| `DELETE /api/push/subscriptions` | session | Body `{ endpoint }`; removes only the caller's row; 204 |
| `GET` / `PUT /api/push/notifications` | session | `{ enabled }`; the account-wide switch (migration 010, default on). Off sends nothing to any of the user's devices; turning it back on records the current inbox as sent. 400 unless boolean |
| `PUT /api/favorites/:triCode/push-mute` | session | Body `{ muted: boolean }`; returns `{ favorites }`; 404 if not a favorite |
| `POST /api/push/read` | read token | Body `{ token }` from the push payload; marks that game read; 204, 401 on a bad/expired token |
| `POST /api/push/dispatch` | `Bearer CRON_SECRET` | Sends new pushes, returns `{ users, sent, removed }` (or `{ skipped: "no-active-games", ... }`); 401 bad secret, 503 when unconfigured; rate-limited |
| `POST /api/push/notifier-events` | `Bearer NOTIFIER_CALLBACK_SECRET` | Events from the notifier: `{ type: "subscription.gone", endpoint }` deletes that subscription; unknown types are ignored; 204, 400 without an endpoint, 401 bad secret, 503 when unset |

Both dispatches skip users whose account switch (`GET`/`PUT /api/push/notifications`) is off. Dispatch first checks the public NHL scoreboard (today and yesterday, UTC) and returns `skipped: "no-active-games"` unless a game is live or went final within 4.5 hours of its start; it goes ahead if the scoreboard is unreachable. It then runs the league-wide live poll (below) and reads each distinct favorite team's schedule, which already carries the polled state, then sends one push per game per user (to all of that user's devices) for unread reports that are not in the ledger, started within the last 12 hours, and involve at least one unmuted favorite. The ledger row is claimed before sending, so overlapping runs cannot double send. If no device got the push (every send failed for a reason other than 404/410, or the notifier could not be reached), the claim is released so the next dispatch tries again; a 404/410 from the push service deletes that subscription. Read tokens are 30-day JWTs (`purpose: "aar-read"`) signed with `SESSION_JWT_SECRET`; they are rejected as session tokens and vice versa. Neither dispatch nor the live poll runs on a timer inside the API; the notifier calls them.

#### Delivery and scheduling: the notifier

[`notifier/`](notifier/README.md) is a separate, project-agnostic service on the dev server. Its scheduler calls the dispatch routes (replacing the old GitHub Actions cron, which ran late or skipped runs), and its queue retries each push until it is delivered or its 6-hour TTL expires. Set `NOTIFIER_URL` (e.g. `http://127.0.0.1:9100`) and `NOTIFIER_TOKEN` (that app's token in the notifier config) and the API queues pushes there instead of sending them itself. Dedupe keys (`<tag>:u<userId>:s<subscriptionId>`) make a repeated enqueue harmless. Without these variables the API sends directly, once per device, as before. The notifier reports gone subscriptions to `POST /api/push/notifier-events`, so set `NOTIFIER_CALLBACK_SECRET` to the same value as the app's `events.token`. The VAPID keys must match in both places. `CRON_SECRET` is the bearer token the notifier's schedules send.

The schedules in `notifier/notifier.example.json` are:

- `game-poll`: every minute, 16:00-08:59 UTC, calls `POST /schedule/poll` (no retries; the next minute is the retry).
- `after-action-push`: every 5 minutes, 16:00-08:59 UTC. With the scoreboard gate, a push lands about 5-10 minutes after the final.
- `weekly-player-report`: Mondays at 9:00 and 12:00 America/New_York, with catch-up after downtime. The second run only sends what the first could not, because of the ledger.
- `playoff-odds`: every 30 minutes, 22:00-06:59 America/New_York, calls `POST /standings/playoff-odds/dispatch` (no retries; the next half hour is the retry). It runs the simulation once per night, after the night's last final (see Playoff odds).

To rerun one by hand: `curl -X POST -H "Authorization: Bearer $NOTIFIER_TOKEN" http://127.0.0.1:9100/v1/schedules/weekly-player-report/run`. To pick a week, call `POST /api/push/weekly-dispatch` directly with `{ "weekStart": "YYYY-MM-DD" }` and `Bearer CRON_SECRET`.

### Favorite players and the Weekly Player Report

After Action Report pushes also highlight the user's favorite skaters who scored in that game: goals, assists, multi-point games, and hat tricks. Highlights precede the final score; players are matched by NHL player ID against the cached game boxscore, shared across users during dispatch. With no scoring favorites or an unavailable boxscore, the notification shows the final score. Game eligibility and team mute settings are unchanged.

Migration 005 adds `favorite_players` (at most 10 per user), the frozen `weekly_player_reports` (one per user per week, payload stored as JSON so reopening never re-fetches), the sent ledger `weekly_player_report_pushes`, and `users.weekly_report_push` (default on).

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /api/favorite-players` | session | `{ favorites: [{ league, playerId, name, teamTriCode, position, headshot, since, tier, label, pushMuted }] }`, both leagues |
| `PUT /api/favorite-players/:playerId` / `DELETE ...` | session | Add (validated against the NHL player landing, 24-hour cache, or for the AHL the season's skater and goalie tables) or remove; returns `{ favorites }`; 400 bad id, 404 unknown player, 409 past 10 across both leagues; re-PUT keeps tier and label |
| `PATCH /api/favorite-players/:playerId` | session | Body `{ tier?, label? }` (at least one); returns `{ favorites }`; 400 bad tier/label/empty body/bad id, 404 if not a favorite |
| `PUT /api/favorite-players/:playerId/push-mute` | session | Body `{ muted: boolean }`; whether the player counts in the weekly push (migration 010, default included); returns `{ favorites }`; 400 bad body/id, 404 if not a favorite |
| `GET /api/weekly-player-reports` | session | `{ reports, unreadCount }`, newest first, at most 12 |
| `GET /api/weekly-player-reports/:weekStart` | session | One report (404 when none) |
| `POST /api/weekly-player-reports/:weekStart/read` | session | Mark read (204) |
| `GET` / `PUT /api/push/weekly-report` | session | `{ enabled }`; the one on/off switch for the weekly push (400 unless boolean) |
| `POST /api/push/weekly-dispatch` | `Bearer CRON_SECRET` | Optional body `{ weekStart }` (a completed Monday week; default last week). Returns `{ weekStart, skipped?, created, users, sent, removed }`; 502 when the NHL is unavailable (nothing is created) |

A report covers Monday 00:00 to Sunday 23:59 America/New_York. Each report holds `weekStart`, `weekEnd`, `label` (`Oct 13–19`), `headline`, and `players[]` with `playerId`, `name`, `position`, `headshot`, `team`, `teams` (several after a trade), `type` (`skater`/`goalie`), `played`, `teamGames` (the stored team's games that week, for "Did not play"), and `stats`: skaters `{ gp, goals, assists, points, plusMinus, shots, toiPerGame, bestGame: { gameId, text } | null }`, goalies `{ gp, wins, losses, otLosses, record, savePct, gaa, shutouts }`, `null` when the player did not play.

Reports made since API-WPR-02 also hold `teams[]`: the user's favorite teams when the report was made, in fan-tier order (`diehard`, `fan`, `curious`), each `{ triCode, name, logo, tier, label, weekGames, formGames }`. `weekGames` are the team's completed regular-season and playoff games that week, `[{ gameId, date (YYYY-MM-DD), opponent, isHome, teamScore, opponentScore, outcome }]`, where `outcome` is `W`, `L`, or `OTL` for an overtime or shootout loss. `formGames` are that week's completed regular-season games in the fields Team Form reads, `[{ date (YYYY-MM-DD), gameState, homeTeam, awayTeam, homeScore, awayScore, periodType }]`; the report covers only its own week. A team with no games that week is listed with empty arrays. A user with no favorite teams gets `teams: []`; older reports have no `teams` and are never rewritten. When any team played, the headline gains a second sentence with each team's week record (W-L-OTL), leaving out teams without games: `Connor McDavid: 2G 4A in 3 GP and 2 more. Teams: COL 2-0-1, DAL 1-2-0.`, `Your favorite players did not play this week. Teams: COL 2-0-1.`, or, for a user with no favorite players, `Teams: COL 2-0-1, DAL 1-2-0.`

The dispatch fetches the league schedule for the week (`/schedule/{monday}`); if no regular-season or playoff game was completed, it is a league break and returns `{ skipped: "league-break" }` with nothing created or sent. Otherwise it makes one stats REST per-game query for every distinct favorited skater and one for goalies across all users (paged), caches the raw payloads under week-keyed keys, and loads the club season schedule (`/club-schedule-season/{triCode}/{season}`, the 12-hour schedule cache) once per distinct favorite team across all users. A cached club schedule that lacks a final the league schedule already has is refetched once; if it still lacks it, or any team schedule fails, the dispatch is a 502 with nothing created. It stores a report for each user with favorite players or favorite teams unless none of their players, their players' teams, or their favorite teams played, so a user who favorites only teams gets a report and push too. Existing reports are never replaced. It then pushes each unread new report once (ledger claimed before sending) to users with a subscribed device, the account switch on and the weekly switch on. The push describes only the players the user has not muted for the weekly push, followed by the team line for every favorite team that played (a team's push mute covers game alerts only); when none of those players and no team played, the week is claimed without a push, so unmuting later never sends an old week. The stored report always lists every favorite. Push payload: `{ kind: "weekly-report", title: "Weekly Player Report · Oct 13–19", body: <headline>, weekStart, tag: "wpr-<weekStart>", readToken }`. The read token (`purpose: "wpr-read"`, 30 days) is accepted by `POST /api/push/read`. Subscribing a device seeds this ledger with the user's existing reports. The NHL schedule and stats payload shapes are assumptions; spot-check the first real report.

The notifier's `weekly-player-report` schedule calls the weekly dispatch on Monday mornings, Eastern time; see the notifier section above.

### Rivalries

| Route | Purpose |
| --- | --- |
| `GET /rivalries` | Every enabled rivalry: `{ rivalries: [{ teams: [triCode, triCode], tier, displayName }] }` |
| `GET /rivalries/:triCode` | The same shape, only that team's rivalries; `[]` when it has none; 400 for a malformed code |

Rivalries (migration 011, `team_rivalries`) are site-wide, unordered team pairs: `teams` is alphabetical, `tier` is `primary` or `secondary`, `displayName` is a name like "Battle of Alberta" or `null`. Each pair is stored once with the lower team id first, so self-pairs and reversed duplicates are rejected. Disabled pairs are never returned, and nothing is inferred. The seed is the Product Owner-approved list.

## Stored stats

Player stats (`/player/skater/*`, `/player/goalie/*`, stat leaders) and team summaries (`/team/:teamId?`) are served from `team_stat_reports` (migration 013), not the NHL: one raw NHL payload per season, team and report, with league-wide reports under team id 0 and stat leaders stored per category as they are first asked for. When `POST /schedule/poll` sees a regular-season game go final (`FINAL` or `OFF`), both teams' reports and the league-wide ones are re-fetched (`team_stats_ingested_games` records the game once). Until the NHL stats count the game, judged by each scope's goalie starts, only the goalie summaries are fetched and every poll (each minute) checks again. `GET /player/stats/version` returns `{ version }`, the time any stored report last changed, so the web app polls it and re-reads its stats only when it moves. The scheduled schedule refresh (3x daily) also re-fetches any team or league report that is behind its official games, or that has not been refreshed for 7 days, as a weekly check against the NHL. A report never stored (such as a past season) is fetched from the NHL on first read and stored; if the database cannot be read, the NHL payload is served unstored.

## HockeyTech leagues (AHL, PWHL)

AHL and PWHL data come from HockeyTech (`lscluster.hockeytech.com/feed/`), because the NHL API does not serve them. One slice (`src/slices/ahl/`) and one feed client factory (`createHockeytechClient` in `src/platform/ahlApiClient.js`) serve every HockeyTech league; `src/slices/ahl/hockeytechLeagues.js` is the league registry (label, key and client code env names, points per game: 2 for the AHL, 3 for the PWHL), and the container builds a client, service and read service per registry league. **Risk:** the feed has no public documentation and `AHL_FEED_KEY` and `PWHL_FEED_KEY` are the keys the leagues' websites use, so HockeyTech can change or block them without notice. `PWHL_CLIENT_CODE` defaults to `pwhl`. Without a league's key its refresh is skipped. If the feed fails, cached and stored data is still served, and the NHL side and the other league are never affected.

HockeyTech numbers each regular season, playoff and exhibition with its own id. `hockeytech_seasons` maps each one to our 8-digit season id (from its start date, or its end date for exhibitions since PWHL preseasons start in June, with the same September 1 rollover) and an NHL-style game type (1 exhibition, 2 regular season, 3 playoffs), so `?season=` works the same for every league. All-star events are left out.

Migration 014 added the AHL tables and migration 016 renamed them to `hockeytech_seasons`, `hockeytech_teams`, `hockeytech_players`, `hockeytech_schedule_games`, `hockeytech_roster_entries` and `hockeytech_team_stat_reports` (one raw payload per HockeyTech season, team and report; league-wide `standings`, `skaters` and `goalies` under team id 0). Every table has a `league` column (`ahl` or `pwhl`) that is first in every primary key and foreign key, because league ids collide; existing rows became `ahl`. They are kept apart from the NHL tables because their ids can collide with NHL ids, and every row keeps its raw `source_payload`. The scheduled refresh (3x daily) runs the NHL first, then each HockeyTech league (a failing step is logged and the next still runs): current season (and its playoffs once they start): seasons, teams, schedule, standings and league-wide skater and goalie stats. Rosters are stored when they are first read. There is no live game poll yet. Cache keys start with the league (`ahl:`, `pwhl:`) and use the normal lifetimes below. Favorites and reports stay `nhl|ahl`; `league=pwhl` is a 400 there.

### HockeyTech read routes (`?league=ahl` or `pwhl`)

These routes take `league` (`nhl` by default, `ahl` or `pwhl`; anything else is a 400). Without it, or with `league=nhl`, they answer exactly as before. With `league=ahl` or `pwhl` they serve that league's data in the NHL response shape, with `?season=` working the same way:

| Route | AHL answer |
| --- | --- |
| `GET /standings` | `{ standings, league }` from the regular season's conference standings; a season the AHL does not have gives empty standings |
| `GET /schedule` | `{ games, league }`: every game of the season id (exhibition, regular season and playoffs), sorted by start |
| `GET /schedule/:gameId` | The boxscore fields the web app reads, from HockeyTech's `gameSummary` (cached forever once final, else 1 minute); `gameId` is a HockeyTech game id, 404 when malformed or unknown |
| `GET /team/:teamId?` | `{ data, total, league }`: NHL team summary rows built from the standings; `teamId` is a HockeyTech team id |
| `GET /team/roster/:triCode` | RosterContract plus `league` (no `birthDate`); 404 for a tri-code the AHL does not have that season |
| `GET /team/schedule/:triCode` | `{ games, league }` of that team from the season schedule |
| `GET /player/skater/summary`, `GET /player/goalie/summary` | Summary rows; `?teamId=` is a HockeyTech team id and reads only that team's games (`ahl:<position>:<season>:<team>` cache) |
| `GET /player/skater/statLeaders/:stat`, `GET /player/goalie/statLeaders/:stat` | Top 10 for `goals`, `assists`, `points`, `wins`, `shutouts`, `savePctg` and `goalsAgainstAverage`; any other category (such as `faceoffLeaders`) answers `[]` |
| `GET /player/stats/version` | `{ version, league }` from the latest stored AHL report |

Object responses carry `league: "ahl"` (or `"pwhl"`); list responses (player summaries and stat leaders) carry it on every row. Tri-codes and ids are looked up only among that league's teams, so `TOR` with `league=ahl` is the Toronto Marlies. Point percentage is points ÷ (points per game × games played), so the PWHL's 3-point wins do not push it past 1. The PWHL's `LD`/`RD` positions are served as `D`, and a schedule game decided in a shootout is `SO` whatever non-zero `shootout` value the feed sends. A savePctg or goalsAgainstAverage leader needs at least a third of the most games any goalie has played (a stand-in for the AHL's qualifying rule). `/team/lines`, `/schedule/playbyplay`, `/schedule/landing`, `/player/skater/corsi`, `/player/skater/faceoffs`, `/rivalries`, `/rink-quest` and `/python-service` answer 404 for `league=ahl` and `league=pwhl`.

Fields the feed does not have are `null` (never invented):

- Standings: `wildcardSequence`, `leagueL10Sequence`; `teamLogo` when the team is not in that season's team list. `otLosses` counts overtime and shootout losses together, as the NHL does; `divisionSequence` is the order within the division across the conference list.
- Schedule games: `gameCenter`, `playoffRound`, `seriesWins`, `topSeedTeamAbbrev`, `bottomSeedTeamAbbrev`, and `gameTime` while the date or time is to be decided. `broadcasts` is always `[]` and `ticketLink` is `null` except for future games with a tickets link.
- Boxscore: `clock`, each team's `darkLogo`; skaters' `powerPlayGoals`, `shifts`, `giveaways`, `takeaways`, and `toi` (the feed sends an untracked `0:00`), and `faceoffWinningPctg` without faceoffs taken; goalies' `evenStrengthShotsAgainst`, `powerPlayShotsAgainst`, `shorthandedShotsAgainst`. Names are "F. Last" like the NHL's. There is no playoff series or three stars.
- Team summary: `faceoffWinPct`, `shotsForPerGame`, `shotsAgainstPerGame`, `powerPlayNetPct`, `penaltyKillNetPct`, `teamShutouts`, `ties`.
- Skater summary: `faceoffWinPct`, `toiPerGame`. Goalie `toiPerGame` is total minutes played over games played.
- Stat leaders: `sweaterNumber`, `headshot`.
- Positions keep HockeyTech's `F` for a forward without a listed position; `LW`/`RW` become `L`/`R`.

## Caching

NHL payloads are cached in Postgres (`app_cache`) when `CACHE_DATABASE_URL` is set, otherwise in `src/cache/` (see `CACHE_STORAGE` in `.env.example`). Each type has a default lifetime (`CACHE_TTLS` in `src/platform/cacheManager.js`: 24 hours for player landings, rosters, standings and weekly report rows, 12 hours for schedules); some reads set a shorter one (5-minute gamecenter and preliminary shift charts, 1-minute play-by-play and landing while a game is live, 10-minute current week).

- **Expired entries on a default lifetime** are returned at once while one background request refreshes them, so the first visitor after expiry does not wait on a slow NHL fetch (the league-wide summaries walk several pages). If the refresh fails, the expired copy stays and the next request tries again.
- **Expired entries on a shorter lifetime** (live game data) wait for the refetch; if the NHL call fails, the expired copy is returned instead of an error.
- **Missing entries** are fetched as before, and fail when the NHL call fails.
- **Completed seasons** never expire for standings, once cached after the season ended (September 1 of its end year, the same rollover as the current-season id). A copy cached while the season was still running is refreshed once more, then kept.

Concurrent requests for the same entry share one NHL fetch. There is no in-memory layer in front of Postgres.

## Deployment

For deployment on this server through Jenkins and systemd, see
[Jenkins setup](docs/jenkins.md).

Recommended Render Web Service commands:

- Build: `pnpm install --frozen-lockfile && python3 -m pip install -r requirements.txt`
- Start: `pnpm start` (applies pending database migrations, then starts the server; no pre-deploy command is needed)

Configure secrets and runtime values in Render's environment settings. Do not commit `.env` or credentials.
