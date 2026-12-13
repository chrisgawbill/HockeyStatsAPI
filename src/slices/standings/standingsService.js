const {
  mapStandingsTeam,
} = require('#slices/standings/mappers/standingsMapper.js');

/**
 * Standings slice service. The NHL standings endpoint is date-based rather than
 * season-based, so this owns the season -> date translation, the cached fetch,
 * and the mapping into StandingsTeamContract rows.
 *
 * @param {{
 *   nhlApi: { axiosNhl: import('axios').AxiosInstance },
 *   cache: typeof import('#platform/cacheManager.js'),
 *   seasons: typeof import('#platform/seasonHelper.js'),
 * }} deps
 */
function createStandingsService({ nhlApi, cache, seasons }) {
  const { axiosNhl } = nhlApi;
  const { getOrFetchCached, CACHE_TYPES } = cache;

  /**
   * The standings-season index lists each season's first and final dates
   * (standingsStart, standingsEnd).
   * @param {string} season
   * @returns {Promise<any|null>} the season's index entry, or null if unknown
   */
  async function findIndexedSeason(season) {
    const seasonIndex = await getOrFetchCached(
      CACHE_TYPES.STANDINGS,
      'season-index',
      () => axiosNhl.get('/standings-season').then((response) => response.data),
    );
    return (
      (seasonIndex.seasons ?? []).find(
        (indexedSeason) => String(indexedSeason.id) === String(season),
      ) ?? null
    );
  }

  /**
   * Translates a season into the date we should ask the standings for.
   * @param {string} season
   * @returns {Promise<string|null>} YYYY-MM-DD end date, or null if season unknown
   */
  async function getSeasonEndDate(season) {
    return (await findIndexedSeason(season))?.standingsEnd ?? null;
  }

  /**
   * Fetches raw NHL standings for a season. The current season uses the live
   * `/standings/now` route while a past season is translated to its settled end
   * date. An unknown past season yields empty standings rather than an error.
   * @param {string} season
   * @returns {Promise<{ standings: any[] }>} Raw, unmapped standings payload.
   */
  async function fetchStandings(season) {
    if (season === seasons.getCurrentSeasonId()) {
      const response = await axiosNhl.get('/standings/now');
      return response.data;
    }
    const endDate = await getSeasonEndDate(season);
    if (!endDate) return { standings: [] };
    const response = await axiosNhl.get(`/standings/${endDate}`);
    return response.data;
  }

  return {
    /**
     * The regular season's first day (YYYY-MM-DD), or null if the season is
     * unknown.
     */
    async getSeasonStartDate(season) {
      return (await findIndexedSeason(season))?.standingsStart ?? null;
    },

    /**
     * Cached standings payload for a season, with `standings` replaced by
     * normalized StandingsTeamContract rows.
     */
    async getStandings(seasonId) {
      const standingsPayload = await getOrFetchCached(
        CACHE_TYPES.STANDINGS,
        seasonId,
        () => fetchStandings(seasonId),
        { seasonId },
      );
      const standings = (standingsPayload.standings ?? [])
        .map(mapStandingsTeam)
        .filter(Boolean);
      return { ...standingsPayload, standings };
    },

    /**
     * The current season's raw standings rows straight from the NHL, skipping
     * the 24-hour cache, for the nightly playoff odds run.
     */
    async fetchCurrentStandingsRows() {
      const standingsPayload = await fetchStandings(
        seasons.getCurrentSeasonId(),
      );
      return standingsPayload.standings ?? [];
    },
  };
}

module.exports = { createStandingsService };
