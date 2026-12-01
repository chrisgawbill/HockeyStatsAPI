const express = require('express');
const {
  validateSeason,
} = require('#presentation/middleware/validateSeason.js');
const {
  validateLeague,
  pickLeagueService,
} = require('#presentation/middleware/validateLeague.js');

/**
 * GET /standings/?season=&league=
 * Reads the validated season from `req.seasonId` and returns whatever the
 * standings service (or the HockeyTech read service of `league=ahl|pwhl`) produces. No
 * fetching, caching, or mapping lives here.
 */
function createStandingsRouter({ standingsService, hockeytechReadServices }) {
  const router = express.Router();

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
