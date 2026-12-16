const { FAVORITE_TIERS } = require('#platform/favoriteCategory.js');

/**
 * Favorite team rules (API-HUB-01), in one place so services, routes, the
 * trim command and tests read the same values, and the web app's league
 * config can mirror them. Pass another rules object to the service or the
 * trim to change them; nothing else hard-codes these numbers.
 *
 * - `teamLimits`: the most teams a user can favorite in each league. Teams in
 *   other leagues do not count.
 * - `primaryLeagues`: leagues where one favorite can be the primary team.
 * - `keepTierOrder`: the trim's keep order after the primary team, by fan
 *   tier, best first; ties go to the earliest added.
 */
const FAVORITE_TEAM_RULES = Object.freeze({
  teamLimits: Object.freeze({ nhl: 3, ahl: 3 }),
  primaryLeagues: Object.freeze(['nhl', 'ahl']),
  keepTierOrder: Object.freeze([...FAVORITE_TIERS]),
});

/** The team limit for `league`; throws for a league the rules do not cover. */
function teamLimitFor(rules, league) {
  const limit = rules.teamLimits[league];
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`No favorite team limit for league '${league}'.`);
  }
  return limit;
}

/** Whether a favorite in `league` can be the primary team. */
function allowsPrimary(rules, league) {
  return rules.primaryLeagues.includes(league);
}

module.exports = { FAVORITE_TEAM_RULES, teamLimitFor, allowsPrimary };
