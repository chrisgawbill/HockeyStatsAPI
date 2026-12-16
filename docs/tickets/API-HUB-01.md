# API-HUB-01 — Favorites per league: a hard limit of 3 teams and one primary in each league (backend)

Copied from HockeyStatsWebApp `docs/tickets/API-HUB-01.md` (main at 0159663,
after PR #169). Delivery rules: the WebApp's `docs/agent-development.md`.

**Status:** ACTIVE (implemented on `feature/favorites-per-league`, pull
request open; not merged, not deployed, trim not run).

**Started (Product Owner, 2026-12-16):** "Start backend ticket".

**How the work is built (Product Owner, 2026-12-16):**

- **Configuration, not hard-coding.** The per-league team limit and the
  leagues that allow a primary are configuration in one place, not numbers
  scattered through services and routes, so the frontend's league config can
  mirror them.
- **Reusable code** wherever it makes sense; no spaghetti code.
- **Delivery:** one squashed commit authored as Chris, with no AI or
  co-author lines.

**Goal:** A signed-in fan can follow at most 3 teams in each league and mark
one of them, per league, as their primary team. Accounts already over the
limit are trimmed once, by the approved keep order.

**Dependencies:** [API-AHL-03](API-AHL-03.md) (per-league favorites keys),
[API-TEAMCARD-01](API-TEAMCARD-01.md) (primary flag). The web app's AHL
"Make primary" and the per-league limit message come in the AHL-on-home
ticket (HOME-HUB-01 split item 6). PWHL favorites stay with API-PWHL-02.
Release order: this ticket deploys before any web ticket that relies on a
per-league primary.

**Read:** HOME-HUB-01 decisions 6, 11, 15 and 17; HockeyStatsAPI
`src/slices/afterActionReports/afterActionReportService.js`
(`MAX_FAVORITE_TEAMS`), the favorites routes and repository, the primary
routes from API-TEAMCARD-01, migrations 015 (API-AHL-03) and the primary
index migration.

**Product Owner checkpoint:**

- Before the trim runs in production: the count of affected accounts (and
  teams to be removed), reported to the Product Owner, then his separate go.
  Approving this ticket does not approve running the trim.

**Decisions:**

- 2026-12-16, Product Owner (HOME-HUB-01 decision 6): one primary team per
  league.
- 2026-12-16, Product Owner (decisions 11 and 15): a real, hard favorites
  limit of 3 teams per league, applied now, including to accounts already
  over it. The 10-player limit is unchanged.
- 2026-12-16, Product Owner (decision 17, "Yes, trim that way"): per league,
  keep the primary team, then by fan tier (Diehard, Fan, Curious), then the
  earliest added, up to 3; remove the rest.
- 2026-12-16, PM: the shared 5-team limit across leagues goes away; each
  league has its own limit of 3.

**Scope:**

- **Limit:** adding a fourth team in a league answers 409 with a body that
  names the league and the limit (for example
  `{ error: "favorite_team_limit", league: "nhl", limit: 3 }`), so the web
  app can word the message. Teams in other leagues do not count.
- **Primary per league:** `PUT /api/favorites/:triCode/primary?league=<l>`
  makes that favorite the only primary in its league and leaves other
  leagues' primaries alone; `DELETE` clears it. AHL no longer answers 409.
  The database allows at most one primary per user per league (the partial
  unique index gains `league`). Responses keep `isPrimary` per favorite.
- **Trim migration:** for each user and league over 3 teams, keep by the
  approved order and delete the rest, with their tiers, labels and push
  mutes. A dry-run script prints the affected account and team counts
  without changing data. The migration itself runs only after the Product
  Owner's go.
- **Trim notice data:** the trim records, per user and league, which teams
  were removed, and `GET /api/favorites` returns it once until dismissed
  (for example `trimNotice: { league, kept, removed }`, with a dismiss
  route). The web ticket shows it on My Hockey.
- Removed teams stop their After Action Reports and game pushes, as any
  unfavorited team does.
- README favorites section updated.

**Exclusions:** No PWHL favorites (API-PWHL-02); no change to the player
limit, tiers, labels or report content; no frontend change.

**Acceptance:**

- With 3 NHL teams, adding a fourth NHL team is 409 with the league and
  limit; adding an AHL team still works up to 3 AHL teams.
- A user can have one NHL primary and one AHL primary at once; setting a
  new NHL primary leaves the AHL one in place.
- An account with 5 NHL teams (primary, then tiers mixed) keeps exactly the
  primary and the next two by tier, then earliest added; the two removed are
  listed once in the trim notice, and stop getting reports and pushes.
- Accounts at or under the limit are unchanged by the migration (rows,
  tiers, labels, mutes, times identical).
- The dry run reports counts and changes nothing.

**Verify:** route and service tests for the per-league limit, per-league
primary (set, switch, clear, unfavorite, other league untouched, unique
index), the keep order with ties, the trim notice and dismiss; the
migration and dry run on real Postgres with seeded over-limit accounts.

**Implementation:**

- **Rules in one place:** `src/platform/favoriteTeamRules.js`
  (`FAVORITE_TEAM_RULES`: `teamLimits { nhl: 3, ahl: 3 }`, `primaryLeagues`,
  `keepTierOrder`). The service takes them as `favoriteTeamRules` (default
  the shared rules) and the trim takes them as `rules`; tests pass other
  rules to show nothing else hard-codes them. The old shared
  `MAX_FAVORITE_TEAMS = 5` is gone.
- **Limit:** the add counts only the league's teams. Past it:
  409 `{ error: "favorite_team_limit", league, limit, message }`. The JSON
  error handler now adds an http error's `details` fields to `{ error }`,
  which any route can reuse.
- **Primary per league:** migration 023 replaces the one-per-user index with
  `favorite_teams_one_primary_per_league` on `(user_id, league)`. Setting a
  primary clears only that league's previous one. AHL no longer answers 409.
- **Trim:** `src/slices/afterActionReports/favoriteTeamTrim.js` (a pure plan
  plus a runner) and the `pnpm favorites:trim` command: dry run by default,
  `--list` for each account's plan, `--apply` to trim.
- **Deviation, for the Product Owner:** the ticket calls the trim a
  migration, but migrations here run automatically on every start (`pnpm
  start`), so a trim migration would run at deploy without his go. It is a
  command instead; migration 023 only changes the index and adds the notice
  table, and touches no favorites.
- **Trim notice:** `favorite_team_trim_notices` (migration 023), one row per
  trimmed user and league. `GET /api/favorites` adds `trimNotices: [{ league,
  kept, removed, trimmedAt }]` until dismissed with `DELETE
  /api/favorites/trim-notice?league=`. It is a list, not the ticket's single
  `trimNotice`, because the record is per league; the web ticket reads it.
- Removed teams leave `favorite_teams`, which reports and pushes read on each
  run, so they stop like any unfavorited team.

**For the web app (HOME-HUB-01 split item 6):** until it ships, the web
app's limit message still says "up to 5 teams across the NHL and AHL" on a
409; the 409 itself works.

**Evidence (`feature/favorites-per-league`):**

| Check | Result |
| --- | --- |
| `pnpm test` (297 pass; the real-Postgres test skips without `TEST_DATABASE_URL`) | PASS |
| `API-HUB-01 Verify:` fourth NHL team is 409 with league and limit; AHL works up to 3 AHL teams; re-favoriting at the limit | PASS |
| Primary per league: NHL and AHL at once, switch NHL keeps AHL, clear, unfavorite, same tri-code in both leagues | PASS |
| Rules passed in: other limits and primary leagues take effect | PASS |
| Trim notice listed until dismissed, dismiss twice is 404, other users untouched, session required | PASS |
| Keep order: 5 NHL teams (primary newest and curious, tiers mixed) keeps primary, diehard, earliest fan; same-day tie by tri-code; row order irrelevant | PASS |
| Dry run in a read-only transaction writes nothing; apply locks, deletes, records notices | PASS |
| Real Postgres 16 (`TEST_DATABASE_URL`): migrations 001-022, seeded over-limit accounts, then 023 changes no rows; second NHL primary refused, AHL beside it allowed; dry run counts 2 accounts / 3 teams and changes nothing; apply removes exactly those 3, every other row identical (tiers, labels, mutes, times); notices recorded; rerun changes nothing | PASS |
| `pnpm favorites:trim` on a local database: dry run, `--list`, `--apply`, bad option exits 2 | PASS |
| Dry run on production | Not run: this session cannot reach the production database. Run `pnpm favorites:trim` (or `--list`) on the server. |

**Release follow-ups:** dry-run count on production reported to the Product
Owner; his go before the trim runs; deploy before the AHL-on-home ticket.
