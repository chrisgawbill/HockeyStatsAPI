const axios = require('axios');

/** Parses a statviewfeed body, which comes wrapped in parentheses even with fmt=json. */
function parseStatviewBody(body) {
  if (typeof body !== 'string') return body;
  return JSON.parse(body.trim().replace(/^\(/, '').replace(/\)$/, ''));
}

/**
 * HockeyTech feed client for one league (an entry of `HOCKEYTECH_LEAGUES`).
 * The feed is undocumented; the key is the one the league's website uses
 * (`league.keyEnv`), so it can change or be blocked without notice. Callers
 * catch failures and keep serving cached data.
 *
 * @param {{ league: { label: string, keyEnv: string }, clientCode: string, key?: string }} config
 */
function createHockeytechClient({ league, clientCode, key }) {
  const axiosFeed = axios.create({
    baseURL: 'https://lscluster.hockeytech.com/feed/',
    timeout: 15000,
  });

  /** Feed parameters every request needs; throws when the key is not configured. */
  function getFeedParams() {
    if (!key) throw new Error(`${league.keyEnv} is not set.`);
    return { key, client_code: clientCode, fmt: 'json', lang: 'en' };
  }

  return {
    /** True when the league's feed key is configured. */
    isFeedConfigured() {
      return Boolean(key);
    },

    /** Raw `SiteKit` payload of one modulekit view (seasons, teamsbyseason, schedule, roster, statviewtype). */
    async fetchModulekit(view, params = {}) {
      const response = await axiosFeed.get('', {
        params: { ...getFeedParams(), feed: 'modulekit', view, ...params },
      });
      if (!response.data?.SiteKit) {
        throw new Error(
          `${league.label} modulekit ${view} returned no SiteKit payload.`,
        );
      }
      return response.data.SiteKit;
    },

    /**
     * Raw payload of one statviewfeed view (league-wide player stat tables): the
     * single `{ sections }` object the feed wraps in an array. Unwrapped because
     * pg would send a top-level array as a Postgres array, not JSON.
     */
    async fetchStatview(view, params = {}) {
      const response = await axiosFeed.get('', {
        params: { ...getFeedParams(), feed: 'statviewfeed', view, ...params },
        responseType: 'text',
      });
      const [statTable] = parseStatviewBody(response.data);
      if (!statTable?.sections) {
        throw new Error(
          `${league.label} statviewfeed ${view} returned no stat table.`,
        );
      }
      return statTable;
    },

    /** Raw statviewfeed `gameSummary` of one game (the website's boxscore), a single object. */
    async fetchGameSummary(gameId) {
      const response = await axiosFeed.get('', {
        params: {
          ...getFeedParams(),
          feed: 'statviewfeed',
          view: 'gameSummary',
          game_id: gameId,
        },
        responseType: 'text',
      });
      const gameSummary = parseStatviewBody(response.data);
      if (!gameSummary?.details) {
        throw new Error(
          `${league.label} gameSummary ${gameId} returned no game.`,
        );
      }
      return gameSummary;
    },
  };
}

module.exports = { createHockeytechClient, parseStatviewBody };
