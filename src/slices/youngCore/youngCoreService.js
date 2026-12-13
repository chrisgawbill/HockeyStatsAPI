const createError = require('http-errors');
const {
  selectYoungCore,
  mapLast10,
} = require('#slices/youngCore/mappers/youngCoreMapper.js');

/** Game logs fetched at once for one team. */
const GAME_LOG_CONCURRENCY = 6;

function normalizeTriCode(triCode) {
  const code = String(triCode ?? '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) {
    throw createError(400, 'Invalid team tri-code.');
  }
  return code;
}

/** Runs `task` over `items`, at most `limit` at a time, keeping order. */
async function mapWithLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  async function runNext() {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, runNext),
  );
  return results;
}

/**
 * Young core recent form (API-TEAMCARD-08): each NHL roster player 25 and
 * under at the season's start, with totals over their last 10 games. Raw game
 * logs are cached for a day (the player cache) and mapped on read.
 *
 * @param {{
 *   nhlApi: { axiosNhl: import('axios').AxiosInstance },
 *   cache: typeof import('#platform/cacheManager.js'),
 *   rosterService: { getRoster: (triCode: string, seasonId: string) => Promise<{ players: { id: number, position: string, birthDate: string|null }[] }> },
 *   standingsService: { getSeasonStartDate: (seasonId: string) => Promise<string|null> },
 * }} deps
 */
function createYoungCoreService({
  nhlApi,
  cache,
  rosterService,
  standingsService,
}) {
  const { axiosNhl } = nhlApi;
  const { getOrFetchCached, CACHE_TYPES } = cache;

  /** The raw regular-season game log; a player NHL has none for has no games. */
  function fetchGameLog(playerId, seasonId) {
    return getOrFetchCached(
      CACHE_TYPES.PLAYER,
      `game-log_${playerId}_${seasonId}`,
      () =>
        axiosNhl
          .get(`/player/${playerId}/game-log/${seasonId}/2`)
          .then((response) => response.data)
          .catch((error) => {
            if (error?.response?.status === 404) return { gameLog: [] };
            throw error;
          }),
    );
  }

  /** The regular season's first day, or October 1 of its first year if unknown. */
  async function readSeasonStart(seasonId) {
    const start = await standingsService.getSeasonStartDate(seasonId);
    return start ?? `${String(seasonId).slice(0, 4)}-10-01`;
  }

  return {
    /**
     * `{ players: [{ playerId, last10 }] }` in roster order. A player whose
     * game log cannot be read has `last10: null`; the others are still served.
     */
    async getYoungCoreRecent(triCode, seasonId) {
      const team = normalizeTriCode(triCode);
      const [roster, seasonStart] = await Promise.all([
        rosterService.getRoster(team, seasonId),
        readSeasonStart(seasonId),
      ]);
      const youngCore = selectYoungCore(roster.players, seasonStart);
      const players = await mapWithLimit(
        youngCore,
        GAME_LOG_CONCURRENCY,
        async (player) => {
          try {
            const gameLog = await fetchGameLog(player.id, seasonId);
            return {
              playerId: player.id,
              last10: mapLast10(gameLog, player.position === 'G'),
            };
          } catch (error) {
            console.warn(
              `Game log ${player.id} ${seasonId} unavailable:`,
              error.message,
            );
            return { playerId: player.id, last10: null };
          }
        },
      );
      return { players };
    },
  };
}

module.exports = { createYoungCoreService, GAME_LOG_CONCURRENCY };
