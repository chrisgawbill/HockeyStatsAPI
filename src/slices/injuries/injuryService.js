const createError = require('http-errors');
const defaultRepository = require('#slices/injuries/injuryRepository.js');
const {
  STATUSES,
  toNameKey,
  buildRosterMatcher,
  listEspnTeamEntries,
  mapEspnInjury,
  mapManualInjury,
  listActiveManualRows,
  mergeInjuries,
} = require('#slices/injuries/mappers/injuryMapper.js');

const TRI_CODE_PATTERN = /^[A-Z]{3}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ESPN_CACHE_KEY = 'nhl';
const EASTERN_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
});

function normalizeTriCode(triCode) {
  const code = String(triCode ?? '').toUpperCase();
  if (!TRI_CODE_PATTERN.test(code)) {
    throw createError(400, 'Invalid team tri-code.');
  }
  return code;
}

/**
 * Team injuries (API-TEAMCARD-05) from ESPN's unofficial league injuries
 * list, with manual entries as the fallback. The raw ESPN payload is cached
 * for 30 minutes (one call covers every team) and mapped on read. When ESPN
 * cannot be reached and no fresh copy is cached, an expired copy is never
 * served: the team's manual entries are, labeled `source: 'manual'`, or the
 * route is a 503.
 *
 * @param {{
 *   espnApi: { axiosEspnNhl: { get: (path: string) => Promise<{ data: any }> } },
 *   cache: { readCache: Function, writeCache: Function, CACHE_TYPES: Record<string, string> },
 *   withTransaction: (callback: (client: any) => Promise<any>) => Promise<any>,
 *   rosterService: { getRoster: (triCode: string, seasonId: string) => Promise<{ players: { id: number, name: string }[] }> },
 *   seasons: typeof import('#platform/seasonHelper.js'),
 *   repository?: typeof defaultRepository,
 *   now?: () => number,
 * }} deps
 */
function createInjuryService({
  espnApi,
  cache,
  withTransaction,
  rosterService,
  seasons,
  repository = defaultRepository,
  now = Date.now,
}) {
  let inFlightFetch = null;

  /** The league payload: a fresh cached copy, else ESPN (throws when ESPN fails). */
  async function getEspnPayload() {
    const cached = await cache.readCache(
      cache.CACHE_TYPES.INJURIES,
      ESPN_CACHE_KEY,
    );
    if (cached) return cached;
    inFlightFetch ??= (async () => {
      const response = await espnApi.axiosEspnNhl.get('/injuries');
      const payload = response.data;
      if (!Array.isArray(payload?.injuries)) {
        throw new Error('ESPN injuries payload has no injuries list.');
      }
      try {
        await cache.writeCache(
          cache.CACHE_TYPES.INJURIES,
          ESPN_CACHE_KEY,
          payload,
        );
      } catch (error) {
        console.error('Failed to cache ESPN injuries:', error.message);
      }
      return payload;
    })().finally(() => {
      inFlightFetch = null;
    });
    return inFlightFetch;
  }

  /** A matcher to NHL player ids on the team's roster; matches nobody when the roster fails. */
  async function readRosterMatcher(triCode) {
    try {
      const roster = await rosterService.getRoster(
        triCode,
        seasons.getCurrentSeasonId(),
      );
      return buildRosterMatcher(roster.players ?? []);
    } catch (error) {
      console.warn(
        `Roster ${triCode} unavailable for injuries:`,
        error.message,
      );
      return buildRosterMatcher([]);
    }
  }

  async function readManualRows(triCode) {
    try {
      return await withTransaction((client) =>
        repository.listManualInjuries(client, triCode),
      );
    } catch (error) {
      console.warn('Manual injuries unavailable:', error.message);
      return [];
    }
  }

  return {
    /** `{ updatedAt, source, players }` for one NHL team. */
    async getTeamInjuries(triCode) {
      const code = normalizeTriCode(triCode);
      const today = EASTERN_DATE.format(new Date(now()));
      const [manualRows, espnResult, matchPlayerId] = await Promise.all([
        readManualRows(code),
        getEspnPayload().then(
          (payload) => ({ payload }),
          (error) => ({ error }),
        ),
        readRosterMatcher(code),
      ]);
      const manualPlayers = listActiveManualRows(manualRows, today).map(
        mapManualInjury,
      );

      if (espnResult.payload) {
        const espnPlayers = listEspnTeamEntries(espnResult.payload, code).map(
          (entry) => mapEspnInjury(entry, matchPlayerId),
        );
        const feedTime = Date.parse(espnResult.payload.timestamp ?? '');
        return {
          updatedAt: new Date(
            Number.isNaN(feedTime) ? now() : feedTime,
          ).toISOString(),
          source: 'espn',
          players: mergeInjuries(espnPlayers, manualPlayers),
        };
      }

      console.error('ESPN injuries unavailable:', espnResult.error.message);
      if (manualPlayers.length === 0) {
        throw createError(
          503,
          'Injury data is unavailable right now: ESPN could not be reached.',
        );
      }
      const latestManualMs = Math.max(
        ...manualPlayers.map((player) => Date.parse(player.lastUpdated)),
      );
      return {
        updatedAt: new Date(latestManualMs).toISOString(),
        source: 'manual',
        players: manualPlayers,
      };
    },

    /** Every manual entry, or one team's (for the CLI). */
    listManualInjuries(triCode = null) {
      const code = triCode ? normalizeTriCode(triCode) : null;
      return withTransaction((client) =>
        repository.listManualInjuries(client, code),
      );
    },

    /**
     * Adds or replaces a manual entry. `status` is one of STATUSES;
     * `expectedReturn` is YYYY-MM-DD or null. The NHL player id is looked up
     * on the team's roster by name when not given.
     */
    async saveManualInjury({
      triCode,
      name,
      playerId = null,
      position = null,
      status,
      detail = null,
      expectedReturn = null,
    }) {
      const code = normalizeTriCode(triCode);
      const nameKey = toNameKey(name);
      if (!nameKey) throw createError(400, 'A player name is required.');
      if (!STATUSES.includes(status)) {
        throw createError(
          400,
          `Status must be one of: ${STATUSES.join(', ')}.`,
        );
      }
      if (expectedReturn !== null && !ISO_DATE.test(expectedReturn)) {
        throw createError(400, 'The expected return must be YYYY-MM-DD.');
      }
      const trimmedName = String(name).trim();
      const spaceAt = trimmedName.indexOf(' ');
      const resolvedPlayerId =
        playerId ??
        (await readRosterMatcher(code))({
          name: trimmedName,
          firstName: spaceAt > 0 ? trimmedName.slice(0, spaceAt) : null,
          lastName: spaceAt > 0 ? trimmedName.slice(spaceAt + 1) : null,
        }) ??
        null;
      await withTransaction((client) =>
        repository.saveManualInjury(client, {
          triCode: code,
          nameKey,
          name: String(name).trim(),
          playerId: resolvedPlayerId,
          position,
          status,
          detail,
          expectedReturn,
        }),
      );
      return {
        triCode: code,
        name: String(name).trim(),
        playerId: resolvedPlayerId,
      };
    },

    /** Removes a manual entry; true when there was one. */
    removeManualInjury({ triCode, name }) {
      const code = normalizeTriCode(triCode);
      return withTransaction((client) =>
        repository.deleteManualInjury(client, {
          triCode: code,
          nameKey: toNameKey(name),
        }),
      );
    },
  };
}

module.exports = { createInjuryService };
