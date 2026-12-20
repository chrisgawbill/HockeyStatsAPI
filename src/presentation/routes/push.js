const express = require('express');
const { requireAuth } = require('#presentation/middleware/requireAuth.js');
const {
  dispatchRateLimiter: defaultDispatchRateLimiter,
} = require('#presentation/middleware/rateLimiter.js');

/**
 * Web Push for After Action Reports:
 *   GET    /api/push/config         -> { enabled, publicKey }
 *   POST   /api/push/subscriptions  (session) PushSubscription JSON -> 204
 *   DELETE /api/push/subscriptions  (session) { endpoint } -> 204
 *   POST   /api/push/read           { token } -> 204 (read token, no session)
 *   POST   /api/push/dispatch       Bearer CRON_SECRET -> { skipped?, users, sent, removed }
 *   GET    /api/push/notifications  (session) -> { enabled } (account-wide switch)
 *   PUT    /api/push/notifications  (session) { enabled } -> { enabled }
 *   GET    /api/push/weekly-report  (session) -> { enabled }
 *   PUT    /api/push/weekly-report  (session) { enabled } -> { enabled }
 *   POST   /api/push/weekly-dispatch Bearer CRON_SECRET, optional { weekStart }
 *          -> { weekStart, skipped?, created, users, sent, removed }
 *   POST   /api/push/notifier-events Bearer NOTIFIER_CALLBACK_SECRET,
 *          { type: "subscription.gone", endpoint } -> 204
 */
function createPushRouter({
  pushNotificationService,
  dispatchRateLimiter = defaultDispatchRateLimiter,
}) {
  const router = express.Router();

  /**
   * @openapi
   * /api/push/config:
   *   get:
   *     tags: [Push]
   *     summary: Whether Web Push is configured, and its public key.
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/PushConfig'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/config', (req, res, next) => {
    try {
      res.send(pushNotificationService.getConfig());
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/push/subscriptions:
   *   post:
   *     tags: [Push]
   *     summary: Saves the browser's push subscription for the user.
   *     security:
   *       - sessionToken: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/PushSubscription'
   *     responses:
   *       '204':
   *         description: Done.
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       '503':
   *         $ref: '#/components/responses/ServiceUnavailable'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.post('/subscriptions', requireAuth, async (req, res, next) => {
    try {
      await pushNotificationService.subscribe(req.userId, req.body);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/push/subscriptions:
   *   delete:
   *     tags: [Push]
   *     summary: Removes a push subscription.
   *     security:
   *       - sessionToken: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/PushUnsubscribe'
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
  router.delete('/subscriptions', requireAuth, async (req, res, next) => {
    try {
      await pushNotificationService.unsubscribe(req.userId, req.body);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  router.post('/read', async (req, res, next) => {
    try {
      await pushNotificationService.markReadFromToken((req.body || {}).token);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  router.post('/dispatch', dispatchRateLimiter, async (req, res, next) => {
    try {
      pushNotificationService.assertDispatchAuthorized(
        req.get('authorization'),
      );
      res.send(await pushNotificationService.dispatch());
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/push/notifications:
   *   get:
   *     tags: [Push]
   *     summary: The account-wide push switch.
   *     security:
   *       - sessionToken: []
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/EnabledSetting'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/notifications', requireAuth, async (req, res, next) => {
    try {
      res.send(await pushNotificationService.getPushEnabled(req.userId));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/push/notifications:
   *   put:
   *     tags: [Push]
   *     summary: Turns account-wide push on or off.
   *     security:
   *       - sessionToken: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/EnabledSetting'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/EnabledSetting'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.put('/notifications', requireAuth, async (req, res, next) => {
    try {
      res.send(
        await pushNotificationService.setPushEnabled(
          req.userId,
          (req.body || {}).enabled,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/push/weekly-report:
   *   get:
   *     tags: [Push]
   *     summary: Whether the Weekly Player Report is pushed.
   *     security:
   *       - sessionToken: []
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/EnabledSetting'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/weekly-report', requireAuth, async (req, res, next) => {
    try {
      res.send(await pushNotificationService.getWeeklyReportPush(req.userId));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/push/weekly-report:
   *   put:
   *     tags: [Push]
   *     summary: Turns the Weekly Player Report push on or off.
   *     security:
   *       - sessionToken: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/EnabledSetting'
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/EnabledSetting'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.put('/weekly-report', requireAuth, async (req, res, next) => {
    try {
      res.send(
        await pushNotificationService.setWeeklyReportPush(
          req.userId,
          (req.body || {}).enabled,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/weekly-dispatch',
    dispatchRateLimiter,
    async (req, res, next) => {
      try {
        pushNotificationService.assertDispatchAuthorized(
          req.get('authorization'),
        );
        res.send(
          await pushNotificationService.weeklyDispatch({
            weekStart: (req.body || {}).weekStart,
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  router.post('/notifier-events', async (req, res, next) => {
    try {
      await pushNotificationService.handleNotifierEvent(
        req.get('authorization'),
        req.body,
      );
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createPushRouter };
