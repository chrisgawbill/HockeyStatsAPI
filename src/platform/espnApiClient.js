const axios = require('axios');

/**
 * ESPN's unofficial site API for the NHL (undocumented; no key). Used only
 * for the league injuries list (API-TEAMCARD-05).
 */
const axiosEspnNhl = axios.create({
  baseURL: 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl',
  timeout: 10000,
});

module.exports = { axiosEspnNhl };
