/**
 * Leagues served from the HockeyTech feed, keyed by league. Each one gets its
 * own feed client, service and read service. `pointsPerGame` is the points a
 * win is worth (2 for the AHL, 3 for the PWHL).
 */
const HOCKEYTECH_LEAGUES = {
  ahl: {
    league: 'ahl',
    label: 'AHL',
    keyEnv: 'AHL_FEED_KEY',
    clientCodeEnv: 'AHL_CLIENT_CODE',
    defaultClientCode: 'ahl',
    pointsPerGame: 2,
  },
  pwhl: {
    league: 'pwhl',
    label: 'PWHL',
    keyEnv: 'PWHL_FEED_KEY',
    clientCodeEnv: 'PWHL_CLIENT_CODE',
    defaultClientCode: 'pwhl',
    pointsPerGame: 3,
  },
};

module.exports = { HOCKEYTECH_LEAGUES };
