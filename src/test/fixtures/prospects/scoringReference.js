/**
 * The ranking's reference tables as migration 021 seeds them, in the row
 * shape `prospectRepository.readScoringReference` returns, and as the
 * `reference` `mapTeamProspects` takes.
 */
const SEED = require('#platform/migrations/021_create_prospect_scoring_reference.js');
const { toScoringReference } = require('#slices/prospects/prospectService.js');

function seedRows() {
  return {
    factors: SEED.LEAGUE_FACTORS.map((row) => ({ ...row })),
    conferences: SEED.NCAA_CONFERENCES.map((row) => ({ ...row })),
    settings: SEED.SCORE_SETTINGS.map((row) => ({ ...row })),
    benchmarks: SEED.SCORE_BENCHMARKS.map((row) => ({
      name: row.name,
      league: row.league,
      points_per_game: row.pointsPerGame,
      target: row.target,
      notes: row.notes,
    })),
  };
}

const REFERENCE = toScoringReference(seedRows());

module.exports = { SEED, seedRows, REFERENCE };
