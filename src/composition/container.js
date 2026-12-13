const cache = require('#platform/cacheManager.js');
const nhlApi = require('#platform/nhlApiClient.js');
const espnApi = require('#platform/espnApiClient.js');
const { createHockeytechClient } = require('#platform/ahlApiClient.js');
const seasons = require('#platform/seasonHelper.js');
const { runServiceTask } = require('#platform/runServiceTask.js');
const { runAIPythonScript } = require('#platform/aiRunner.js');
const { withTransaction } = require('#platform/pool.js');
const googleAuth = require('#platform/googleAuthClient.js');
const discordAuth = require('#platform/discordAuthClient.js');
const emailCrypto = require('#platform/emailCrypto.js');
const sessionJwt = require('#platform/sessionJwt.js');

const {
  createScheduleService,
} = require('#slices/schedule/scheduleService.js');
const {
  createStandingsService,
} = require('#slices/standings/standingsService.js');
const { createTeamService } = require('#slices/teams/teamService.js');
const { createRosterService } = require('#slices/rosters/rosterService.js');
const { createLineService } = require('#slices/lines/lineService.js');
const {
  createPlayerStatsService,
} = require('#slices/players/playerStatsService.js');
const {
  createStatLeaderService,
} = require('#slices/statLeaders/statLeaderService.js');
const {
  createAiSummaryService,
} = require('#slices/aiSummaries/aiSummaryService.js');
const { createAuthService } = require('#slices/auth/authService.js');
const {
  createBoardGameStreakService,
} = require('#slices/boardGameStreak/boardGameStreakService.js');
const {
  createAfterActionReportService,
} = require('#slices/afterActionReports/afterActionReportService.js');
const {
  createWeeklyPlayerReportService,
} = require('#slices/weeklyPlayerReports/weeklyPlayerReportService.js');
const {
  createPushNotificationService,
} = require('#slices/pushNotifications/pushNotificationService.js');
const { createRivalryService } = require('#slices/rivalries/rivalryService.js');
const { HOCKEYTECH_LEAGUES } = require('#slices/ahl/hockeytechLeagues.js');
const { createAhlService } = require('#slices/ahl/ahlService.js');
const { createAhlReadService } = require('#slices/ahl/ahlReadService.js');
const {
  createPlayoffOddsService,
} = require('#slices/playoffOdds/playoffOddsService.js');
const { createInjuryService } = require('#slices/injuries/injuryService.js');
const {
  createYoungCoreService,
} = require('#slices/youngCore/youngCoreService.js');
const {
  createProspectService,
} = require('#slices/prospects/prospectService.js');
const {
  fetchScoreboardGames,
} = require('#slices/pushNotifications/activeGames.js');
const {
  createRinkQuestProfileService,
} = require('#slices/rinkQuestProfiles/rinkQuestProfileService.js');

/**
 * Composition root: the one place that knows which concrete platform adapters
 * (HTTP clients, cache, clock/season helpers) each slice service runs on. Nothing
 * below this file reaches for a dependency it was not handed; routers receive
 * finished services and hold no domain logic of their own.
 *
 * Overrides exist for tests: pass a fake `cache`, `nhlApi` or `hockeytechApis` (feed clients keyed by league) to build the whole
 * graph against stubs without touching module state.
 *
 * @param {Partial<{ cache: any, nhlApi: any, hockeytechApis: Record<string, any>, seasons: any, runServiceTask: any, runAIPythonScript: any }>} [overrides]
 */
function createContainer(overrides = {}) {
  const { hockeytechApis: hockeytechApiOverrides, ...platformOverrides } =
    overrides;
  const platform = {
    cache,
    nhlApi,
    espnApi,
    seasons,
    runServiceTask,
    runAIPythonScript,
    withTransaction,
    googleAuth,
    discordAuth,
    emailCrypto,
    sessionJwt,
    ...platformOverrides,
  };

  const playerStatsService = createPlayerStatsService(platform);
  const scheduleService = createScheduleService({
    ...platform,
    playerStatsService,
  });
  const standingsService = createStandingsService(platform);
  const playoffOddsService = createPlayoffOddsService({
    ...platform,
    standingsService,
    scheduleService,
    fetchScoreboardGames,
  });
  const teamService = createTeamService({ ...platform, playerStatsService });
  const rosterService = createRosterService(platform);
  const prospectService = createProspectService({
    ...platform,
    standingsService,
    rosterService,
  });
  const injuryService = createInjuryService({ ...platform, rosterService });
  const youngCoreService = createYoungCoreService({
    ...platform,
    rosterService,
    standingsService,
  });
  const lineService = createLineService({ ...platform, scheduleService });
  const statLeaderService = createStatLeaderService({
    ...platform,
    playerStatsService,
  });
  const aiSummaryService = createAiSummaryService(platform);
  const authService = createAuthService(platform);
  const boardGameStreakService = createBoardGameStreakService(platform);
  const hockeytechServices = {};
  const hockeytechReadServices = {};
  for (const league of Object.values(HOCKEYTECH_LEAGUES)) {
    const ahlApi =
      hockeytechApiOverrides?.[league.league] ??
      createHockeytechClient({
        league,
        clientCode:
          process.env[league.clientCodeEnv] || league.defaultClientCode,
        key: process.env[league.keyEnv],
      });
    hockeytechServices[league.league] = createAhlService({
      ...platform,
      ahlApi,
      league,
    });
    hockeytechReadServices[league.league] = createAhlReadService({
      ahlService: hockeytechServices[league.league],
      league,
    });
  }
  const ahlService = hockeytechServices.ahl;
  const ahlReadService = hockeytechReadServices.ahl;
  const afterActionReportService = createAfterActionReportService({
    ...platform,
    scheduleService,
    ahlReadService,
  });
  const weeklyPlayerReportService = createWeeklyPlayerReportService({
    ...platform,
    scheduleService,
    ahlReadService,
  });
  const pushNotificationService = createPushNotificationService({
    ...platform,
    scheduleService,
    afterActionReportService,
    weeklyPlayerReportService,
  });
  const rivalryService = createRivalryService(platform);
  const rinkQuestProfileService = createRinkQuestProfileService({
    ...platform,
    rosterService,
  });

  return {
    ...platform,
    scheduleService,
    standingsService,
    playoffOddsService,
    prospectService,
    injuryService,
    youngCoreService,
    teamService,
    rosterService,
    lineService,
    playerStatsService,
    statLeaderService,
    aiSummaryService,
    authService,
    boardGameStreakService,
    afterActionReportService,
    weeklyPlayerReportService,
    pushNotificationService,
    rivalryService,
    rinkQuestProfileService,
    hockeytechServices,
    hockeytechReadServices,
    ahlService,
    ahlReadService,
  };
}

module.exports = { createContainer };
