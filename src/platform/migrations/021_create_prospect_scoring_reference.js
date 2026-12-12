/**
 * Reference data for the prospect ranking (API-TEAMCARD-07), kept in our own
 * tables so it can be changed or extended (say, a USHL factor) without a code
 * change. Manage it with `pnpm prospects:reference`.
 *
 * - `prospect_league_factors`: NHLe factor by league (`seasonTotals`
 *   `leagueAbbrev`) or, for NCAA, by conference. Every row names its source.
 * - `ncaa_conferences`: each school's conference, by the NHL API's
 *   `teamName`, since the NHL data says only "NCAA".
 * - `prospect_score_settings`: the score's parameters (`SCORE_MODEL` names in
 *   `prospectScore.js`), overriding the code's defaults.
 * - `prospect_score_benchmarks`: the Product Owner's sense checks, scored by
 *   `pnpm prospects:reference check`.
 *
 * Seeded with the values agreed with the Product Owner on 2026-12-12. Seed
 * rows never overwrite existing ones.
 */

const VOLLMAN_2017 =
  'Rob Vollman, updated translation factors (Hockey Abstract, May 22, 2017), quoted in The Leafs Nation, "Re-approaching the methodology of NHLe" (June 1, 2017); matches ProHockeyRumors (May 2017)';
const VOLLMAN_NOTES =
  'https://theleafsnation.com/2017/06/01/re-approaching-the-methodology-of-nhle (also https://www.prohockeyrumors.com/2017/05/snapshots-lee-nhle.html). Supplied by the Product Owner 2026-12-12; neither page could be opened from the build environment, so not checked against the publication.';

const LEAGUE_FACTORS = [
  {
    league: 'NHL',
    factor: 1,
    source: 'Definition: the NHL is the reference league',
    verified: true,
    notes: null,
  },
  ...[
    ['KHL', 0.74, null],
    ['SHL', 0.58, null],
    ['AHL', 0.47, null],
    ['Liiga', 0.43, null],
    ['NL', 0.43, 'Swiss NLA in the source.'],
    ['NCHC', 0.43, 'NCAA conference.'],
    ['Hockey East', 0.38, 'NCAA conference.'],
    ['Big Ten', 0.33, 'NCAA conference.'],
    ['ECAC', 0.23, 'NCAA conference.'],
    ['OHL', 0.3, null],
    ['WHL', 0.29, null],
    ['QMJHL', 0.25, null],
  ].map(([league, factor, note]) => ({
    league,
    factor,
    source: VOLLMAN_2017,
    verified: false,
    notes: note ? `${note} ${VOLLMAN_NOTES}` : VOLLMAN_NOTES,
  })),
];

/** Division I men's hockey, 2026-27, written by hand. */
const CONFERENCE_SCHOOLS = {
  'Hockey East': [
    'Boston College',
    'Boston Univ.',
    'Merrimack College',
    'Northeastern Univ.',
    'Providence College',
    'UMass',
    'UMass Lowell',
    'Univ. of Connecticut',
    'Univ. of Maine',
    'Univ. of Massachusetts',
    'Univ. of Massachusetts-Lowell',
    'Univ. of New Hampshire',
    'Univ. of Vermont',
  ],
  'Big Ten': [
    'Michigan State Univ.',
    'Ohio State Univ.',
    'Penn State Univ.',
    'Univ. of Michigan',
    'Univ. of Minnesota',
    'Univ. of Notre Dame',
    'Univ. of Wisconsin',
  ],
  NCHC: [
    'Arizona State Univ.',
    'Colorado College',
    'Miami Univ. (Ohio)',
    'St. Cloud State Univ.',
    'Univ. of Denver',
    'Univ. of Minnesota-Duluth',
    'Univ. of Nebraska-Omaha',
    'Univ. of North Dakota',
    'Western Michigan Univ.',
  ],
  ECAC: [
    'Brown Univ.',
    'Clarkson Univ.',
    'Colgate Univ.',
    'Cornell Univ.',
    'Dartmouth College',
    'Harvard Univ.',
    'Princeton Univ.',
    'Quinnipiac Univ.',
    'Rensselaer Polytechnic Institute',
    'St. Lawrence Univ.',
    'Union College',
    'Yale Univ.',
  ],
  CCHA: [
    'Augustana Univ.',
    'Bemidji State Univ.',
    'Bowling Green State Univ.',
    'Ferris State Univ.',
    'Lake Superior State Univ.',
    'Michigan Tech Univ.',
    'Minnesota State Univ. (Mankato)',
    'Northern Michigan Univ.',
    'Univ. of St. Thomas',
  ],
  'Atlantic Hockey America': [
    'American International College',
    'Bentley Univ.',
    'Canisius Univ.',
    'Holy Cross',
    'Mercyhurst Univ.',
    'Niagara Univ.',
    'Robert Morris Univ.',
    'Rochester Institute of Technology',
    'Sacred Heart Univ.',
    'U.S. Air Force Academy',
    'U.S. Military Academy',
  ],
  Independent: [
    'Long Island Univ.',
    'Stonehill College',
    'Univ. of Alaska-Fairbanks',
    'Univ. of Alaska-Anchorage',
    'Lindenwood Univ.',
  ],
};

const NCAA_CONFERENCES = Object.entries(CONFERENCE_SCHOOLS).flatMap(
  ([conference, schools]) => schools.map((school) => ({ school, conference })),
);

/** `SCORE_MODEL` values as set with the Product Owner on 2026-12-12. */
const SCORE_SETTINGS = [
  ['draftTopScore', 90, 'Draft-position score of the first pick'],
  ['draftPickHalfLife', 32, 'Picks over which the draft score halves'],
  [
    'skaterFullScorePoints82',
    75,
    'NHL-equivalent points per 82 that score 100',
  ],
  ['skaterCurveExponent', 0.35, '100 x (points / full) ^ this'],
  [
    'ageAdjustPerYear',
    0.15,
    'Skater points x (1 + this) per year younger than ageReference',
  ],
  ['ageReference', 20, 'Season age at which the age adjustment is 1'],
  ['goalieZeroSavePct', 0.88, 'Save percentage scored 0'],
  ['goalieFullSavePct', 0.935, 'Save percentage scored 100'],
  ['goalieCurveExponent', 0.35, '100 x (save percentage share) ^ this'],
  [
    'goalieNhlSavePctBonus',
    0.025,
    'Added to NHL save percentage before scoring (default to confirm)',
  ],
  [
    'goalieHalfWeightGames',
    8,
    'Goalie games at which save percentage weighs half',
  ],
  [
    'firstYearHalfWeightGames',
    40,
    'First year: games at which stats weigh half',
  ],
  ['firstYearDays', 365, 'Days after the draft that count as the first year'],
  ['goodScore', 60, 'Band: good from this score'],
  ['greatScore', 75, 'Band: great from this score'],
  ['exceptionalScore', 95, 'Band: exceptional from this score'],
  ['prospectMaxAge', 25, 'Older players are not prospects'],
  [
    'youngPlayerMaxAge',
    25,
    'Age limit of the young players group (default to confirm)',
  ],
].map(([name, value, notes]) => ({ name, value, notes }));

const CHRIS =
  'Product Owner 2026-12-12: "a point per game in the NCAA is impressive; in the CHL, over a point per game is good and 1.5 points per game is ideal in a draft+1 or draft+2 season."';

/** Each: a skater past the first year at this many points per game. */
const SCORE_BENCHMARKS = [
  ...['OHL', 'WHL', 'QMJHL'].flatMap((league) => [
    { name: `${league} 1.0 ppg`, league, pointsPerGame: 1, target: 'good' },
    { name: `${league} 1.5 ppg`, league, pointsPerGame: 1.5, target: 'great' },
  ]),
  ...['NCHC', 'Hockey East', 'Big Ten', 'ECAC'].map((league) => ({
    name: `${league} 1.0 ppg`,
    league,
    pointsPerGame: 1,
    target: 'good',
  })),
].map((benchmark) => ({ ...benchmark, notes: CHRIS }));

/** @param {{ query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }} client */
async function up(client) {
  await client.query(`
		CREATE TABLE IF NOT EXISTS prospect_league_factors (
			league text PRIMARY KEY,
			factor numeric NOT NULL CHECK (factor > 0 AND factor <= 1),
			source text NOT NULL CHECK (source <> ''),
			verified boolean NOT NULL DEFAULT false,
			notes text,
			updated_at timestamptz NOT NULL DEFAULT now()
		);
		CREATE TABLE IF NOT EXISTS ncaa_conferences (
			school text PRIMARY KEY,
			conference text NOT NULL,
			updated_at timestamptz NOT NULL DEFAULT now()
		);
		CREATE TABLE IF NOT EXISTS prospect_score_settings (
			name text PRIMARY KEY,
			value numeric NOT NULL,
			notes text,
			updated_at timestamptz NOT NULL DEFAULT now()
		);
		CREATE TABLE IF NOT EXISTS prospect_score_benchmarks (
			name text PRIMARY KEY,
			league text NOT NULL,
			points_per_game numeric NOT NULL CHECK (points_per_game > 0),
			target text NOT NULL CHECK (target IN ('good', 'great', 'exceptional')),
			notes text,
			updated_at timestamptz NOT NULL DEFAULT now()
		)
	`);
  for (const row of LEAGUE_FACTORS) {
    await client.query(
      `INSERT INTO prospect_league_factors (league, factor, source, verified, notes)
			VALUES ($1, $2, $3, $4, $5) ON CONFLICT (league) DO NOTHING`,
      [row.league, row.factor, row.source, row.verified, row.notes],
    );
  }
  for (const row of NCAA_CONFERENCES) {
    await client.query(
      `INSERT INTO ncaa_conferences (school, conference)
			VALUES ($1, $2) ON CONFLICT (school) DO NOTHING`,
      [row.school, row.conference],
    );
  }
  for (const row of SCORE_SETTINGS) {
    await client.query(
      `INSERT INTO prospect_score_settings (name, value, notes)
			VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING`,
      [row.name, row.value, row.notes],
    );
  }
  for (const row of SCORE_BENCHMARKS) {
    await client.query(
      `INSERT INTO prospect_score_benchmarks (name, league, points_per_game, target, notes)
			VALUES ($1, $2, $3, $4, $5) ON CONFLICT (name) DO NOTHING`,
      [row.name, row.league, row.pointsPerGame, row.target, row.notes],
    );
  }
}

module.exports = {
  up,
  LEAGUE_FACTORS,
  NCAA_CONFERENCES,
  SCORE_SETTINGS,
  SCORE_BENCHMARKS,
};
