const express = require('express');
const createError = require('http-errors');
const {
  validateSeason,
} = require('#presentation/middleware/validateSeason.js');
const {
  validateLeague,
  pickLeagueService,
  nhlOnly,
} = require('#presentation/middleware/validateLeague.js');
const {
  pollRateLimiter: defaultPollRateLimiter,
} = require('#presentation/middleware/rateLimiter.js');
const { assertBearerSecret } = require('#platform/bearerSecret.js');

/** NHL game ids are ten digits: season start year, game type, game number. */
const GAME_ID_PATTERN = /^\d{10}$/;

/**
 * Schedule endpoints (`league=ahl|pwhl` where noted, else NHL-only: 404):
 *   GET /schedule/?season=          season schedule as `{ games }` (AHL, PWHL too)
 *   GET /schedule/landing/:gameID   raw gamecenter landing payload
 *   GET /schedule/playbyplay/:gameID  shots and goals as a PlayByPlayContract
 *   GET /schedule/:gameID           raw gamecenter boxscore payload (AHL, PWHL:
 *                                   the boxscore fields the web app reads)
 *   POST /schedule/poll             Bearer CRON_SECRET; league-wide live poll
 *                                   -> { polled, live, final, failed }
 */
function createScheduleRouter({
  scheduleService,
  hockeytechReadServices,
  pollRateLimiter = defaultPollRateLimiter,
}) {
  const router = express.Router();

  router.post('/poll', pollRateLimiter, async (req, res, next) => {
    try {
      assertBearerSecret(req.get('authorization'), process.env.CRON_SECRET);
      res.send(await scheduleService.pollGames());
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /schedule:
   *   get:
   *     tags: [Schedule]
   *     summary: The season schedule.
   *     parameters:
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
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/', validateSeason, validateLeague, async (req, res, next) => {
    try {
      const service = pickLeagueService(
        req,
        scheduleService,
        hockeytechReadServices,
      );
      res.send(await service.getSeasonSchedule(req.seasonId));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /schedule/landing/{gameID}:
   *   get:
   *     tags: [Schedule]
   *     summary: An NHL game's gamecenter landing payload.
   *     parameters:
   *       - $ref: '#/components/parameters/gameId'
   *       - $ref: '#/components/parameters/nhlOnlyLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/GameLanding'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/landing/:gameID', nhlOnly, async (req, res, next) => {
    try {
      res.send(await scheduleService.getGameLanding(req.params.gameID));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /schedule/playbyplay/{gameID}:
   *   get:
   *     tags: [Schedule]
   *     summary: An NHL game's shots and goals.
   *     parameters:
   *       - $ref: '#/components/parameters/gameId'
   *       - $ref: '#/components/parameters/nhlOnlyLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/GamePlayByPlay'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/playbyplay/:gameID', nhlOnly, async (req, res, next) => {
    if (!GAME_ID_PATTERN.test(req.params.gameID)) {
      return next(createError(404, 'Unknown game.'));
    }
    try {
      res.send(await scheduleService.getGamePlayByPlay(req.params.gameID));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /schedule/{gameID}:
   *   get:
   *     tags: [Schedule]
   *     summary: A game's boxscore.
   *     parameters:
   *       - $ref: '#/components/parameters/gameId'
   *       - $ref: '#/components/parameters/league'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/GameBoxscore'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/:gameID', validateLeague, async (req, res, next) => {
    try {
      const service = pickLeagueService(
        req,
        scheduleService,
        hockeytechReadServices,
      );
      res.send(await service.getGameBoxscore(req.params.gameID));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createScheduleRouter };
