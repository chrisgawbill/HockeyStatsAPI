# API-TEAMCARD-05 — Injury data for "who's back" (backend)

Copied from HockeyStatsWebApp `docs/tickets/API-TEAMCARD-05.md`. Blocks
TEAMCARD-08 and TEAMCARD-09.

**Status:** ACTIVE (implemented on `feature/injuries`)

**Goal:** The API serves a team's injured players with status and expected
return, so the card (and team pages) can show who is back soon.

**Decisions:**

- 2026-12-12: a "who's back" injury tracker in playoff mode (Product Owner).
- 2026-12-12, Product Owner: ESPN's unofficial injuries list is the source,
  with manual entry as the fallback. Free sources only.
- Implementation choices (not Product Owner decisions):
  - Manual entries are managed with a command on the server
    (`pnpm injuries:manual`), not an HTTP admin route, so no new web-facing
    write surface.
  - A manual entry replaces ESPN's for the same player, and expires once its
    return date has passed.

**Source findings (live read, 2026-12-12):**

- NHL web API: no injury endpoint known; roster payloads carry no injury
  status. Not used.
- ESPN `GET https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/injuries`
  (undocumented, no key, terms unclear, may change without notice):
  - One call for the league, ~1.2 MB: `{ timestamp, status, season,
    injuries: [{ id, displayName, injuries: [entry] }] }`. Only teams with
    injuries are listed (29 of 32; CBJ, NSH and VGK were absent), 111
    entries.
  - Entry: `id`, `status` (`Injured Reserve` 90, `Out` 16, `Day-To-Day` 5),
    `type.name` (`INJURY_STATUS_IR`/`_OUT`/`_DAYTODAY`), `date` (last
    update, `2026-12-10T19:18Z`), `shortComment`/`longComment` (often just
    `out`/`ir`, sometimes a news paragraph), `details: { type, side, detail,
    returnDate, fantasyStatus }`. `returnDate` was on all 111 (an estimate;
    today's date for day-to-day). `"Not Specified"` stands for unknown.
  - `athlete`: `displayName`, `firstName`, `lastName`,
    `position.abbreviation` (C, LW, RW, D, G), `team.abbreviation`,
    `headshot`, ESPN `links`. ESPN ids are not NHL ids.
  - Team codes that differ from NHL: `LA`, `NJ`, `SJ`, `TB`.
  - Update cadence: entries changed within the day (`date` the same
    morning).
- Licensed feeds (Sportradar, SportsDataIO): paid; ruled out by the free-only
  decision.

**Delivered:**

- `GET /team/injuries/:triCode`: `{ updatedAt, source, players: [{
  playerId, name, position, status, detail, expectedReturn, lastUpdated,
  source }] }`. The contract plus `source` (`espn`/`manual`) at both levels.
  Empty list for a healthy team. 400 for a bad code, 404 for AHL/PWHL.
- The raw ESPN payload is cached 30 minutes, one fetch shared by every team
  and every concurrent request, mapped on read. A payload without an
  injuries list is an error and is not cached.
- ESPN down with no fresh copy: the team's manual entries (`source:
  "manual"`), else a 503 with a clear message. An expired copy is never
  served.
- NHL ids by name on the team's NHL roster: accent- and case-insensitive,
  plus a last-name match with a short first name (`Sam`/`Samuel`,
  `Joe`/`Joseph`) when exactly one player fits. A roster failure only leaves
  ids `null`.
- Migration 020 `manual_injuries`, and `pnpm injuries:manual list|add|remove`.

**Evidence (commit on `feature/injuries`):**

| Check | Result |
| --- | --- |
| `pnpm test` (10 new `API-TEAMCARD-05 Verify:` tests in `injuries.test.js`) | PASS |
| Mapper tests against a trimmed real payload (ANA, BOS, LA, NJ, TB): statuses, details, positions, team codes, missing fields | PASS |
| Cache tests: one ESPN call for concurrent and later reads; raw payload cached; bad payload not cached | PASS |
| ESPN down: 503 without manual entries; manual entries with `source: "manual"` | PASS |
| Live, all 32 teams: 29 with injuries, 111 players, 100 matched to NHL ids (the other 11 are not on the team's NHL roster) | PASS |
| Migration 020 and the CLI on local Postgres 16: add, bad status, list, remove; merge with live ESPN; ESPN down served manual / 503 | PASS |
| Server boot: BOS 200 with merged entries, VGK empty list, bad code 400 | PASS |

**Release follow-ups:** deploy check (migration 020 runs on start); allow
`site.api.espn.com` outbound from the server if it filters; watch for ESPN
payload changes (unofficial).
