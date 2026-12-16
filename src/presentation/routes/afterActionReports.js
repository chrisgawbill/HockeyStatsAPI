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

  router.get('/', async (req, res, next) => {
    try {
      res.send(await afterActionReportService.listReports(req.userId));
    } catch (error) {
      next(error);
    }
  });

  router.post('/read-all', async (req, res, next) => {
    try {
      res.send(await afterActionReportService.markAllRead(req.userId));
    } catch (error) {
      next(error);
    }
  });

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
