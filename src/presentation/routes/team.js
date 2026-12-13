const express = require('express');
const {
  validateSeason,
} = require('#presentation/middleware/validateSeason.js');
const {
  validateLeague,
  pickLeagueService,
  nhlOnly,
} = require('#presentation/middleware/validateLeague.js');
const {
  dispatchRateLimiter: defaultDispatchRateLimiter,
} = require('#presentation/middleware/rateLimiter.js');
const { assertBearerSecret } = require('#platform/bearerSecret.js');

/**
 * Team endpoints, all season-capable; all but lines also serve `league=ahl|pwhl`
 * (tri-codes and HockeyTech team ids of that league):
 *   GET /team/roster/:triCode?season=    normalized RosterContract
 *   GET /team/lines/:triCode?season=     forward lines / D pairs / starter from the latest shift chart
 *   GET /team/schedule/:triCode?season=  `{ games }` sorted by date
 *   GET /team/prospects/:triCode         NHL only; the weekly prospects copy
 *   GET /team/injuries/:triCode          NHL only; ESPN injuries plus manual entries
 *   GET /team/young-core-recent/:triCode?season=
 *                                        NHL only; last-10 totals of roster
 *                                        players 25 and under
 *   POST /team/prospects/dispatch        Bearer CRON_SECRET; the notifier's
 *                                        weekly refresh call
 *   GET /team/:teamId??season=           raw team summary stats
 *
 * The schedule endpoint is served by the schedule slice (it owns schedule
 * mapping and persistence); this router just composes the two services.
 */
function createTeamRouter({
  teamService,
  rosterService,
  scheduleService,
  lineService,
  prospectService,
  injuryService,
  youngCoreService,
  hockeytechReadServices,
  dispatchRateLimiter = defaultDispatchRateLimiter,
}) {
  const router = express.Router();
  router.use(validateSeason, validateLeague);

  router.get('/roster/:triCode', async (req, res, next) => {
    try {
      const service = pickLeagueService(
        req,
        rosterService,
        hockeytechReadServices,
      );
      res.send(await service.getRoster(req.params.triCode, req.seasonId));
    } catch (error) {
      next(error);
    }
  });

  router.get('/lines/:triCode', nhlOnly, async (req, res, next) => {
    try {
      res.send(await lineService.getLines(req.params.triCode, req.seasonId));
    } catch (error) {
      next(error);
    }
  });

  router.get('/schedule/:triCode', async (req, res, next) => {
    try {
      const service = pickLeagueService(
        req,
        scheduleService,
        hockeytechReadServices,
      );
      res.send(await service.getTeamSchedule(req.params.triCode, req.seasonId));
    } catch (error) {
      next(error);
    }
  });

  router.get('/injuries/:triCode', nhlOnly, async (req, res, next) => {
    try {
      res.send(await injuryService.getTeamInjuries(req.params.triCode));
    } catch (error) {
      next(error);
    }
  });

  router.get('/young-core-recent/:triCode', nhlOnly, async (req, res, next) => {
    try {
      res.send(
        await youngCoreService.getYoungCoreRecent(
          req.params.triCode,
          req.seasonId,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  router.get('/prospects/:triCode', nhlOnly, async (req, res, next) => {
    try {
      res.send(await prospectService.getTeamProspects(req.params.triCode));
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/prospects/dispatch',
    dispatchRateLimiter,
    async (req, res, next) => {
      try {
        assertBearerSecret(req.get('authorization'), process.env.CRON_SECRET);
        res.send(await prospectService.refreshDueTeams());
      } catch (error) {
        next(error);
      }
    },
  );

  router.get('/:teamId?', async (req, res, next) => {
    try {
      const service = pickLeagueService(
        req,
        teamService,
        hockeytechReadServices,
      );
      res.send(await service.getTeamSummary(req.params.teamId, req.seasonId));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createTeamRouter };
