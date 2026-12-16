const { teamLimitFor } = require('#platform/favoriteTeamRules.js');
const repository = require('#slices/afterActionReports/afterActionReportRepository.js');

/**
 * The one-time trim of favorite teams over the per-league limit (API-HUB-01).
 * Per user and league it keeps, up to the limit: the primary team, then by
 * fan tier in `rules.keepTierOrder`, then the earliest added (ties by
 * tri-code, so a run is repeatable). The rest are deleted with their tiers,
 * labels and push mutes, and a notice records what went.
 */

/** Sort order for keeping: primary, then tier, then earliest added, then tri-code. */
function compareForKeeping(rules) {
  const tierRank = (tier) => {
    const rank = rules.keepTierOrder.indexOf(tier);
    return rank === -1 ? rules.keepTierOrder.length : rank;
  };
  return (a, b) =>
    Number(Boolean(b.is_primary)) - Number(Boolean(a.is_primary)) ||
    tierRank(a.tier) - tierRank(b.tier) ||
    new Date(a.created_at) - new Date(b.created_at) ||
    String(a.team_tri_code).localeCompare(String(b.team_tri_code));
}

/**
 * Pure plan from favorite_teams rows: `[{ userId, league, kept, removed }]`
 * (tri-codes, kept in keep order) for each user and league over its limit.
 * Users at or under the limit are not in the plan.
 */
function planFavoriteTeamTrim(rows, rules) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.user_id}\u0000${row.league}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const plan = [];
  for (const group of groups.values()) {
    const { user_id: userId, league } = group[0];
    const limit = teamLimitFor(rules, league);
    if (group.length <= limit) continue;
    const ordered = [...group].sort(compareForKeeping(rules));
    plan.push({
      userId: String(userId),
      league,
      kept: ordered.slice(0, limit).map((row) => row.team_tri_code),
      removed: ordered.slice(limit).map((row) => row.team_tri_code),
    });
  }
  return plan.sort(
    (a, b) =>
      a.userId.localeCompare(b.userId, undefined, { numeric: true }) ||
      a.league.localeCompare(b.league),
  );
}

/** Counts for a plan: affected accounts and teams removed, overall and per league. */
function summarizeTrimPlan(plan) {
  const byLeague = {};
  for (const { league, removed } of plan) {
    byLeague[league] ??= { accounts: 0, teamsRemoved: 0 };
    byLeague[league].accounts += 1;
    byLeague[league].teamsRemoved += removed.length;
  }
  return {
    accounts: new Set(plan.map((entry) => entry.userId)).size,
    teamsRemoved: plan.reduce(
      (total, entry) => total + entry.removed.length,
      0,
    ),
    byLeague,
  };
}

/**
 * Plans the trim and, only with `apply`, carries it out in one transaction.
 * A dry run reads in a read-only transaction, so it cannot change data. An
 * applied run locks favorite_teams against concurrent writes first, so the
 * plan matches what it deletes. Returns `{ applied, summary, plan }`.
 *
 * @param {{
 *   withTransaction: typeof import('#platform/pool.js').withTransaction,
 *   rules: typeof import('#platform/favoriteTeamRules.js').FAVORITE_TEAM_RULES,
 *   apply?: boolean,
 * }} options
 */
async function runFavoriteTeamTrim({ withTransaction, rules, apply = false }) {
  return withTransaction(async (client) => {
    if (apply) {
      await repository.lockFavoriteTeamsForTrim(client);
    } else {
      await client.query('SET TRANSACTION READ ONLY');
    }
    const rows = await repository.listAllFavoriteTeams(client);
    const plan = planFavoriteTeamTrim(rows, rules);
    if (apply) {
      for (const entry of plan) {
        await repository.deleteTrimmedFavoriteTeams(client, entry);
        await repository.saveTrimNotice(client, entry);
      }
    }
    return { applied: apply, summary: summarizeTrimPlan(plan), plan };
  });
}

module.exports = {
  compareForKeeping,
  planFavoriteTeamTrim,
  summarizeTrimPlan,
  runFavoriteTeamTrim,
};
