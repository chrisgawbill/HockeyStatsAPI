const express = require('express');
const { requireAuth } = require('#presentation/middleware/requireAuth.js');
const {
  validateFavoriteLeague,
} = require('#presentation/middleware/validateLeague.js');

/**
 * Favorite teams of both leagues, behind requireAuth. The routes with a
 * tri-code take `?league=nhl|ahl` (default nhl):
 *   GET    /api/favorites            -> { favorites: [{ league, triCode, since, pushMuted, tier, label, isPrimary }],
 *                                        trimNotices: [{ league, kept, removed, trimmedAt }] }
 *   DELETE /api/favorites/trim-notice  -> { trimNotices } (dismisses the league's notice)
 *   PATCH  /api/favorites/:triCode   body { tier?, label? } -> { favorites }
 *   PUT    /api/favorites/:triCode   -> { favorites } (409 past the league's limit)
 *   DELETE /api/favorites/:triCode   -> { favorites }
 *   PUT    /api/favorites/:triCode/push-mute  body { muted } -> { favorites }
 *   PUT    /api/favorites/:triCode/primary    -> { favorites } (the league's only primary)
 *   DELETE /api/favorites/:triCode/primary    -> { favorites }
 */
function createFavoritesRouter({ afterActionReportService }) {
  const router = express.Router();
  router.use(requireAuth, validateFavoriteLeague);

  /**
   * @openapi
   * /api/favorites:
   *   get:
   *     tags: [Favorite teams]
   *     summary: The user's favorite teams of both leagues, and any trim notices.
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
   *               $ref: '#/components/schemas/FavoriteTeamsWithNotices'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/', async (req, res, next) => {
    try {
      const [favorites, trimNotices] = await Promise.all([
        afterActionReportService.listFavorites(req.userId),
        afterActionReportService.listTrimNotices(req.userId),
      ]);
      res.send({ favorites, trimNotices });
    } catch (error) {
      next(error);
    }
  });

  // Before the `/:triCode` routes, so `trim-notice` is not read as a team.
  /**
   * @openapi
   * /api/favorites/trim-notice:
   *   delete:
   *     tags: [Favorite teams]
   *     summary: Dismisses the league's trim notice.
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
   *               $ref: '#/components/schemas/TrimNotices'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.delete('/trim-notice', async (req, res, next) => {
    try {
      res.send(
        await afterActionReportService.dismissTrimNotice(
          req.userId,
          req.league,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/favorites/{triCode}:
   *   put:
   *     tags: [Favorite teams]
   *     summary: Adds a favorite team.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
   *       - $ref: '#/components/parameters/favoriteLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/FavoriteTeams'
   *       '409':
   *         description: The league's favorite team limit is reached.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/FavoriteLimitError'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.put('/:triCode', async (req, res, next) => {
    try {
      res.send(
        await afterActionReportService.addFavorite(
          req.userId,
          req.params.triCode,
          req.league,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/favorites/{triCode}:
   *   patch:
   *     tags: [Favorite teams]
   *     summary: Sets a favorite team's tier and label.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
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
   *               $ref: '#/components/schemas/FavoriteTeams'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.patch('/:triCode', async (req, res, next) => {
    try {
      res.send(
        await afterActionReportService.updateCategory(
          req.userId,
          req.params.triCode,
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
   * /api/favorites/{triCode}/push-mute:
   *   put:
   *     tags: [Favorite teams]
   *     summary: Mutes or unmutes a favorite team's push notifications.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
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
   *               $ref: '#/components/schemas/FavoriteTeams'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.put('/:triCode/push-mute', async (req, res, next) => {
    try {
      res.send(
        await afterActionReportService.setPushMuted(
          req.userId,
          req.params.triCode,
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
   * /api/favorites/{triCode}/primary:
   *   put:
   *     tags: [Favorite teams]
   *     summary: Makes a favorite team the league's primary team.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
   *       - $ref: '#/components/parameters/favoriteLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/FavoriteTeams'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.put('/:triCode/primary', async (req, res, next) => {
    try {
      res.send(
        await afterActionReportService.setPrimary(
          req.userId,
          req.params.triCode,
          req.league,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/favorites/{triCode}/primary:
   *   delete:
   *     tags: [Favorite teams]
   *     summary: Clears the primary team.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
   *       - $ref: '#/components/parameters/favoriteLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/FavoriteTeams'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '404':
   *         $ref: '#/components/responses/NotFound'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.delete('/:triCode/primary', async (req, res, next) => {
    try {
      res.send(
        await afterActionReportService.clearPrimary(
          req.userId,
          req.params.triCode,
          req.league,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/favorites/{triCode}:
   *   delete:
   *     tags: [Favorite teams]
   *     summary: Removes a favorite team.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - $ref: '#/components/parameters/triCode'
   *       - $ref: '#/components/parameters/favoriteLeague'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/FavoriteTeams'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.delete('/:triCode', async (req, res, next) => {
    try {
      res.send(
        await afterActionReportService.removeFavorite(
          req.userId,
          req.params.triCode,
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
 * After Action Report inbox, behind requireAuth:
 *   GET  /api/after-action-reports               -> { reports, unreadCount }
 *   POST /api/after-action-reports/read-all      -> { reports, unreadCount }
 *   POST /api/after-action-reports/:gameId/read  -> 204
 */
function createAfterActionReportsRouter({ afterActionReportService }) {
  const router = express.Router();
  router.use(requireAuth);

  /**
   * @openapi
   * /api/after-action-reports:
   *   get:
   *     tags: [After Action Reports]
   *     summary: The user's After Action Report inbox, newest first.
   *     security:
   *       - sessionToken: []
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/AfterActionReportInbox'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/', async (req, res, next) => {
    try {
      res.send(await afterActionReportService.listReports(req.userId));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/after-action-reports/read-all:
   *   post:
   *     tags: [After Action Reports]
   *     summary: Marks every report read.
   *     security:
   *       - sessionToken: []
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/AfterActionReportInbox'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.post('/read-all', async (req, res, next) => {
    try {
      res.send(await afterActionReportService.markAllRead(req.userId));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/after-action-reports/{gameId}/read:
   *   post:
   *     tags: [After Action Reports]
   *     summary: Marks one report read.
   *     security:
   *       - sessionToken: []
   *     parameters:
   *       - name: gameId
   *         in: path
   *         required: true
   *         schema:
   *           type: string
   *
   *     responses:
   *       '204':
   *         description: Done.
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.post('/:gameId/read', async (req, res, next) => {
    try {
      await afterActionReportService.markRead(req.userId, req.params.gameId);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createFavoritesRouter, createAfterActionReportsRouter };
