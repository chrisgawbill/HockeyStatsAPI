# API-TEAMCARD-01 — Primary favorite team flag (backend)

Copied from HockeyStatsWebApp `docs/tickets/API-TEAMCARD-01.md` (design:
`docs/favorite-team-card-design.md` decision 1 there).

**Status:** ACTIVE (implemented on `feature/primary-favorite-team`; the
NHL-only rule awaits the Product Owner's confirmation)

**Goal:** A signed-in user can mark one favorite team as their primary team,
and every favorites read says which one it is, so the home favorite team card
follows it.

**Decisions:**

- 2026-12-12: the card follows one primary favorite team that sets its
  colors; add a Make primary option now, backed by this flag (Product Owner).
- Product Owner checkpoint (open): may an AHL favorite be primary?
  Implemented with the recommendation, NHL only (`PUT` is a 409 for an AHL
  favorite). Allowing AHL is a one-line change in
  `afterActionReportService.setPrimary`.

**Delivered:**

- `isPrimary: boolean` on every favorite team in `GET /api/favorites` and
  every `{ favorites }` response.
- `PUT /api/favorites/:triCode/primary` makes it the only primary (the old
  one is cleared in the same transaction, under the per-user favorites
  lock); `DELETE /api/favorites/:triCode/primary` clears it. 404 when not a
  favorite; 409 for an AHL favorite on `PUT`; 400 for a bad tri-code or
  league.
- Unfavoriting the primary team leaves no primary (the row is deleted);
  existing favorites start with none; nothing is backfilled.
- Migration 018: `favorite_teams.is_primary` plus the partial unique index
  `favorite_teams_one_primary_per_user` (one primary per user in the
  database).

**Evidence (commit on `feature/primary-favorite-team`):**

| Check | Result |
| --- | --- |
| `pnpm test` (236 tests, 4 new `API-TEAMCARD-01 Verify:` tests) | PASS |
| Set, switch, clear, unfavorite, not-a-favorite, AHL 409, per user, route auth | PASS |
| Migration 018 on local Postgres 16; unique index rejects two primaries; four concurrent sets leave exactly one | PASS |
| Older clients: the response only gains a field | PASS (additive) |

**Release follow-ups:** deploy check before TEAMCARD-02 is tested against the
live API.
