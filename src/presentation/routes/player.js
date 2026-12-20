const express = require('express');
const {
  validateSeason,
} = require('#presentation/middleware/validateSeason.js');
const {
  validateLeague,
  pickLeagueService,
  nhlOnly,
} = require('#presentation/middleware/validateLeague.js');

/**
 * Player endpoints, all season-capable:
 *   GET /player/skater/statLeaders/:statIndicator
 *   GET /player/goalie/statLeaders/:statIndicator
 *   GET /player/skater/summary?teamId=
 *   GET /player/skater/corsi?teamId=
 *   GET /player/skater/faceoffs?teamId=
 *   GET /player/goalie/summary?teamId=
 *   GET /player/stats/version   -> { version }, changes when stored stats do
 * All but corsi and faceoffs also serve `league=ahl|pwhl` (HockeyTech team ids).
 */
function createPlayerRouter({
  playerStatsService,
  statLeaderService,
  hockeytechReadServices,
}) {
  const router = express.Router();
  router.use(validateSeason, validateLeague);

  /**
   * @openapi
   * /player/skater/statLeaders/{statIndicator}:
   *   get:
   *     tags: [Players]
   *     summary: Skater leaders in one stat category.
   *     parameters:
   *       - name: statIndicator
   *         in: path
   *         required: true
   *         description: Stat category, such as goals, points, wins or savePctg.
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
   *               type: array
   *               items:
   *                 $ref: '#/components/schemas/StatLeader'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/skater/statLeaders/:statIndicator', async (req, res, next) => {
    try {
      res.send(
        req.league !== 'nhl'
          ? await hockeytechReadServices[req.league].getLeaders(
              'skater',
              req.params.statIndicator,
              req.seasonId,
            )
          : await statLeaderService.getSkaterLeaders(
              req.params.statIndicator,
              req.seasonId,
            ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /player/goalie/statLeaders/{statIndicator}:
   *   get:
   *     tags: [Players]
   *     summary: Goalie leaders in one stat category.
   *     parameters:
   *       - name: statIndicator
   *         in: path
   *         required: true
   *         description: Stat category, such as goals, points, wins or savePctg.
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
   *               type: array
   *               items:
   *                 $ref: '#/components/schemas/StatLeader'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/goalie/statLeaders/:statIndicator', async (req, res, next) => {
    try {
      res.send(
        req.league !== 'nhl'
          ? await hockeytechReadServices[req.league].getLeaders(
              'goalie',
              req.params.statIndicator,
              req.seasonId,
            )
          : await statLeaderService.getGoalieLeaders(
              req.params.statIndicator,
              req.seasonId,
            ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /player/skater/summary:
   *   get:
   *     tags: [Players]
   *     summary: Skater season totals.
   *     parameters:
   *       - $ref: '#/components/parameters/teamIdFilter'
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/league'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               type: array
   *               items:
   *                 $ref: '#/components/schemas/SkaterSummary'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/skater/summary', async (req, res, next) => {
    try {
      const service = pickLeagueService(
        req,
        playerStatsService,
        hockeytechReadServices,
      );
      res.send(await service.getSkaterSummary(req.query.teamId, req.seasonId));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /player/skater/corsi:
   *   get:
   *     tags: [Players]
   *     summary: Skater SAT (Corsi) percentages.
   *     parameters:
   *       - $ref: '#/components/parameters/teamIdFilter'
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/nhlOnlyLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/SkaterCorsiResponse'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/skater/corsi', nhlOnly, async (req, res, next) => {
    try {
      res.send(
        await playerStatsService.getSkaterCorsi(req.query.teamId, req.seasonId),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /player/skater/faceoffs:
   *   get:
   *     tags: [Players]
   *     summary: Skater faceoffs by zone.
   *     parameters:
   *       - $ref: '#/components/parameters/teamIdFilter'
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/nhlOnlyLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/SkaterFaceoffsResponse'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/skater/faceoffs', nhlOnly, async (req, res, next) => {
    try {
      res.send(
        await playerStatsService.getSkaterFaceoffs(
          req.query.teamId,
          req.seasonId,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /player/goalie/summary:
   *   get:
   *     tags: [Players]
   *     summary: Goalie season totals.
   *     parameters:
   *       - $ref: '#/components/parameters/teamIdFilter'
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/league'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               type: array
   *               items:
   *                 $ref: '#/components/schemas/GoalieSummary'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/goalie/summary', async (req, res, next) => {
    try {
      const service = pickLeagueService(
        req,
        playerStatsService,
        hockeytechReadServices,
      );
      res.send(await service.getGoalieSummary(req.query.teamId, req.seasonId));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /player/stats/version:
   *   get:
   *     tags: [Players]
   *     summary: The stored stats version; it changes when stored stats do.
   *     parameters:
   *       - $ref: '#/components/parameters/league'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/StatsVersion'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/stats/version', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      const service = pickLeagueService(
        req,
        playerStatsService,
        hockeytechReadServices,
      );
      res.send(await service.getStatsVersion());
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createPlayerRouter };
