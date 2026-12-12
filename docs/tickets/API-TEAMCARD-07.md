# API-TEAMCARD-07 — Rank a team's prospects with one blended score (backend)

Copied from HockeyStatsWebApp `docs/tickets/API-TEAMCARD-07.md`. Builds on
API-TEAMCARD-02; blocks TEAMCARD-04 (the card's prospects section).

**Status:** ACTIVE (implemented on `feature/prospect-ranking`; Product
Owner checkpoint: goalies, scales and NHLe source given; not merged)

**Decisions (Product Owner, 2026-12-12):** free sources only; one blended
score; last year's first-round picks always listed; Rob Vollman's NHLe
behind the scenes; first-year prospects mostly by draft position with
stats phased in; goalies by save percentage with a minimum of games; top 5
on the card; `currentSeason` carries `savePct` for goalies.

**Checkpoint decisions (Product Owner, 2026-12-12):**

- Goalies: score by save percentage with no league adjustment ("a
  seventh-round goalie can always be a starter out of nowhere"). The
  10-game minimum, kept at first, was replaced later the same day:
  "Phase goalie stats in." Stats now weigh games / (games + 8) against
  draft position, so a small sample cannot top a team.
- Goalie scale, eased the same day after the comparison ("Do all three").
  The goal was for the consensus best goalie prospects to land near the
  best skaters; Jacob Fowler had been at 16.3.
  - Save percentage now runs from .880 (0) to .935 (100) on the skaters'
    curve (exponent 0.35).
  - Stats weigh half at 8 games.
  - NHL save percentage counts .025 more (`goalieNhlSavePctBonus`). **This
    is a league adjustment for NHL games only, which goes against the
    earlier "no league adjustment".** Setting it to 0 undoes it.
  - Fowler (.907 in 21 NHL games) goes from 16.3 to 76.6. Without the NHL
    bonus he is 61.9.
  - Goalies in a team's prospect top 5 go from 0 to 11 of 32. Halving at
    5 games put Fowler at 80, but put a goalie in 24 teams' top 5.
- Age limit: "prospects should have an age limit of like 25". Players older
  than 25 are not listed (setting `prospectMaxAge`). On 2026-12-12 that
  removes 60 of 638.
- Young players: "Maybe we have a different section in like for young
  players. in the NHL. And he could count towards a young player if he's
  currently playing in the NHL. If he's not, then he's still a prospect."
  (Context: Jack Quinn, 25, scored 100 as a prospect.) Players on the
  team's NHL roster now are served as `youngPlayers`, ranked the same way.
  Sent down, they are prospects again. The young players' age limit is 25
  too (`youngPlayerMaxAge`), **a default for Chris to confirm**. The front
  end needs its own ticket to show this section.
- Spread: asked "32 prospects now score 80 or more, up from 5. Is that
  spread okay with you?", Chris said "Yeah, that's good." The count is 17
  after the age limit and the young players split (22 on the wider
  API-TEAMCARD-09 pool with the age adjustment).
- Comparison with published rankings: "compare everything to actual
  prospect rankings and see if we're in line. Like especially analytically
  driven ones." The comparison is below. Chris then said "Do all three": fix
  the data (API-TEAMCARD-09), add an age adjustment, and ease the goalie
  scale.
- Age adjustment: a skater's NHL-equivalent points are multiplied by 1.15
  for each year younger than 20 that season, and divided by 1.15 for each
  year older. Age is taken on September 15 of the season's first year, the
  NHL draft cutoff. It is in the spirit of Hockey Prospecting, which judges
  production against players of the same age. The settings are
  `ageAdjustPerYear` (0.15; 0 turns it off) and `ageReference` (20).
  `nhlEquivalentPoints` stays unadjusted. The benchmarks are scored at the
  reference age, a typical draft+2 season.
  - Tuned on the published top 10 (Wheeler and The Hockey Writers),
    counting how many land in our top 50: 0.10 gives 3, 0.15 gives 6, and
    0.20 or 0.25 also give 6.
- Scales, corrected the same day: "a 100 should be exceptional. Not totally
  out of reach, but only the best prospects should get a 100." 60 adjusted
  points scoring 100 was too low a bar. Rescaled so only a handful of the
  best prospects league-wide land at or near 100 (from the live
  distribution of all 638 prospects):
  - skaters: 75 NHL-equivalent points per 82 games score 100 (was 60). Only
    one prospect is above it (79.4); the next are 62.1 and 61.5;
  - goalies: .900 (0) to .955 (100), was .950. The best is .953;
  - draft position: the first pick scores 90 (was 100), halving every 32
    picks, so draft position alone never reaches 100.
  - Result: 2 prospects at 90 or more (was 4 at 100) and 5 at 80 or more
    (was 15).
- League factors, given later the same day: Rob Vollman's updated list
  (Hockey Abstract, May 22, 2017), quoted in The Leafs Nation,
  "Re-approaching the methodology of NHLe", matching ProHockeyRumors (May
  2017). USHL, ECHL, CCHA and Atlantic Hockey America are not in it and stay
  on draft fallback unless sourced. Where the data says only "NCAA", look up
  the school's conference.
- Sense check for the score, Chris's words: "a point per game in the NCAA
  is impressive; in the CHL, over a point per game is good and 1.5 points
  per game is ideal in a draft+1 or draft+2 season." Tuned so those land as
  good and great, with 100 still only for the best. Bands: good 60+, great
  75+, exceptional 95+:
  - skater stats now follow a curve, 100 x (points / 75) ^ 0.35, instead
    of a straight line. 75 NHL-equivalent points still score 100;
  - CHL, 1 point per game: OHL 68, WHL 67, QMJHL 64 (good);
  - CHL, 1.5 points per game: OHL 78, WHL 77 (great), QMJHL 73 (just under
    great, because its factor is lower);
  - NCAA, 1 point per game: NCHC 77, Hockey East 74, Big Ten 70, ECAC 62;
  - Result: still 2 at 95 or more and 4 at 90 or more. 32 of 638 are at 80
    or more, up from 5, because junior, NCAA and AHL scoring now lands in
    the good-to-great range.

**Data findings (live, 2026-12-12, from API-TEAMCARD-02's landing reads):**

- `seasonTotals` covers every league prospects play in, with `gamesPlayed`,
  `goals`, `assists`, `points` (goalies: `savePctg`, `goalsAgainstAvg`,
  `wins`), named by `leagueAbbrev`. Seen: AHL, NHL, ECHL, NCAA (one name for
  all conferences; the school is `teamName`), OHL, WHL, QMJHL, USHL, BCHL, NAHL, USports, KHL, VHL,
  MHL, SHL, HockeyAllsvenskan, HockeyEttan, U20 Nationell, Liiga,
  U20 SM-sarja, NL, SL, Czechia, Slovakia, Poland. Five checked across
  leagues: Filip Eriksson (SHL), Sam Harris (NCAA), Alexander Zharovsky
  (KHL), Owen Beck (NHL/AHL), Jacob Fowler (goalie, NHL/AHL).
- The NHL's prospect lists hold only 60 players from the 2026 draft, so most
  2026 first-rounders are missing from the source. Only 7 are "always
  listed" league-wide (STL Lawrence, Dagenais; WPG Björck; SEA Reid; PIT
  Ruck; OTT Lagerberg Hoen, Cover).

**Reference data in our own database (Product Owner, 2026-12-12):** Chris
asked on a call, "Should we put all this information in a database table of
our own in our server? That way we can just reference it whenever", and then
said "All right, do that." The factors, NCAA conferences, score parameters
and his benchmarks now live in tables (migration
`021_create_prospect_scoring_reference.js`), seeded with the values below.
They can be changed or extended (say, a USHL factor) with
`pnpm prospects:reference` and no code change. The config files are gone.
- `prospect_league_factors`: league (or NCAA conference), factor, source,
  verified flag, notes. The database requires a source and a factor in
  (0, 1].
- `ncaa_conferences`: school, conference.
- `prospect_score_settings`: name, value, notes. Values override
  `SCORE_MODEL` by name, and the seed equals the code's defaults (a test
  checks this). An unknown name is refused.
- `prospect_score_benchmarks`: name, league, points per game, target band,
  notes. `pnpm prospects:reference check` scores each one and exits 1 on a
  miss. Seeded with Chris's sense check: CHL 1.0 per game good and 1.5 great,
  NCAA 1.0 good (NCHC, Hockey East, Big Ten, ECAC). On the seed, only
  QMJHL 1.5 misses: 73.2 against great.
- The API reads the tables at most every 5 minutes per process, so a change
  shows within 5 minutes. Seed rows never overwrite edits.

**Equivalency table:** `prospect_league_factors`. Every factor names a
source.
- **What is in it now:**
  - NHL = 1 (by definition).
  - Vollman's updated list (Hockey Abstract, May 22, 2017), quoted in The
    Leafs Nation, supplied by the Product Owner: KHL 0.74, SHL 0.58,
    AHL 0.47, Liiga 0.43, Swiss NLA (`NL`) 0.43, NCHC 0.43, Hockey East
    0.38, Big Ten 0.33, OHL 0.30, WHL 0.29, QMJHL 0.25, ECAC 0.23.
  - Neither The Leafs Nation nor ProHockeyRumors can be opened from the build
    environment, so the numbers are as supplied, marked `verified: false`.
- **NCAA conferences:** `ncaa_conferences` maps each
  school, by the NHL API's `teamName`, to its 2026-27 Division I conference.
  It was written by hand and needs updating on realignment.
  `currentSeason.conference` carries the conference.
  - All 42 schools seen on 2026-12-12 are in it except **Maryville Univ.**,
    whose conference I could not establish. Its one prospect scores by draft
    position.
- **Not covered**, so these score by draft position: USHL, ECHL, VHL, MHL,
  HockeyAllsvenskan, Czechia, junior and smaller leagues, and NCAA schools in
  CCHA, Atlantic Hockey America or no conference. That is 70 of 557 skaters
  with stats (was 212). 96 of 108 NCAA skaters now have a factor.
- No factors were invented.

**Delivered:**

- `src/slices/prospects/prospectScore.js`: the pure score, default
  parameters in `SCORE_MODEL` (overridden by `prospect_score_settings`):
  - draft position 90 for pick 1, halving every 32 picks;
  - skaters: NHL-equivalent points per 82 games, scored
    100 x (points / 75) ^ 0.35, so 75 or more scores 100;
  - goalies: save percentage .880 (0) to .935 (100) on a 0.35 curve, NHL
    games +.025, phased in by games / (games + 8) against draft position
    (against 0 when undrafted);
  - skaters: NHL-equivalent points times 1.15 per year younger than 20
    (divided per year older) before the curve;
  - first year (365 days from the draft date): stats phased in by
    games / (games + 40);
  - fallbacks to draft position; undrafted from stats only (0 without
    usable stats);
  - `rankBasis` is `performance` when stats carry more than half the score.
- The response is `{ updatedAt, prospects, youngPlayers }`. `youngPlayers`
  are the team's prospects on its NHL roster now (NHL `/v1/roster/{team}/{season}`
  through the shared 24-hour roster cache). If the roster can't be read, a
  player whose current club is the NHL counts as on it. Both lists drop
  players over their age limit, and each is ranked on its own.
- Each player has `age` (whole years today, from `birthDate`).
- The contract adds `rank`, `score`, `rankBasis`, `alwaysListed`,
  `currentSeason` (`{ season, league, conference, gamesPlayed, goals,
  assists, points, savePct }`, real numbers; `conference` only for NCAA) and `nhlEquivalentPoints`, sorted by rank.
  - `season` is added beyond the ticket: a prospect with no games yet this
    season (Quentin Musty, SJS) shows last season's totals, and the card
    needs to say so.
- Computed on read from the stored weekly payloads rather than stored at
  refresh, following the API's mapping rule (raw cached, mapped on read).
  The refresh is unchanged. The only NHL call a request can cause is the
  team's roster, at most once a day per team through the roster cache.

**Product Owner checkpoint: ranked lists on real data (2026-12-12, with the
goalie phase-in, the age limit and young players split out by that day's
NHL rosters):**

```text
MTL prospects (31; top 5)
   1. Luke Mittelstadt (D, 23), AHL 27 pts in 20 GP; 2023 #197; score 88, performance
   2. Alexander Zharovsky (R, 19), KHL 26 pts in 33 GP; 2025 #34; score 85.4, performance
   3. Logan Sawyer (C, 20), NCAA (Hockey East) 23 pts in 16 GP; 2024 #78; score 83.5, performance
   4. Vinzenz Rohrer (C, 22), NL 26 pts in 24 GP; 2022 #75; score 79, performance
   5. Sam Harris (L, 23), NCAA (NCHC) 14 pts in 19 GP; 2023 #133; score 69, performance
MTL young players (5)
   1. Owen Beck (C, 22), NHL 6 pts in 18 GP; 2022 #33; score 70.2, performance
   2. Florian Xhekaj (L, 22), NHL 4 pts in 18 GP; 2023 #101; score 60.9, performance
   3. David Reinbacher (D, 22), AHL 7 pts in 16 GP; 2023 #5; score 59.3, performance
   4. Adam Engstrom (D, 23), NHL 2 pts in 23 GP; 2022 #92; score 43.9, performance
   5. Jacob Fowler (G, 22), NHL 21 GP, 0.907 sv%; 2023 #69; score 16.3, performance
CHI prospects (23; top 5)
   1. Gavin Hayes (L, 22), AHL 27 pts in 26 GP; 2022 #66; score 80.3, performance
   2. John Mustard (C, 20), NCAA (Hockey East) 20 pts in 16 GP; 2024 #67; score 79.5, performance
   3. Julius Sumpf (C, 21), NCAA (Hockey East) 19 pts in 16 GP; 2025 #98; score 78.1, performance
   4. Nathan Behm (R, 19), NCAA (NCHC) 14 pts in 17 GP; 2025 #66; score 71.7, performance
   5. Nick Lardis (L, 21), AHL 7 pts in 10 GP; 2023 #67; score 69.9, performance
CHI young players (3)
   1. Roman Kantserov (R, 22), NHL 25 pts in 33 GP; 2023 #44; score 93.6, performance
   2. Ethan Del Mastro (D, 23), NHL 4 pts in 22 GP; 2021 #105; score 56.8, performance
   3. Drew Commesso (G, 24), AHL 7 GP, 0.890 sv%; 2020 #46; score 25.2, draftPosition
SJS prospects (13; top 5)
   1. Yegor Rimashevskiy (R, 21), KHL 13 pts in 15 GP; 2023 #203; score 88.3, performance
   2. Joey Muldowney (R, 22), NCAA (Hockey East) 18 pts in 17 GP; 2022 #172; score 75, performance
   3. Ethan Cardwell (R, 24), AHL 21 pts in 26 GP; 2021 #121; score 73.5, performance
   4. Quentin Musty (L, 21), AHL 45 pts in 61 GP (2025-26); 2023 #26; score 71.2, performance
   5. Filip Bystedt (C, 22), AHL 11 pts in 15 GP; 2022 #27; score 71.1, performance
SJS young players (2)
   1. Cam Lund (C, 22), AHL 8 pts in 13 GP; 2022 #34; score 66.8, performance
   2. Luca Cagnoni (D, 21), NHL 4 pts in 18 GP; 2023 #123; score 60.9, performance
```

League-wide, 537 prospects (17 at 80 or more, none at 90 or more), 41 young
players, 60 left out by age.
- Prospect top 5: Prokhor Poltapov (BUF, KHL) 88.9; Yegor Rimashevskiy
  (SJS, KHL) 88.3; Luke Mittelstadt (MTL, AHL) 88; Jayden Perron (CAR,
  Big Ten) 87.3; Alexander Zharovsky (MTL, KHL) 85.4.
- Young players top 3: Jack Quinn (BUF) 100; Roman Kantserov (CHI) 93.6;
  Matvei Michkov (PHI) 93.3.

**Comparison with published rankings (2026-12-12, on API-TEAMCARD-09's pool,
after the age adjustment and the eased goalie scale):**

- Sources: Scott Wheeler's top 100 (The Athletic, 2026), The Hockey
  Writers' 2026-27 preseason top 100 and team top 10s, Daily Faceoff's
  team top 10s and top 25 goalie prospects, NHL.com's 32 in 32, The Hockey
  News Future Watch and Elite Prospects. Only their search snippets were
  readable; the pages are paywalled or blocked from the build environment.
- Coverage: on NHL's own prospects lists only, about 8 of 30 published
  names were in the data. With API-TEAMCARD-09's pool, all 10 published
  top-10 names are.
- Published top 10 in our ranking (prospects and young players together):

  | | NHL lists | pool | + age | + goalies |
  | --- | --- | --- | --- | --- |
  | in our top 25 | 0 of 10 | 0 of 10 | 3 of 10 | 3 of 10 |
  | in our top 50 | 0 of 10 | 2 of 10 | 6 of 10 | 6 of 10 |

- Our prospect top 10: O'Brien 90.9, Zharovsky 89.7, Benak 87.6, Griffin
  87.1, Hage 86.4, Rudolph 84.4, Rimashevskiy 84.1, Malhotra 84.1,
  Kucharcik 83.7, Reschny 83.7.
- Team checks:
  - Montréal: Zharovsky #1, as in the published lists. Fowler is 76.6 in
    young players.
  - Buffalo: Rudolph #1. Published lists have Helenius #1, and he is in
    our young players at 77.3.
  - Philadelphia: Martone tops the published lists, and he is in our young
    players at 74.6. Our prospects are led by Berglund 83.7.
- Still out of line:
  - Martone (74.6), Parekh (73.7) and Iginla (59.4) rank low on modest
    points this season.
  - Defensive defensemen rank low: Mrtka is at 40.8, because the score
    counts points only.
  - Young players include established NHL players 25 and under (Hughes,
    Celebrini), who all score 100.
  - Skaters past their first year are not phased in, so a small sample
    can still rank high.

**Answers after the comparison (Product Owner, 2026-12-12, by voice; the
transcript may have misheard some words):**

- Young players: "young players is fine as is." No rookie or games limit,
  so established NHL players 25 and under stay in. The age limit stays at
  25 (`youngPlayerMaxAge`).
- Goalies: "you decide what's best for the goalies." Decided: keep the
  eased scale as built, including the NHL bonus of .025, so Fowler is
  76.6. Without the bonus the consensus top goalie prospect would be 61.9,
  and the stronger setting tried put a goalie in 24 teams' top 5.
- Small samples for skaters: "should stay as is with the first round pick
  being priority ... for the first year, and then stats being
  deterministic. The second year after." No change: in the first year,
  draft position leads and stats are phased in; from the second year,
  stats alone decide.

**Open for the Product Owner:**

1. Maryville Univ.: which conference, if any (one prospect).
2. Front end: a ticket for the Young players section.
3. Factors for USHL, ECHL, CCHA, Atlantic Hockey America, VHL and others,
   if a source turns up.

**Evidence (commit on `feature/prospect-ranking`):**

| Check | Result |
| --- | --- |
| `pnpm test` (18 new `API-TEAMCARD-07 Verify:` tests in `prospectScore.test.js` and `prospects.test.js`; 02's tests updated for the ranked contract) | PASS |
| First-year first-rounder listed and draft based; stats raise a first-year score with games; older prospect by performance; uncovered league falls back (also an unknown school and a CCHA school); goalie stats phase in by games, with the eased scale and NHL bonus; age adjustment; young players by today's NHL roster, with the current club as fallback; age limits; Chris's CHL and NCAA sense check; undrafted gets a score; `currentSeason` unadjusted | PASS |
| Seed test: every factor names a source, is in (0, 1] and has a `verified` flag; seeded settings equal `SCORE_MODEL`; only QMJHL 1.5 misses its benchmark; migration seeds with `ON CONFLICT DO NOTHING` | PASS |
| Reference service: read once and cached, edits apply on the next read, removing a setting restores the default, edits validated | PASS |
| Local Postgres 16: migrations 001-021 apply and re-run as "No pending migrations"; every `pnpm prospects:reference` command run; MTL served through the real tables (Mittelstadt 88, Zharovsky 85.4, Sawyer 83.5 Hockey East) | PASS |
| Live, all 32 teams with that day's NHL rosters: 638 players, 537 prospects (17 at 80 or more), 41 young players, 60 over 25 left out | PASS (for review) |

**Release follow-ups:** verify the factors against the publication; deploy check.
