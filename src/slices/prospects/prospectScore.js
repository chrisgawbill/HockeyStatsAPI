/**
 * The blended prospect score (API-TEAMCARD-07, design decisions 7, 19-20):
 * one 0-100 scale for every prospect, from draft position, NHLe-adjusted
 * scoring or save percentage. Pure. The parameters below are the defaults,
 * set with the Product Owner on 2026-12-12; rows in `prospect_score_settings`
 * override them (`pnpm prospects:reference`).
 */
const SCORE_MODEL = {
  /**
   * The first pick's draft-position score. Below 100 so that draft position
   * alone never makes a prospect exceptional: a 100 takes a season to match
   * (Product Owner: "only the best prospects should get a 100").
   */
  draftTopScore: 90,
  /** A draft-position score halves every this many picks. */
  draftPickHalfLife: 32,
  /** NHL-equivalent points per 82 games that score 100 (and more is capped). */
  skaterFullScorePoints82: 75,
  /**
   * Curve below that: 100 * (points / full) ** this (1 is a straight line).
   * Fitted to the Product Owner's sense check: in the CHL, a point per game
   * is good (OHL 68) and 1.5 is great (OHL 78) in a draft+1 or +2 season; a
   * point per game in the NCAA is impressive (Hockey East 74).
   */
  skaterCurveExponent: 0.35,
  /**
   * Age adjustment for skater scoring (Product Owner: a 19-year-old's
   * production should count more than a 23-year-old's at the same NHLe).
   * NHL-equivalent points are multiplied by (1 + ageAdjustPerYear) for each
   * year the player is younger than `ageReference` in that season (and
   * divided for each year older). Age is on September 15 of the season's
   * first year, the NHL draft's age cutoff. 0 turns it off.
   */
  ageAdjustPerYear: 0.15,
  ageReference: 20,
  /**
   * Save percentage scored 0 and 100, eased 2026-12-12 so the best goalie
   * prospects land near the best skaters (Product Owner: "Do all three").
   */
  goalieZeroSavePct: 0.88,
  goalieFullSavePct: 0.935,
  /** Curve between them: 100 * share ** this (1 is a straight line). */
  goalieCurveExponent: 0.35,
  /**
   * Added to a save percentage in NHL games before scoring, since NHL
   * shooters are the hardest (0 = no adjustment).
   */
  goalieNhlSavePctBonus: 0.025,
  /**
   * Goalie stats phase in by games played, games / (games + this), half at
   * 8, so a small sample cannot top a team (Product Owner: "Phase goalie
   * stats in").
   */
  goalieHalfWeightGames: 8,
  /** First year: stats weigh gamesPlayed / (gamesPlayed + this), half at 40. */
  firstYearHalfWeightGames: 40,
  /** A prospect is in their first year within this many days of the draft. */
  firstYearDays: 365,
  /** Bands, used to label scores (benchmark check): good, great, exceptional. */
  goodScore: 60,
  greatScore: 75,
  exceptionalScore: 95,
  /** Older players are not listed at all (Product Owner: "an age limit of like 25"). */
  prospectMaxAge: 25,
  /** The same limit for the young players group (a default to confirm). */
  youngPlayerMaxAge: 25,
};

/**
 * `SCORE_MODEL` with stored settings applied (`[{ name, value }]`). Names the
 * model does not have are ignored.
 */
function buildScoreModel(settings = []) {
  const model = { ...SCORE_MODEL };
  for (const { name, value } of settings) {
    if (Object.hasOwn(SCORE_MODEL, name) && Number.isFinite(Number(value))) {
      model[name] = Number(value);
    }
  }
  return model;
}

/** `exceptional`, `great`, `good` or null for a score. */
function bandFor(score, model = SCORE_MODEL) {
  if (score >= model.exceptionalScore) return 'exceptional';
  if (score >= model.greatScore) return 'great';
  if (score >= model.goodScore) return 'good';
  return null;
}

const BAND_ORDER = [null, 'good', 'great', 'exceptional'];

/**
 * Scores a benchmark (`{ league, pointsPerGame, target }`): a skater past the
 * first year scoring that many points per game in that league or NCAA
 * conference. Returns `{ score, band, meetsTarget }`; `score` is null when
 * the league has no factor.
 */
function scoreBenchmark({ league, pointsPerGame, target }, { factors, model }) {
  const games = 40;
  const result = scoreProspect(
    {
      position: 'C',
      draftYear: 2000,
      draftRound: 7,
      draftOverall: 224,
      draftDate: '2000-06-24',
      season: {
        league,
        conference: null,
        gamesPlayed: games,
        points: pointsPerGame * games,
      },
    },
    {
      factors,
      model,
      todayMs: Date.parse('2026-12-12'),
      latestDraftYear: 2026,
    },
  );
  if (result.nhlEquivalentPoints == null) {
    return { score: null, band: null, meetsTarget: false };
  }
  const band = bandFor(result.score, model);
  return {
    score: result.score,
    band,
    meetsTarget: BAND_ORDER.indexOf(band) >= BAND_ORDER.indexOf(target),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function round(value, digits) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

/** `draftTopScore` for the first pick, halving every `draftPickHalfLife` picks. */
function scoreDraftPosition(overallPick, model = SCORE_MODEL) {
  return (
    model.draftTopScore * 0.5 ** ((overallPick - 1) / model.draftPickHalfLife)
  );
}

/** The factor table key: an NCAA season's conference, else its league. */
function factorLeague(season) {
  return season?.league === 'NCAA' ? season.conference : season?.league;
}

/**
 * NHL-equivalent points per 82 games from a season's real totals, or null
 * when the league has no factor or the player has no games.
 */
function toNhlEquivalentPoints(season, factors) {
  const factor = factors[factorLeague(season)]?.factor;
  if (factor == null || !(season?.gamesPlayed > 0)) return null;
  return ((season.points ?? 0) / season.gamesPlayed) * factor * 82;
}

/**
 * The player's age on September 15 of the season's first year (`season`
 * like `20262027`), or null without a birth date or season.
 */
function seasonAge(birthDate, season) {
  const startYear = Number(String(season ?? '').slice(0, 4));
  const [year, month, day] = String(birthDate ?? '')
    .split('-')
    .map(Number);
  if (!startYear || !year) return null;
  const hadBirthday = month < 9 || (month === 9 && day <= 15);
  return startYear - year - (hadBirthday ? 0 : 1);
}

/** The multiplier on NHL-equivalent points for a season age (1 when unknown). */
function ageMultiplier(age, model = SCORE_MODEL) {
  if (age == null || !model.ageAdjustPerYear) return 1;
  return (1 + model.ageAdjustPerYear) ** (model.ageReference - age);
}

/**
 * The stats part of the score (0-100) and how many games back it, or null
 * when the stats cannot be scored: a skater in a league without a factor, a
 * goalie without a save percentage.
 */
function scoreStats({ isGoalie, season, birthDate, factors, model }) {
  if (!season || !(season.gamesPlayed > 0)) return null;
  if (isGoalie) {
    if (season.savePct == null) return null;
    const span = model.goalieFullSavePct - model.goalieZeroSavePct;
    const savePct =
      season.savePct +
      (season.league === 'NHL' ? model.goalieNhlSavePctBonus : 0);
    return {
      score:
        100 *
        clamp((savePct - model.goalieZeroSavePct) / span, 0, 1) **
          model.goalieCurveExponent,
      games: season.gamesPlayed,
    };
  }
  const points82 = toNhlEquivalentPoints(season, factors);
  if (points82 == null) return null;
  const adjusted =
    points82 * ageMultiplier(seasonAge(birthDate, season.season), model);
  return {
    score:
      100 *
      clamp(adjusted / model.skaterFullScorePoints82, 0, 1) **
        model.skaterCurveExponent,
    games: season.gamesPlayed,
  };
}

/** True within `firstYearDays` of the draft (by its date, else by its year). */
function isFirstYear({
  draftDate,
  draftYear,
  latestDraftYear,
  todayMs,
  model,
}) {
  if (draftDate) {
    return (
      todayMs - Date.parse(`${draftDate}T12:00:00Z`) <=
      model.firstYearDays * DAY_MS
    );
  }
  return draftYear != null && draftYear >= latestDraftYear;
}

/**
 * Scores one prospect: `{ score, rankBasis, alwaysListed, nhlEquivalentPoints }`.
 *
 * - First year (drafted within a year): draft position, with stats phased in
 *   by games played (half at `firstYearHalfWeightGames`).
 * - Later: a skater by stats only; a goalie by draft position with stats
 *   phased in (half at `goalieHalfWeightGames`). A skater in a league
 *   without a factor falls back to draft position.
 * - Undrafted: stats only (a goalie's phased in against 0); 0 when the
 *   stats cannot be scored.
 * - `alwaysListed`: a first-round pick of the latest draft.
 * - `rankBasis` is `draftPosition` when draft position carries at least half
 *   the score, else `performance`.
 */
function scoreProspect(
  {
    position,
    birthDate,
    draftYear,
    draftRound,
    draftOverall,
    draftDate,
    season,
  },
  { factors, todayMs, latestDraftYear, model = SCORE_MODEL },
) {
  const isGoalie = position === 'G';
  const stats = scoreStats({ isGoalie, season, birthDate, factors, model });
  const points82 = isGoalie ? null : toNhlEquivalentPoints(season, factors);
  const nhlEquivalentPoints = points82 == null ? null : round(points82, 1);
  const alwaysListed = draftRound === 1 && draftYear === latestDraftYear;

  const goalieWeight = (games) => games / (games + model.goalieHalfWeightGames);

  if (draftOverall == null) {
    const weight = stats && isGoalie ? goalieWeight(stats.games) : 1;
    return {
      score: round(weight * (stats?.score ?? 0), 1),
      rankBasis: 'performance',
      alwaysListed: false,
      nhlEquivalentPoints,
    };
  }

  const firstYear = isFirstYear({
    draftDate,
    draftYear,
    latestDraftYear,
    todayMs,
    model,
  });
  let statsWeight;
  if (!stats) statsWeight = 0;
  else if (firstYear)
    statsWeight = stats.games / (stats.games + model.firstYearHalfWeightGames);
  else if (isGoalie) statsWeight = goalieWeight(stats.games);
  else statsWeight = 1;
  const score =
    statsWeight * (stats?.score ?? 0) +
    (1 - statsWeight) * scoreDraftPosition(draftOverall, model);
  return {
    score: round(score, 1),
    rankBasis: statsWeight > 0.5 ? 'performance' : 'draftPosition',
    alwaysListed,
    nhlEquivalentPoints,
  };
}

/** Sorts scored prospects: score high to low, then draft pick, then name; adds `rank`. */
function rankProspects(prospects) {
  return [...prospects]
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.draftOverall ?? Infinity) - (b.draftOverall ?? Infinity) ||
        String(a.name).localeCompare(String(b.name)),
    )
    .map((prospect, index) => ({ rank: index + 1, ...prospect }));
}

module.exports = {
  SCORE_MODEL,
  seasonAge,
  ageMultiplier,
  buildScoreModel,
  bandFor,
  scoreBenchmark,
  scoreDraftPosition,
  toNhlEquivalentPoints,
  scoreProspect,
  rankProspects,
};
