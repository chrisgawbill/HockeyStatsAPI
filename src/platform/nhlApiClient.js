const axios = require('axios');

const axiosNhl = axios.create({
  baseURL: 'https://api-web.nhle.com/v1',
  timeout: 10000,
});
const axiosNhlTeam = axios.create({
  baseURL: 'https://api.nhle.com/stats/rest/en/team',
  timeout: 10000,
});
const axiosNhlStats = axios.create({
  baseURL: 'https://api.nhle.com/stats/rest/en/skater',
  timeout: 10000,
});
const axiosNhlGoalie = axios.create({
  baseURL: 'https://api.nhle.com/stats/rest/en/goalie',
  timeout: 10000,
});

/** NHL records API: draft records with player ids (API-TEAMCARD-09). */
const axiosNhlRecords = axios.create({
  baseURL: 'https://records.nhl.com/site/api',
  timeout: 15000,
});

const axiosNhlShifts = axios.create({
  baseURL: 'https://api.nhle.com/stats/rest/en',
  timeout: 10000,
});

module.exports = {
  axiosNhl,
  axiosNhlTeam,
  axiosNhlStats,
  axiosNhlGoalie,
  axiosNhlShifts,
  axiosNhlRecords,
};
