# API-TEAMCARD-09 — Build each team's prospect pool from the NHL draft records (backend)

New ticket, written in this repo on 2026-12-12. Add it to the WebApp's
`docs/agent-ticket-index.md`. It fixes API-TEAMCARD-02's data gap and feeds
API-TEAMCARD-07's ranking.

**Status:** ACTIVE (implemented on `feature/prospect-pool-coverage`, from
main; not merged)

**Why (Product Owner, 2026-12-12):** Chris asked, "compare everything to actual
prospect rankings and see if we're in line. Like especially analytically
driven ones." The comparison found that NHL's `/v1/prospects/{team}` list
leaves out most top prospects. It found only 8 of about 30 published names,
missing Martone, Misa, Frondell, Hagens, McKenna, Helenius, Mrtka, Rudolph,
Luchanko, Pugachyov and others. Utah, Detroit and Vancouver had empty lists.
Asked whether to fix the data, add an age adjustment and ease the goalie
scale, Chris said: "Do all three".

**Data findings (live, 2026-12-12):**

- `api-web.nhle.com/v1/draft/picks/{year}/all` lists every pick but has no
  player ids.
- `records.nhl.com/site/api/draft?cayenneExp=draftYear={year}` has every pick
  with `playerId`, one call per year. In 2019-2026, 3 of 1,780 picks have no
  id.
- A player landing's `currentTeamAbbrev` names the team holding the player
  now. Michael Hage, drafted by MTL in 2024, shows DET. A traded or unsigned
  pick can therefore be told apart.
- Arizona's picks (2019-2023) are recorded as `ARI`, and Utah holds them.
- Many top prospects are on NHL rosters now: Martone, Misa, Frondell,
  Hagens, McKenna, Stenberg and Parekh. NHL's prospects list omits players
  like these.

**Delivered:**

- Migration `022_create_prospect_pool_sources.sql`: `draft_records` (raw
  records payload per draft year) and `prospect_rights` (player id → the
  team holding them, when not the drafting team).
- `nhlApiClient.axiosNhlRecords` (`https://records.nhl.com/site/api`).
- Refresh, per team:
  - The pool is NHL's prospects list, plus the team's picks of the last
    eight drafts (`ARI` counts as `UTA`), plus `prospect_rights` held by
    the team.
  - Every player is looked up by landing.
  - A player outside NHL's list is kept only while `currentTeamAbbrev` is
    the team. One held elsewhere is written to `prospect_rights` for that
    team's next refresh, which is one cycle late if it already refreshed.
  - The draft records are fetched once per refresh cycle (8 calls, skipped
    when fresher than six days).
- `TEAMS_PER_CALL` 8 → 4. A full refresh is now 8 calls. The notifier's
  `team-prospects` schedule has 12.
- Mapping: `listPoolProspects` lists NHL's prospects, then every stored
  landing they leave out, in the same entry shape. The route contract is
  unchanged.
- The existing prospects endpoint still works. NHL's list is still the
  first source, with the same fallbacks.

**Evidence (commit on `feature/prospect-pool-coverage`):**

| Check | Result |
| --- | --- |
| `pnpm test` (2 new `API-TEAMCARD-09 Verify:` tests; 02's tests kept) | PASS |
| Pool: an unlisted pick still held is added; a traded pick is left out and recorded for its new team, which picks it up next refresh; an unsigned pick (no team) is left out; Arizona's pick goes to Utah; a failed extra lookup does not fail the team; draft records fetched once for 8 years and not again within six days | PASS |
| Live refresh, all 32 teams, 2026-12-12: 8 calls, the longest 12.9 s; pool 1,474 players (NHL's lists: 638); 222 rights moves recorded; Utah, Detroit and Vancouver filled | PASS |
| Against the published lists (with API-TEAMCARD-07's ranking applied): every one of the 10 published top-10 names is now in the data (0 before) | PASS |

**Release notes:**

- The server must reach `records.nhl.com`. If it can't, the pool is NHL's
  list as before, and the failure is logged.
- On its own, without API-TEAMCARD-07, the list also includes players
  drafted in the window who are in the NHL now. API-TEAMCARD-07 moves them
  to young players and applies the age limit. Merge 07 first, or both
  together.
- Merging with API-TEAMCARD-07 touches the same mapper: 07's
  `mapTeamProspects` should iterate `listPoolProspects(row)`.
