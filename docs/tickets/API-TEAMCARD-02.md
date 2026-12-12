# API-TEAMCARD-02 — Team prospect data (backend)

Copied from HockeyStatsWebApp `docs/tickets/API-TEAMCARD-02.md` (design:
`docs/favorite-team-card-design.md`, "New data" and decision 7 there).

**Status:** ACTIVE (implemented on `feature/team-prospects`; awaiting review and deploy)

**Goal:** The API serves a team's prospects in one normalized shape, so the
tanking-mode card can show a top prospect. Blocks API-TEAMCARD-07 (ranking)
and TEAMCARD-04.

**Why this ticket next:** the ticket index puts nothing ahead of it. It has
no dependencies, and it blocks API-TEAMCARD-07 and TEAMCARD-04.
API-TEAMCARD-03 is also unblocked but blocks less (08 and TEAMCARD-05).

**Decisions:**

- 2026-12-12: free sources only: the unofficial NHL web API
  (api-web.nhle.com); no Elite Prospects (Product Owner).
- 2026-12-12: both endpoints are undocumented, so the API copies them on a
  schedule (about weekly), never per request.
- 2026-12-12, Product Owner: `draftDate` is the draft's start date (the
  draft's first day, Eastern), from `/v1/draft/picks/{year}`.
- Ranking (design decision 7) is not here; API-TEAMCARD-07 adds it from the
  stored payloads.

**Per-player endpoint findings (live reads, 2026-12-12):**

- `GET /v1/prospects/{TEAM}`: as recorded in the web app ticket (`forwards`,
  `defensemen`, `goalies`). An unknown code is an HTML 404. Utah (`UTA`),
  Detroit and Vancouver return empty lists. 637 prospects across the 32
  teams (0 to 42 per team).
- `GET /v1/player/{id}/landing`, one call per prospect (about 20-40 per
  team, ~640 a week). Top-level keys: `playerId`, `firstName`, `lastName`,
  `birthDate`, `headshot`, `position`, `currentTeamAbbrev`, `currentTeamId`,
  `fullTeamName`, `isActive`, `draftDetails`, `seasonTotals`,
  `careerTotals`, `featuredStats`, `last5Games`, `badges` and display
  fields. About 8.5 KB each.
  - `draftDetails`: `{ year, teamAbbrev, round, pickInRound, overallPick }`.
    Missing for undrafted signings (45 of 637). `teamAbbrev` is the
    drafting team, which can differ from the current organization.
    **There is no draft date** on the landing; see the draft endpoint below.
  - `currentTeamAbbrev` / `fullTeamName` are the **NHL organization**
    (`MTL` for every Montréal prospect, including NCAA and KHL players), not
    the club they play for.
  - `seasonTotals[]`: `season`, `gameTypeId` (2 regular season, 3
    playoffs), `leagueAbbrev`, `teamName.default`, `sequence`,
    `gamesPlayed`, `goals`, `assists`, `points`, `pim`, `plusMinus`; goalies
    add `wins`, `losses`, `goalsAgainstAvg`, `savePctg` and more. It covers
    non-NHL leagues (AHL, NCAA, CHL, KHL, SHL, Liiga, junior and youth
    leagues), which answers the question design decision 7 hands to
    API-TEAMCARD-07. `sequence` is not chronological (NHL rows are 1;
    others are 11, 12 or large ids). Tournaments sit beside club rows (a
    `WJC-18` row can have a higher `sequence` than the club row).
  - Broken accents occur in `seasonTotals[].teamName` (only on some
    seasons' rows) and are decoded as Windows-1252, not only Latin-1:
    `LuleÃ¥ HF`, `Ã–stersunds IK`, `Ã„ssÃ¤t U20`, `BÃ­lÃ­ TygÅ™i Liberec`.

- `GET /v1/draft/picks/{year}/1` (round 1 only, ~20 KB; `/all` is the
  whole draft): `draftYear`, `state` (`over` once done), `picks[]` and,
  **from the 2023 draft on only**, `broadcastStartTimeUTC` (2023:
  `2023-06-29T02:00:00Z`, i.e. June 28 in Eastern time; 2024: June 28;
  2025: June 27; 2026: June 26). 2014-2022 have no start time.

**Delivered:**

- Migration 019: `team_prospects` (`tri_code`, `fetched_at`, raw
  `prospects` payload, raw `landings` keyed by player id) and
  `draft_years` (raw draft payload per year). Mapped on read.
- `draftDate`: the Eastern date of the pick's draft start, `null` before the
  2023 draft and for undrafted players. The refresh fetches each draft year
  once (refetched only while that draft's `state` is not `over`). A failed
  year does not fail the team; it stays `null` until a later refresh.
- `GET /team/prospects/:triCode`: `{ updatedAt, prospects: [{ playerId,
  name, position, birthDate, headshot, currentTeam, currentLeague,
  draftYear, draftRound, draftOverall, draftDate }] }`. NHL order
  (forwards, defensemen, goalies). Missing fields are `null`. No copy yet,
  or no NHL prospects: empty list, not an error. 400 for a code that is not
  three letters; 404 for `?league=ahl|pwhl`. Never calls NHL.
- `currentTeam`/`currentLeague`: the latest season's regular-season
  `seasonTotals` row with the most games (the later row on a tie), with
  tournaments and camps left out (`WJC-20`, `WJC-18`, `Hlinka Gretzky Cup`,
  `Prospects Challenge`, `Memorial Cup`, `Champions HL`). A prospect split
  between AHL and ECHL gets the club with more games.
- Mojibake repair for names and clubs (Windows-1252 and Latin-1); real
  accents are left alone (bytes that are not valid UTF-8 stay as they are).
- `POST /team/prospects/dispatch` (`Bearer CRON_SECRET`): refreshes up to 8
  teams whose copy is missing or older than six days per call, returning
  `{ refreshed, failed, remaining }`. Batched because a full refresh is
  ~670 NHL calls and the notifier times out at 50 s. A failed team keeps
  its last good copy. A failed landing falls back to the previous copy; with
  none, the team fails rather than storing a half copy. NHL 404 for a list
  means no prospects.
- Notifier example schedule `team-prospects`: every 15 minutes, Tuesdays
  10:00-12:45 ET (12 calls; 4 are needed).

**Evidence (commit on `feature/team-prospects`):**

| Check | Result |
| --- | --- |
| `pnpm test` (247 tests, 11 new `API-TEAMCARD-02 Verify:` tests in `prospects.test.js`) | PASS |
| Mapper tests against trimmed real payloads (SHL with broken accent, NCAA, NHL/AHL split, goalie, undrafted), missing fields, Windows-1252 and Latin-1 repair | PASS |
| Refresh tests: due teams only, raw payloads stored, failure keeps last good copy, landing fallback, 8 per call, never-fetched first | PASS |
| Route tests: contract, empty list, 400, PWHL 404, dispatch 401/200, no NHL call on read | PASS |
| Draft date tests: Eastern date, no start time, each missing year fetched once, failed year stays null | PASS |
| Draft dates live on Postgres 16 (MTL and CHI): 6 draft calls in total; 2023-2025 dated, 2020-2022 null; ~5.5 KB per stored year | PASS |
| Live run against api-web.nhle.com, all 32 teams (in-memory table) | PASS: 4 calls of 6-10 s; 637 prospects; every one has a club; 0 mis-decoded strings after repair; 6.3 MB raw |
| Migration 019 and repository SQL on local Postgres 16, live MTL and VAN | PASS: stored, served, skipped when fresh, last good copy kept with NHL down; MTL row 114 kB |
| Server boot: route 200, empty list, 400, PWHL 404, dispatch 401 | PASS |

**Release follow-ups:** deploy check (migration 019 runs on start); add the
`team-prospects` schedule to the dev server's notifier config and run it
once (`POST /v1/schedules/team-prospects/run`, four times); watch for
unannounced NHL payload changes (unofficial endpoints).
