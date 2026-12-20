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
 * GET /standings/?season=&league=
 * Reads the validated season from `req.seasonId` and returns whatever the
 * standings service (or the HockeyTech read service of `league=ahl|pwhl`) produces. No
 * fetching, caching, or mapping lives here.
 *
 * GET  /standings/playoff-odds           the stored nightly odds (NHL only)
 * POST /standings/playoff-odds/dispatch  Bearer CRON_SECRET; the notifier's
 *                                        nightly call -> { ran, reason? }
 */
function createStandingsRouter({
  standingsService,
  playoffOddsService,
  hockeytechReadServices,
  dispatchRateLimiter = defaultDispatchRateLimiter,
}) {
  const router = express.Router();

  /**
   * @openapi
   * /standings/playoff-odds:
   *   get:
   *     tags: [Standings]
   *     summary: The latest nightly NHL playoff odds.
   *     parameters:
   *       - $ref: '#/components/parameters/nhlOnlyLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/PlayoffOdds'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/playoff-odds', nhlOnly, async (req, res, next) => {
    try {
      res.send(await playoffOddsService.getPlayoffOdds());
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/playoff-odds/dispatch',
    dispatchRateLimiter,
    async (req, res, next) => {
      try {
        assertBearerSecret(req.get('authorization'), process.env.CRON_SECRET);
        res.send(await playoffOddsService.runNightlySimulation());
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * @openapi
   * /standings:
   *   get:
   *     tags: [Standings]
   *     summary: League standings.
   *     parameters:
   *       - $ref: '#/components/parameters/season'
   *       - $ref: '#/components/parameters/league'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/StandingsResponse'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/', validateSeason, validateLeague, async (req, res, next) => {
    try {
      const service = pickLeagueService(
        req,
        standingsService,
        hockeytechReadServices,
      );
      res.send(await service.getStandings(req.seasonId));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createStandingsRouter };
