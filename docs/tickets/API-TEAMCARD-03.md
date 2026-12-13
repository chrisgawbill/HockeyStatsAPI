# API-TEAMCARD-03 — Player birth dates on the team roster (backend)

Copied from HockeyStatsWebApp `docs/tickets/API-TEAMCARD-03.md` (main at
a4d257b, after PR #157). Delivery rules: the WebApp's
`docs/agent-development.md`.

**Status:** ACTIVE (implemented on `feature/roster-birth-dates`; not merged)

**Started (Product Owner, 2026-12-13):** approving the young core docs
(WebApp PR #157), Chris said: "Yes and then get a PM agent to start work
according to docs". The docs make this ticket the first step: TEAMCARD-05
and API-TEAMCARD-08 both depend on it.

**Goal:** Roster players carry their birth date, so the young-core section can
list the team's young core (25 and under).

**Dependencies:** None. Owned by HockeyStatsAPI (copy before starting). Blocks
[API-TEAMCARD-08](API-TEAMCARD-08.md) (it lists the young core) and
[TEAMCARD-05](TEAMCARD-05.md).

**Read:** the `/team/roster/:triCode` mapper; frontend
`react/src/features/teams/api/teamsApi.ts` `TeamRosterResponseDto` (consumer).

**Product Owner checkpoint:** none.

**Decisions:** 2026-12-12: young core = under-23 players' growth against
last season, with a last-10-games toggle
([design decision 9](../favorite-team-card-design.md#product-owner-decisions)).

**Decision (Product Owner, 2026-12-13):** the young core is players 25 and under, not under
23 ("Make the young core 25 and under", TEAMCARD-05).

**Scope:** add `birthDate` (ISO `YYYY-MM-DD`, or `null` when the payload lacks
it) to each roster player, mapped from the cached NHL roster payload. Additive
only; no other field changes. Check whether the NHL roster payload carries it;
if not, record the alternative (player landing payload, one per player,
cached) and its request cost before adding calls. The NHL prospects payload carries
`birthDate` (see [API-TEAMCARD-02](API-TEAMCARD-02.md)), which shows the NHL
web API exposes it per player; prospects are not roster players, so it does
not replace the roster field.

**Exclusions:** no age computation in the API.

**Acceptance:** every NHL roster player has `birthDate` or `null`; AHL/PWHL
rosters unchanged or `null`.

**Verify:** mapper test with and without the field.

**Findings (live, 2026-12-12 copies of all 32 NHL rosters):** the NHL
roster payload (`/v1/roster/{team}/{season}`) carries `birthDate` as
`YYYY-MM-DD` for every player, so no extra calls are needed.

**Implementation:** `mapRosterPlayer` adds `birthDate`, passed through when
it is an ISO date, else `null`. AHL and PWHL rosters (HockeyTech mappers)
are unchanged.

**Evidence (`feature/roster-birth-dates`):**

| Check | Result |
| --- | --- |
| `API-TEAMCARD-03 Verify:` mapper test: with the field, without it, and a non-ISO value | PASS |
| Existing roster mapper test updated for the new field | PASS |
| `pnpm test` | PASS |

**Release follow-ups:** deploy check.
