const createError = require('http-errors');
const defaultRepository = require('#slices/prospects/prospectRepository.js');
const {
  mapTeamProspects,
  listProspectIds,
  listDraftYears,
} = require('#slices/prospects/mappers/prospectMapper.js');

/** A stored copy younger than this is not refreshed again. */
const REFRESH_AFTER_MS = 6 * 24 * 60 * 60 * 1000;
/** Teams refreshed per dispatch call, to stay inside the notifier's 50 s timeout. */
const TEAMS_PER_CALL = 8;
/** Landing lookups in flight at once for one team. */
const LANDING_CONCURRENCY = 6;
const TRI_CODE_PATTERN = /^[A-Z]{3}$/;
const EMPTY_PROSPECTS = { forwards: [], defensemen: [], goalies: [] };

/** Runs `worker` over `items`, at most `limit` at a time, keeping input order. */
async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function runNext() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, runNext),
  );
  return results;
}

function isNotFound(error) {
  return error?.response?.status === 404;
}

/**
 * Team prospects (API-TEAMCARD-02): the notifier's weekly calls copy each
 * NHL team's prospects list and every prospect's player landing from the
 * unofficial NHL web API into `team_prospects`; requests only read that copy
 * and map it. NHL is never called on a user request.
 *
 * @param {{
 *   nhlApi: { axiosNhl: { get: (path: string) => Promise<{ data: any }> } },
 *   seasons: typeof import('#platform/seasonHelper.js'),
 *   standingsService: { getStandings: (seasonId: string) => Promise<{ standings: { teamId: string }[] }> },
 *   withTransaction: (callback: (client: any) => Promise<any>) => Promise<any>,
 *   repository?: typeof defaultRepository,
 *   now?: () => number,
 * }} deps
 */
function createProspectService({
  nhlApi,
  seasons,
  standingsService,
  withTransaction,
  repository = defaultRepository,
  now = Date.now,
}) {
  function readStored(triCode) {
    return withTransaction((client) =>
      repository.readTeamProspects(client, triCode),
    );
  }

  /** The current NHL tri-codes, from the cached standings. */
  async function listNhlTeams() {
    const { standings } = await standingsService.getStandings(
      seasons.getCurrentSeasonId(),
    );
    return standings.map((team) => String(team.teamId));
  }

  /**
   * A team's raw prospects list. A 404 means NHL has no list for the team,
   * stored as an empty one so the route answers with no prospects.
   */
  async function fetchProspectsList(triCode) {
    try {
      const response = await nhlApi.axiosNhl.get(`/prospects/${triCode}`);
      return response.data ?? EMPTY_PROSPECTS;
    } catch (error) {
      if (isNotFound(error)) return EMPTY_PROSPECTS;
      throw error;
    }
  }

  /**
   * Fetches and stores one team. A landing that fails is taken from the
   * previous copy; with no previous copy the team fails and keeps nothing
   * new, so a half-fetched team never replaces a good one. A landing NHL
   * answers 404 for is left out (its fields map to null).
   */
  async function refreshTeam(triCode) {
    const prospects = await fetchProspectsList(triCode);
    const previous = await readStored(triCode);
    const previousLandings = previous?.landings ?? {};
    const landingEntries = await mapWithConcurrency(
      listProspectIds(prospects),
      LANDING_CONCURRENCY,
      async (playerId) => {
        try {
          const response = await nhlApi.axiosNhl.get(
            `/player/${playerId}/landing`,
          );
          return [playerId, response.data];
        } catch (error) {
          if (isNotFound(error)) return [playerId, null];
          if (previousLandings[playerId]) {
            return [playerId, previousLandings[playerId]];
          }
          throw error;
        }
      },
    );
    const landings = Object.fromEntries(
      landingEntries.filter(([, landing]) => landing),
    );
    await withTransaction((client) =>
      repository.saveTeamProspects(client, {
        triCode,
        fetchedAt: new Date(now()).toISOString(),
        prospects,
        landings,
      }),
    );
    await storeMissingDraftYears(landings);
  }

  /**
   * Fetches the draft payload of every year the given landings were picked
   * in that is not stored yet (one call per year, once). A draft still
   * under way (`state` not `over`) is fetched again next time. A failure
   * only leaves that year's `draftDate` null until a later call.
   */
  async function storeMissingDraftYears(landings) {
    const draftYears = listDraftYears(landings);
    const stored = await withTransaction((client) =>
      repository.readDraftYears(client, draftYears),
    );
    const settled = new Set(
      stored
        .filter((row) => row.payload?.state === 'over')
        .map((row) => row.draft_year),
    );
    for (const draftYear of draftYears.filter((year) => !settled.has(year))) {
      try {
        const response = await nhlApi.axiosNhl.get(
          `/draft/picks/${draftYear}/1`,
        );
        await withTransaction((client) =>
          repository.saveDraftYear(client, {
            draftYear,
            fetchedAt: new Date(now()).toISOString(),
            payload: response.data ?? {},
          }),
        );
      } catch (error) {
        console.error(`Draft ${draftYear} fetch failed:`, error.message);
      }
    }
  }

  return {
    /** `{ updatedAt, prospects }` from the stored copy; no NHL call. */
    async getTeamProspects(triCode) {
      const code = String(triCode).toUpperCase();
      if (!TRI_CODE_PATTERN.test(code)) {
        throw createError(400, 'Invalid team tri-code.');
      }
      return withTransaction(async (client) => {
        const row = await repository.readTeamProspects(client, code);
        const draftRows = await repository.readDraftYears(
          client,
          listDraftYears(row?.landings),
        );
        return mapTeamProspects(
          row,
          Object.fromEntries(
            draftRows.map((draftRow) => [
              draftRow.draft_year,
              draftRow.payload,
            ]),
          ),
        );
      });
    },

    /**
     * The notifier's call: refreshes up to TEAMS_PER_CALL teams whose copy
     * is missing or older than six days, never-fetched and oldest first.
     * Returns `{ refreshed, failed, remaining }` (tri-codes, and the count
     * still due after this call); a failed team is retried next call.
     */
    async refreshDueTeams() {
      const [teams, fetchTimes] = await Promise.all([
        listNhlTeams(),
        withTransaction((client) => repository.listFetchTimes(client)),
      ]);
      const fetchedAtByTriCode = new Map(
        fetchTimes.map((row) => [
          row.tri_code,
          new Date(row.fetched_at).getTime(),
        ]),
      );
      const dueTeams = teams
        .map((triCode) => ({
          triCode,
          fetchedAtMs: fetchedAtByTriCode.get(triCode) ?? 0,
        }))
        .filter(({ fetchedAtMs }) => now() - fetchedAtMs >= REFRESH_AFTER_MS)
        .sort((a, b) => a.fetchedAtMs - b.fetchedAtMs)
        .map(({ triCode }) => triCode);

      const refreshed = [];
      const failed = [];
      for (const triCode of dueTeams.slice(0, TEAMS_PER_CALL)) {
        try {
          await refreshTeam(triCode);
          refreshed.push(triCode);
        } catch (error) {
          console.error(
            `Prospects refresh failed for ${triCode}:`,
            error.message,
          );
          failed.push(triCode);
        }
      }
      return {
        refreshed,
        failed,
        remaining: dueTeams.length - refreshed.length,
      };
    },
  };
}

module.exports = {
  createProspectService,
  REFRESH_AFTER_MS,
  TEAMS_PER_CALL,
};
