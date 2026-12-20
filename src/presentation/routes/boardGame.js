const express = require('express');
const { requireAuth } = require('#presentation/middleware/requireAuth.js');

/**
 * Board game streak sync endpoints, both behind requireAuth:
 *   GET /api/board-game/streak            -> StreakData for req.userId
 *   PUT /api/board-game/streak  body StreakData -> merged StreakData
 */
function createBoardGameRouter({ boardGameStreakService }) {
  const router = express.Router();
  router.use(requireAuth);

  /**
   * @openapi
   * /api/board-game/streak:
   *   get:
   *     tags: [Board game]
   *     summary: The user's saved daily streak.
   *     security:
   *       - sessionToken: []
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/StreakData'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/streak', async (req, res, next) => {
    try {
      res.send(await boardGameStreakService.getStreakForUser(req.userId));
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/board-game/streak:
   *   put:
   *     tags: [Board game]
   *     summary: Merges a streak into the saved one.
   *     security:
   *       - sessionToken: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/StreakData'
   *     responses:
   *       '200':
   *         description: The merged streak.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/StreakData'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.put('/streak', async (req, res, next) => {
    try {
      res.send(
        await boardGameStreakService.putStreakForUser(req.userId, req.body),
      );
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createBoardGameRouter };
