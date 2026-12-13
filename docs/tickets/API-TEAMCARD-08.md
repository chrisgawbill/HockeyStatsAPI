# API-TEAMCARD-08 — Last-10-game totals for young players (backend)

Copied from HockeyStatsWebApp `docs/tickets/API-TEAMCARD-08.md` (main at
a4d257b, after PR #157). Delivery rules: the WebApp's
`docs/agent-development.md`.

**Status:** ACTIVE (implemented on `feature/young-core-recent`, built on
`feature/roster-birth-dates` (API-TEAMCARD-03); not merged)

**Started (Product Owner, 2026-12-13):** approving the young core docs
(WebApp PR #157), Chris said: "Yes and then get a PM agent to start work
according to docs".

**Goal:** The API serves each NHL team's young core's (25 and under) totals over their
last 10 games, so the young core can switch to a last-10 comparison.

**Dependencies:** [API-TEAMCARD-03](API-TEAMCARD-03.md) (birth dates). Owned by
HockeyStatsAPI (copy before starting). Blocks [TEAMCARD-12](TEAMCARD-12.md).

**Read:** [design decision 9](../favorite-team-card-design.md#product-owner-decisions)
("Last-10 comparison base").

**Product Owner checkpoint:** none.

**Decisions (Product Owner, 2026-12-12):** the young core gets a toggle that
compares a player's last 10 games with their own season average. The season
average comes from the existing season summaries, so this ticket serves only
the last-10 totals.

**Scope:** find the cheapest source for per-player recent games (expected: the
NHL web API player game log; confirm the route and fields, and whether the
API's cached box scores already hold enough); `GET /team/young-core-recent/:triCode`
returning `{ players: [{ playerId, last10: { gamesPlayed, goals, assists,
points } | goalie { gamesPlayed, saves, shotsAgainst } }] }` for roster players 25 and under at the season start; cached and
refreshed at most nightly (reuse the API-TEAMCARD-04 nightly trigger if
convenient).

**Decision (Product Owner, 2026-12-13):** the young core is players 25 and under, not under
23 ("Make the young core 25 and under", TEAMCARD-05).

**Exclusions:** no frontend; no players over 25.

**Acceptance:** totals match the source game logs for sample players; fewer
than 10 games played returns what exists with the real `gamesPlayed`.

**Verify:** mapper and route tests against saved samples; a player with under
10 games; a goalie.

**Findings (live, 2026-12-13):**

- Source: the NHL web API player game log,
  `/v1/player/{id}/game-log/{season}/2` (regular season), one call per
  player. Each game has `gameDate`, `goals`, `assists` and `points`; a
  goalie's has `shotsAgainst` and `goalsAgainst` (saves = shots against
  minus goals against). The API's cached box scores are per game, not per
  player, so they would cost more.
- The season start is the NHL season index's `standingsStart`
  (`/v1/standings-season`, already cached for standings): 2026-09-29 for
  2026-27. If the season is missing, October 1 of its first year.
- Montréal on 2026-12-13: 15 roster players are 25 and under; the first
  request made 15 game log calls in about 1 s, and a repeat was served
  from cache.

**Implementation:**

- `GET /team/young-core-recent/:triCode?season=` returns `{ players:
  [{ playerId, last10 }] }` in roster order. `last10` is `{ gamesPlayed,
  goals, assists, points }` for skaters and `{ gamesPlayed, saves,
  shotsAgainst }` for goalies.
- The young core is the roster (`/team/roster`, with API-TEAMCARD-03's
  `birthDate`) filtered to 25 and under on the season start. Trades are
  included because it is the current roster. A player without a birth date
  is left out.
- Raw game logs are cached in the player cache for 24 hours and mapped on
  read, so each player's log is fetched at most daily. No nightly trigger
  was needed.
- Fewer than 10 games totals what exists, with the real `gamesPlayed`; no
  game log yet (NHL 404) is 0 games. A game log that fails gives that
  player `last10: null`; the others are still served.
- 400 for a tri-code that is not three letters; `?league=ahl|pwhl` is 404.

**For the front end (TEAMCARD-05 and -12):** use the same cut-off date for
the age (the season's `standingsStart`) so the two lists agree.

**Evidence (`feature/young-core-recent`):**

| Check | Result |
| --- | --- |
| `API-TEAMCARD-08 Verify:` 25 vs 26 on the cut-off (birthday on the day is 26), over 25 and no birth date left out | PASS |
| Last-10 totals match saved live game logs: Hutson 10 GP 1-7-8, Demidov 5 GP (under 10) 1-1-2, Fowler (goalie) 10 GP 230 saves on 260 | PASS |
| Service: one cached game log call per young player only; a failed log gives `null`; no log is 0 games; season start fallback | PASS |
| Route: shape, 400, `?league=ahl` 404; season start read from the NHL season index | PASS |
| `pnpm test` | PASS |
| Live: MTL returns 15 players; Fowler 230 saves on 260, Hutson 1-7-8 | PASS |

**Release follow-ups:** deploy check.
