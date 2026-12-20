const express = require('express');
const { requireAuth } = require('#presentation/middleware/requireAuth.js');
const {
  validateFavoriteLeague,
} = require('#presentation/middleware/validateLeague.js');

/**
 * Favorite players of both leagues, behind requireAuth. The routes with a
 * player id take `?league=nhl|ahl` (default nhl):
 *   GET    /api/favorite-players            -> { favorites: [{ league, playerId, name, teamTriCode, position, headshot, since, tier, label, pushMuted }] }
 *   PATCH  /api/favorite-players/:playerId  body { tier?, label? } -> { favorites }
 *   PUT    /api/favorite-players/:playerId  -> { favorites } (409 past the cap)
 *   PUT    /api/favorite-players/:playerId/push-mute  body { muted } -> { favorites }
 *   DELETE /api/favorite-players/:playerId  -> { favorites }
 */
function createFavoritePlayersRouter({ weeklyPlayerReportService }) {
  const router = express.Router();
  router.use(requireAuth, validateFavoriteLeague);

  /**
   * @openapi
   * /api/favorite-players:
   *   get:
   *     tags: [Favorite players]
   *     summary: The user's favorite players of both leagues.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/favoriteLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/FavoritePlayers'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/', async (req, res, next) => {
    try {
      res.send({
        favorites: await weeklyPlayerReportService.listFavorites(req.userId),
      });
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/favorite-players/{playerId}:
   *   put:
   *     tags: [Favorite players]
   *     summary: Adds a favorite player.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/playerId'
   *       - $ref: '#/components/parameters/favoriteLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/FavoritePlayers'
   *       '409':
   *         description: The favorite player limit is reached.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.put('/:playerId', async (req, res, next) => {
    try {
      res.send(
        await weeklyPlayerReportService.addFavorite(
          req.userId,
          req.params.playerId,
          req.league,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/favorite-players/{playerId}:
   *   patch:
   *     tags: [Favorite players]
   *     summary: Sets a favorite player's tier and label.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/playerId'
   *       - $ref: '#/components/parameters/favoriteLeague'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/CategoryUpdate'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/FavoritePlayers'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.patch('/:playerId', async (req, res, next) => {
    try {
      res.send(
        await weeklyPlayerReportService.updateCategory(
          req.userId,
          req.params.playerId,
          req.body,
          req.league,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/favorite-players/{playerId}/push-mute:
   *   put:
   *     tags: [Favorite players]
   *     summary: Mutes or unmutes a favorite player's pushes.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/playerId'
   *       - $ref: '#/components/parameters/favoriteLeague'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/MuteUpdate'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/FavoritePlayers'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.put('/:playerId/push-mute', async (req, res, next) => {
    try {
      res.send(
        await weeklyPlayerReportService.setPushMuted(
          req.userId,
          req.params.playerId,
          (req.body || {}).muted,
          req.league,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/favorite-players/{playerId}:
   *   delete:
   *     tags: [Favorite players]
   *     summary: Removes a favorite player.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/playerId'
   *       - $ref: '#/components/parameters/favoriteLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/FavoritePlayers'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.delete('/:playerId', async (req, res, next) => {
    try {
      res.send(
        await weeklyPlayerReportService.removeFavorite(
          req.userId,
          req.params.playerId,
          req.league,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  return router;
}

/**
 * Weekly Player Reports, behind requireAuth:
 *   GET  /api/weekly-player-reports                  -> { reports, unreadCount }
 *   GET  /api/weekly-player-reports/:weekStart       -> report (404 when none)
 *   POST /api/weekly-player-reports/:weekStart/read  -> 204
 */
function createWeeklyPlayerReportsRouter({ weeklyPlayerReportService }) {
  const router = express.Router();
  router.use(requireAuth);

  /**
   * @openapi
   * /api/weekly-player-reports:
   *   get:
   *     tags: [Weekly Player Reports]
   *     summary: The user's Weekly Player Reports, newest first.
   *     security:
   *       - sessionToken: []
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/WeeklyPlayerReportList'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/', async (req, res, next) => {
    try {
      res.send(await weeklyPlayerReportService.listReports(req.userId));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/weekly-player-reports/{weekStart}:
   *   get:
   *     tags: [Weekly Player Reports]
   *     summary: One Weekly Player Report.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/weekStart'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/WeeklyPlayerReport'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/:weekStart', async (req, res, next) => {
    try {
      res.send(
        await weeklyPlayerReportService.getReport(
          req.userId,
          req.params.weekStart,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/weekly-player-reports/{weekStart}/read:
   *   post:
   *     tags: [Weekly Player Reports]
   *     summary: Marks a report read.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/weekStart'
   *     responses:
   *       '204':
   *         description: Done.
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.post('/:weekStart/read', async (req, res, next) => {
    try {
      await weeklyPlayerReportService.markRead(
        req.userId,
        req.params.weekStart,
      );
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = {
  createFavoritePlayersRouter,
  createWeeklyPlayerReportsRouter,
};
