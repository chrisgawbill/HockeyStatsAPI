const createError = require('http-errors');
const { HOCKEYTECH_LEAGUES } = require('#slices/ahl/hockeytechLeagues.js');

const LEAGUES = ['nhl', ...Object.keys(HOCKEYTECH_LEAGUES)];
const FAVORITE_LEAGUES = ['nhl', 'ahl'];
const INVALID_LEAGUE_MSG = "Invalid league. Expected 'nhl', 'ahl' or 'pwhl'.";
const INVALID_FAVORITE_LEAGUE_MSG = "Invalid league. Expected 'nhl' or 'ahl'.";

/**
 * Express middleware for league-capable routes. Validates the optional
 * `?league=` query param (400 unless `nhl`, `ahl` or `pwhl`) and resolves it
 * onto `req.league`, defaulting to `nhl` so routes without it behave as before.
 */
function validateLeague(req, res, next) {
  const { league = 'nhl' } = req.query;
  if (!LEAGUES.includes(league)) {
    return res.status(400).send({ error: INVALID_LEAGUE_MSG });
  }
  req.league = league;
  next();
}

/** Like `validateLeague` for the favorites and report routes, which only know `nhl` and `ahl`. */
function validateFavoriteLeague(req, res, next) {
  const { league = 'nhl' } = req.query;
  if (!FAVORITE_LEAGUES.includes(league)) {
    return res.status(400).send({ error: INVALID_FAVORITE_LEAGUE_MSG });
  }
  req.league = league;
  next();
}

/** For NHL-only routes: `validateLeague`, then 404 for every other league rather than serving NHL data. */
function nhlOnly(req, res, next) {
  validateLeague(req, res, () =>
    next(
      req.league === 'nhl'
        ? undefined
        : createError(
            404,
            `Not available for the ${HOCKEYTECH_LEAGUES[req.league].label}.`,
          ),
    ),
  );
}

/** The NHL service, or the HockeyTech read service of `req.league`. */
function pickLeagueService(req, nhlService, hockeytechReadServices) {
  return req.league === 'nhl' ? nhlService : hockeytechReadServices[req.league];
}

module.exports = {
  LEAGUES,
  pickLeagueService,
  validateLeague,
  validateFavoriteLeague,
  nhlOnly,
  INVALID_LEAGUE_MSG,
};
