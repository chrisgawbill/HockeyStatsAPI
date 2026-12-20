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

  /**
   * @openapi
   * /team/roster/{triCode}:
   *   get:
   *     tags: [Teams]
   *     summary: A team's roster.
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/league'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/RosterResponse'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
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

  /**
   * @openapi
   * /team/lines/{triCode}:
   *   get:
   *     tags: [Teams]
   *     summary: An NHL team's forward lines, defense pairs and starting goalie.
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/nhlOnlyLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/TeamLines'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/lines/:triCode', nhlOnly, async (req, res, next) => {
    try {
      res.send(await lineService.getLines(req.params.triCode, req.seasonId));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /team/schedule/{triCode}:
   *   get:
   *     tags: [Teams]
   *     summary: A team's season schedule, by date.
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/league'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ScheduleResponse'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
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

  /**
   * @openapi
   * /team/injuries/{triCode}:
   *   get:
   *     tags: [Teams]
   *     summary: An NHL team's injured players.
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
   *       - $ref: '#/components/parameters/nhlOnlyLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/TeamInjuries'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       '503':
   *         $ref: '#/components/responses/ServiceUnavailable'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/injuries/:triCode', nhlOnly, async (req, res, next) => {
    try {
      res.send(await injuryService.getTeamInjuries(req.params.triCode));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /team/young-core-recent/{triCode}:
   *   get:
   *     tags: [Teams]
   *     summary: Last-10 totals of an NHL team's players 25 and under.
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/nhlOnlyLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/YoungCoreRecent'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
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

  /**
   * @openapi
   * /team/prospects/{triCode}:
   *   get:
   *     tags: [Teams]
   *     summary: An NHL team's prospects.
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
   *       - $ref: '#/components/parameters/nhlOnlyLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/TeamProspects'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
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

  /**
   * @openapi
   * /team:
   *   get:
   *     tags: [Teams]
   *     summary: Every team's summary stats for the season.
   *     parameters:
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/league'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/TeamSummaryResponse'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       default:
   *         $ref: '#/components/responses/Error'
   * /team/{teamId}:
   *   get:
   *     tags: [Teams]
   *     summary: One team's summary stats for the season.
   *     parameters:
   *       - name: teamId
   *         in: path
   *         required: true
   *         description: An NHL team id, or a HockeyTech team id with league=ahl|pwhl.
   *         schema:
   *           type: string
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/league'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/TeamSummaryResponse'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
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
