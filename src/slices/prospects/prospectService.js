const createError = require('http-errors');
const defaultRepository = require('#slices/prospects/prospectRepository.js');
const {
  mapTeamProspects,
  listProspectIds,
  listDraftYears,
} = require('#slices/prospects/mappers/prospectMapper.js');
const {
  SCORE_MODEL,
  buildScoreModel,
  scoreBenchmark,
} = require('#slices/prospects/prospectScore.js');

/** A stored copy younger than this is not refreshed again. */
const REFRESH_AFTER_MS = 6 * 24 * 60 * 60 * 1000;
/**
 * Teams refreshed per dispatch call, to stay inside the notifier's 50 s
 * timeout. A team is about 70-90 landings with the draft records' picks.
 */
const TEAMS_PER_CALL = 4;
/** The pool's draft years: the latest draft and this many before it. */
const DRAFT_YEARS_BACK = 7;
/**
 * Draft records name the drafting team as it was then. Arizona's picks
 * belong to Utah now.
 */
const DRAFT_TEAM_ALIASES = { ARI: 'UTA' };
/** Landing lookups in flight at once for one team. */
const LANDING_CONCURRENCY = 6;
const TRI_CODE_PATTERN = /^[A-Z]{3}$/;
/** The scoring reference tables are read at most this often per process. */
const REFERENCE_CACHE_MS = 5 * 60 * 1000;
const BENCHMARK_TARGETS = ['good', 'great', 'exceptional'];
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

/** Stored reference rows in the shape `mapTeamProspects` takes. */
function toScoringReference(rows) {
  return {
    factors: Object.fromEntries(rows.factors.map((row) => [row.league, row])),
    conferences: Object.fromEntries(
      rows.conferences.map((row) => [row.school, row.conference]),
    ),
    model: buildScoreModel(rows.settings),
  };
}

function requireText(value, what) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw createError(400, `${what} is required.`);
  return text;
}

function requireNumber(value, what) {
  const number = Number(value);
  if (value === '' || value == null || !Number.isFinite(number)) {
    throw createError(400, `${what} must be a number.`);
  }
  return number;
}

/** The most recent NHL draft: this year's from July on, else last year's. */
function findLatestDraftYear(todayMs) {
  const today = new Date(todayMs);
  return today.getUTCMonth() >= 6
    ? today.getUTCFullYear()
    : today.getUTCFullYear() - 1;
}

/** Player ids a team drafted, from stored records.nhl.com draft payloads. */
function listDraftedIds(draftRecordRows, triCode) {
  return draftRecordRows.flatMap((row) =>
    (row.payload?.data ?? [])
      .filter(
        (pick) =>
          pick.playerId &&
          (DRAFT_TEAM_ALIASES[pick.triCode] ?? pick.triCode) === triCode,
      )
      .map((pick) => pick.playerId),
  );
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
 *   rosterService?: { getRoster: (triCode: string, seasonId: string) => Promise<{ players?: { id: number }[] }> },
 *   withTransaction: (callback: (client: any) => Promise<any>) => Promise<any>,
 *   repository?: typeof defaultRepository,
 *   now?: () => number,
 * }} deps
 */
function createProspectService({
  nhlApi,
  seasons,
  standingsService,
  rosterService = null,
  withTransaction,
  repository = defaultRepository,
  now = Date.now,
}) {
  let referenceCache = null;

  /**
   * The scoring reference (league factors, NCAA conferences, score
   * settings), read from the database at most every REFERENCE_CACHE_MS.
   */
  async function loadReference(client) {
    if (
      referenceCache &&
      now() - referenceCache.loadedAt < REFERENCE_CACHE_MS
    ) {
      return referenceCache.reference;
    }
    const rows = await repository.readScoringReference(client);
    const reference = toScoringReference(rows);
    referenceCache = { loadedAt: now(), reference };
    return reference;
  }

  /** Runs a reference write and drops this process's cached copy. */
  async function writeReference(callback) {
    const result = await withTransaction(callback);
    referenceCache = null;
    return result;
  }

  /**
   * The team's NHL roster now, as a Set of player ids, from the shared
   * roster cache (24 h). Null when there is no roster service or it fails;
   * the mapper then goes by the current club.
   */
  async function readNhlRosterIds(triCode) {
    if (!rosterService) return null;
    try {
      const roster = await rosterService.getRoster(
        triCode,
        seasons.getCurrentSeasonId(),
      );
      return new Set((roster.players ?? []).map((player) => player.id));
    } catch (error) {
      console.warn(
        `Roster ${triCode} unavailable for prospects:`,
        error.message,
      );
      return null;
    }
  }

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
   * Fetches and stores one team. The pool (API-TEAMCARD-09) is NHL's
   * prospects list, the team's picks in the stored draft records, and
   * players last seen held by the team; every one is looked up by its
   * player landing.
   *
   * - A listed prospect's landing that fails is taken from the previous
   *   copy; with no previous copy the team fails and keeps nothing new, so
   *   a half-fetched team never replaces a good one. NHL's 404 for a landing
   *   leaves the player out (fields map to null).
   * - Any other candidate is kept only while its landing's
   *   `currentTeamAbbrev` is this team. One held by another team is
   *   recorded in `prospect_rights` for that team's next refresh. A failed
   *   lookup uses the previous copy, else skips the player this time.
   */
  async function refreshTeam(triCode) {
    const prospects = await fetchProspectsList(triCode);
    const [previous, draftRecordRows, heldIds] = await withTransaction(
      async (client) => [
        await repository.readTeamProspects(client, triCode),
        await repository.readDraftRecords(client),
        await repository.listRightsHeldBy(client, triCode),
      ],
    );
    const previousLandings = previous?.landings ?? {};
    const listedIds = new Set(listProspectIds(prospects).map(Number));
    const candidateIds = [
      ...new Set([
        ...listedIds,
        ...listDraftedIds(draftRecordRows, triCode).map(Number),
        ...heldIds.map(Number),
      ]),
    ];
    const landingEntries = await mapWithConcurrency(
      candidateIds,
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
          if (!listedIds.has(playerId)) return [playerId, null];
          throw error;
        }
      },
    );
    const rights = [];
    const kept = landingEntries.filter(([playerId, landing]) => {
      if (!landing) return false;
      if (listedIds.has(playerId)) return true;
      const holder = landing.currentTeamAbbrev ?? null;
      if (holder && holder !== triCode) {
        rights.push({ playerId, triCode: holder });
      }
      return holder === triCode;
    });
    const landings = Object.fromEntries(kept);
    await withTransaction(async (client) => {
      await repository.saveTeamProspects(client, {
        triCode,
        fetchedAt: new Date(now()).toISOString(),
        prospects,
        landings,
      });
      await repository.saveRights(client, rights);
    });
    await storeMissingDraftYears(landings);
  }

  /**
   * Fetches the records.nhl.com draft records (every pick, with player
   * ids) of the pool's draft years: a year not stored yet, or stored more
   * than REFRESH_AFTER_MS ago. One call per year. A failure keeps the stored
   * copy (or none) and is logged.
   */
  async function storeDraftRecords() {
    const latest = findLatestDraftYear(now());
    const years = Array.from(
      { length: DRAFT_YEARS_BACK + 1 },
      (_, index) => latest - DRAFT_YEARS_BACK + index,
    );
    const stored = await withTransaction((client) =>
      repository.readDraftRecords(client),
    );
    const fresh = new Set(
      stored
        .filter(
          (row) =>
            now() - new Date(row.fetched_at).getTime() < REFRESH_AFTER_MS,
        )
        .map((row) => row.draft_year),
    );
    for (const draftYear of years.filter((year) => !fresh.has(year))) {
      try {
        const response = await nhlApi.axiosNhlRecords.get('/draft', {
          params: { cayenneExp: `draftYear=${draftYear}` },
        });
        await withTransaction((client) =>
          repository.saveDraftRecords(client, {
            draftYear,
            fetchedAt: new Date(now()).toISOString(),
            payload: response.data ?? {},
          }),
        );
      } catch (error) {
        console.error(`Draft records ${draftYear} failed:`, error.message);
      }
    }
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
    /**
     * `{ updatedAt, prospects, youngPlayers }` from the stored copy. The only
     * other read is the team's NHL roster, through the shared roster cache.
     */
    async getTeamProspects(triCode) {
      const code = String(triCode).toUpperCase();
      if (!TRI_CODE_PATTERN.test(code)) {
        throw createError(400, 'Invalid team tri-code.');
      }
      const nhlRosterIds = await readNhlRosterIds(code);
      return withTransaction(async (client) => {
        const row = await repository.readTeamProspects(client, code);
        const draftRows = await repository.readDraftYears(
          client,
          listDraftYears(row?.landings),
        );
        const reference = await loadReference(client);
        return mapTeamProspects(
          row,
          Object.fromEntries(
            draftRows.map((draftRow) => [
              draftRow.draft_year,
              draftRow.payload,
            ]),
          ),
          { reference, nhlRosterIds },
        );
      });
    },

    /** Every reference row, for `pnpm prospects:reference list`. */
    listReference() {
      return withTransaction((client) =>
        repository.readScoringReference(client),
      );
    },

    /** Adds or replaces a league's (or NCAA conference's) NHLe factor. */
    async setLeagueFactor({
      league,
      factor,
      source,
      verified = false,
      notes = null,
    }) {
      const row = {
        league: requireText(league, 'League'),
        factor: requireNumber(factor, 'Factor'),
        source: requireText(source, 'A source'),
        verified: Boolean(verified),
        notes: notes ?? null,
      };
      if (!(row.factor > 0 && row.factor <= 1)) {
        throw createError(400, 'Factor must be above 0 and at most 1.');
      }
      await writeReference((client) =>
        repository.saveLeagueFactor(client, row),
      );
      return row;
    },

    /** Sets an NCAA school's conference (school as NHL's teamName). */
    async setConference({ school, conference }) {
      const row = {
        school: requireText(school, 'School'),
        conference: requireText(conference, 'Conference'),
      };
      await writeReference((client) => repository.saveConference(client, row));
      return row;
    },

    /** Sets one score parameter; the name must be one of SCORE_MODEL's. */
    async setScoreSetting({ name, value, notes = null }) {
      if (!Object.hasOwn(SCORE_MODEL, name)) {
        throw createError(
          400,
          `Unknown setting ${name}. Known: ${Object.keys(SCORE_MODEL).join(', ')}.`,
        );
      }
      const row = { name, value: requireNumber(value, 'Value'), notes };
      await writeReference((client) =>
        repository.saveScoreSetting(client, row),
      );
      return row;
    },

    /** Adds or replaces a sense-check benchmark. */
    async setBenchmark({ name, league, pointsPerGame, target, notes = null }) {
      const row = {
        name: requireText(name, 'Name'),
        league: requireText(league, 'League'),
        pointsPerGame: requireNumber(pointsPerGame, 'Points per game'),
        target,
        notes,
      };
      if (!(row.pointsPerGame > 0)) {
        throw createError(400, 'Points per game must be above 0.');
      }
      if (!BENCHMARK_TARGETS.includes(target)) {
        throw createError(
          400,
          `Target must be ${BENCHMARK_TARGETS.join(', ')}.`,
        );
      }
      await writeReference((client) => repository.saveBenchmark(client, row));
      return row;
    },

    /**
     * Removes a reference row: `kind` is factor, conference, setting (back
     * to the code default) or benchmark. True when one was removed.
     */
    async removeReference(kind, key) {
      if (!['factor', 'conference', 'setting', 'benchmark'].includes(kind)) {
        throw createError(400, `Unknown kind ${kind}.`);
      }
      return writeReference((client) =>
        repository.removeReferenceRow(client, kind, requireText(key, 'Key')),
      );
    },

    /**
     * Scores every stored benchmark with the stored factors and settings:
     * `[{ name, league, pointsPerGame, target, score, band, meetsTarget }]`.
     */
    async checkBenchmarks() {
      const rows = await withTransaction((client) =>
        repository.readScoringReference(client),
      );
      const { factors, model } = toScoringReference(rows);
      return rows.benchmarks.map((benchmark) => {
        const pointsPerGame = benchmark.points_per_game;
        return {
          name: benchmark.name,
          league: benchmark.league,
          pointsPerGame,
          target: benchmark.target,
          ...scoreBenchmark(
            {
              league: benchmark.league,
              pointsPerGame,
              target: benchmark.target,
            },
            { factors, model },
          ),
        };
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
      if (dueTeams.length > 0) await storeDraftRecords();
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
  REFERENCE_CACHE_MS,
  toScoringReference,
  DRAFT_YEARS_BACK,
};
