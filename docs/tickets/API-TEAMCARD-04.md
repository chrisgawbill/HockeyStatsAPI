# API-TEAMCARD-04 — Nightly playoff odds, seeds and Cup odds (backend)

Copied from HockeyStatsWebApp `docs/tickets/API-TEAMCARD-04.md` (design:
`docs/favorite-team-card-design.md` decisions 2, 4, 12, 14 and 18 there).

**Status:** ACTIVE (implemented on `feature/playoff-odds`; awaiting the
Product Owner's review of a real night's output before release)

**Goal:** Once a night, after the last game, the API simulates the rest of the
season and the playoffs and serves the same cached estimates to everyone:
each NHL team's playoff odds, projected seed, likely first-round opponents and
Stanley Cup odds. The card uses the playoff odds to choose its mode.

**Decisions (Product Owner, 2026-12-12):**

- Simulate on the API once a night after the last game; cache; serve the same
  odds to everyone. No browser simulation. Labeled as estimates. The card's
  mode switches at playoff odds over 25%.
- Model checkpoint: the recommended model is approved as proposed: 10,000
  seeded runs; strength = points percentage pulled toward .500 by 20 games;
  home win chance = log5 + 4 points of home ice; 23% of games reach OT/SO
  (loser gets a point); NHL format seeding; tiebreakers points, regulation
  wins, regulation plus OT wins, wins, current goal differential, coin flip
  (head-to-head skipped); best-of-seven series game by game, home ice to the
  better regular-season team (2-2-1-1-1).
- `projectedSeed` is a conference seed: 1-2 division winners, 3-4 division
  second places, 5-6 third places, 7-8 wild cards (each pair in standings
  order).
- Season over: playoff, seed and opponent odds are 100/0 from the NHL's
  final standings; Cup odds come from one bracket-only simulation of the
  actual matchups, stored once and not recomputed.

**Implementation notes:**

- The bracket is the fixed NHL bracket (the better division winner meets
  the second wild card, no re-seeding between rounds).
- Approximated: head-to-head tiebreaker; every OT or shootout win counts
  toward regulation plus OT wins (the model does not separate shootouts).
- The run waits (returns `{ ran: false, reason }`) until every scoreboard
  game of the NHL day is `FINAL`, `OFF` or `PPD`, and until every team's
  games played plus games left agree (standings caught up). The NHL day is
  the Eastern date 12 hours before the call.
- The clinched/eliminated statuses come out of the simulation; the
  frontend's points-only race (`lib/playoffRace.ts`) is not contradicted by
  construction, but the simulation does not read the NHL
  `clinchingIndicator`, and a head-to-head tie can make the two differ.

**Evidence (commit on `feature/playoff-odds`):**

| Check | Result |
| --- | --- |
| `pnpm test` (API, 232 tests incl. 22 in `playoffOdds.test.js`) | PASS |
| `pnpm test` (notifier, 15 tests) | PASS |
| Invariants on a 20-team fixture: 16 spots, seed and opponent odds sum to playoff odds, Cup sums to 100, clinched 100, eliminated 0, reproducible seed | PASS |
| Dispatch: games live, all final, second call same night, no games, failure keeps previous, standings behind, last season's standings, season over | PASS |
| Migration 017 and repository SQL on local Postgres 16 (older result never replaces newer) | PASS |
| Server boot: GET empty state, AHL 404, dispatch 401 bad secret, NHL unreachable → 500 with nothing stored | PASS |
| Timing: 32 teams, 1,312 games left, 10,000 runs | ~0.6 s |
| Real NHL data run (api-web.nhle.com not reachable from the build environment) | NOT RUN |

**Release follow-ups:** deploy check (migration 017 runs on start); add the
`playoff-odds` schedule to the dev server's notifier config; Product Owner
reviews the first night's output next to the standings.
