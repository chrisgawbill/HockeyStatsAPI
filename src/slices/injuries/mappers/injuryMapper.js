/**
 * Maps ESPN's raw league injuries payload (cached as received) and manual
 * entries into the route's injury contract. Runs on every read.
 */

/** NHL tri-codes ESPN writes differently (checked 2026-12-12). */
const ESPN_TEAM_CODES = { LAK: 'LA', NJD: 'NJ', SJS: 'SJ', TBL: 'TB' };

/** ESPN's injury type -> the contract's status. */
const STATUS_BY_ESPN_TYPE = {
  INJURY_STATUS_IR: 'injured-reserve',
  INJURY_STATUS_OUT: 'out',
  INJURY_STATUS_DAYTODAY: 'day-to-day',
};
const STATUSES = ['injured-reserve', 'out', 'day-to-day'];

/** ESPN position abbreviations -> NHL position codes. */
const NHL_POSITION = { LW: 'L', RW: 'R' };

const NOT_SPECIFIED = 'Not Specified';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A name reduced for matching across sources: accents, case, punctuation
 * and spacing removed (`Jesperi Kotkaniemi`, `JESPERI  KOTKANIEMI` and
 * `Jesperi Kotkaniemi.` match; `Zadorov` matches `Zádorov`).
 */
function toNameKey(name) {
  return String(name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

/** Common short first names that are not a prefix of the full one. */
const FULL_FIRST_NAME = {
  joe: 'joseph',
  mike: 'michael',
  jake: 'jacob',
  tony: 'anthony',
  jim: 'james',
  jimmy: 'james',
  bill: 'william',
  billy: 'william',
  bob: 'robert',
  bobby: 'robert',
  johnny: 'john',
};

function toFirstNameKey(firstName) {
  const key = toNameKey(firstName);
  return FULL_FIRST_NAME[key] ?? key;
}

/**
 * A lookup from an ESPN athlete to the NHL player id on the team's roster
 * (`players: [{ id, name: "First Last" }]`). The full name must match; failing
 * that, one roster player with the same last name whose first name starts
 * with ESPN's or the other way round (`Sam`/`Samuel`), or is its common
 * long form (`Joe`/`Joseph`, FULL_FIRST_NAME). Null
 * when nothing or more than one player fits.
 */
function buildRosterMatcher(rosterPlayers = []) {
  const idByFullKey = new Map();
  const byLastKey = new Map();
  for (const player of rosterPlayers) {
    const name = String(player.name ?? '').trim();
    idByFullKey.set(toNameKey(name), player.id);
    const spaceAt = name.indexOf(' ');
    if (spaceAt < 0) continue;
    const lastKey = toNameKey(name.slice(spaceAt + 1));
    const candidates = byLastKey.get(lastKey) ?? [];
    candidates.push({
      firstKey: toFirstNameKey(name.slice(0, spaceAt)),
      id: player.id,
    });
    byLastKey.set(lastKey, candidates);
  }
  return function matchPlayerId({ name, firstName, lastName }) {
    const exact = idByFullKey.get(toNameKey(name));
    if (exact !== undefined) return exact;
    const firstKey = toFirstNameKey(firstName);
    if (!firstKey) return null;
    const fits = (byLastKey.get(toNameKey(lastName)) ?? []).filter(
      (candidate) =>
        candidate.firstKey.startsWith(firstKey) ||
        firstKey.startsWith(candidate.firstKey),
    );
    return fits.length === 1 ? fits[0].id : null;
  };
}

/** The ESPN injury entries of one NHL team; empty when ESPN lists none. */
function listEspnTeamEntries(payload, triCode) {
  const espnCode = ESPN_TEAM_CODES[triCode] ?? triCode;
  return (payload?.injuries ?? []).flatMap((team) =>
    (team.injuries ?? []).filter(
      (entry) => entry.athlete?.team?.abbreviation === espnCode,
    ),
  );
}

function specified(text) {
  return text && text !== NOT_SPECIFIED ? text : null;
}

/** "Right Knee (Surgery)", "Lower Body"; null when nothing is given. */
function describeInjury(details) {
  const where = [specified(details?.side), specified(details?.type)]
    .filter(Boolean)
    .join(' ');
  const what = specified(details?.detail);
  if (!where) return what;
  return what ? `${where} (${what})` : where;
}

function toStatus(entry) {
  const fromType = STATUS_BY_ESPN_TYPE[entry.type?.name];
  if (fromType) return fromType;
  const text = String(entry.status ?? '').trim();
  return text ? text.toLowerCase().replace(/\s+/g, '-') : null;
}

/** ESPN's `2026-12-10T19:18Z` as a full ISO time; null when unreadable. */
function toIsoTime(value) {
  const ms = Date.parse(value ?? '');
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/**
 * One ESPN entry in the route's shape. `matchPlayerId` (from
 * `buildRosterMatcher`) finds the NHL player id, since ESPN ids are not NHL
 * ids; an unmatched player has `playerId: null`.
 */
function mapEspnInjury(entry, matchPlayerId = () => null) {
  const athlete = entry.athlete ?? {};
  const name =
    athlete.displayName ??
    ([athlete.firstName, athlete.lastName].filter(Boolean).join(' ') || null);
  const position = athlete.position?.abbreviation ?? null;
  const returnDate = entry.details?.returnDate;
  return {
    playerId:
      matchPlayerId({
        name,
        firstName: athlete.firstName,
        lastName: athlete.lastName,
      }) ?? null,
    name,
    position: NHL_POSITION[position] ?? position,
    status: toStatus(entry),
    detail: describeInjury(entry.details),
    expectedReturn: ISO_DATE.test(returnDate ?? '') ? returnDate : null,
    lastUpdated: toIsoTime(entry.date),
    source: 'espn',
  };
}

/** A stored manual entry in the route's shape. */
function mapManualInjury(row) {
  return {
    playerId: row.player_id ?? null,
    name: row.name,
    position: row.position ?? null,
    status: row.status,
    detail: row.detail ?? null,
    expectedReturn: row.expected_return ?? null,
    lastUpdated: new Date(row.updated_at).toISOString(),
    source: 'manual',
  };
}

/**
 * Manual entries still in effect on `today` (Eastern YYYY-MM-DD): one whose
 * expected return has passed is taken as back and not served.
 */
function listActiveManualRows(manualRows, today) {
  return manualRows.filter(
    (row) => !row.expected_return || row.expected_return >= today,
  );
}

/**
 * ESPN's list with the manual entries applied: a manual entry replaces
 * ESPN's for the same player (by name), the rest are added. Soonest back
 * first is the client's order; this keeps ESPN's order, manual additions
 * last.
 */
function mergeInjuries(espnPlayers, manualPlayers) {
  const manualByKey = new Map(
    manualPlayers.map((player) => [toNameKey(player.name), player]),
  );
  const merged = espnPlayers.map((player) => {
    const key = toNameKey(player.name);
    const manual = manualByKey.get(key);
    if (!manual) return player;
    manualByKey.delete(key);
    return { ...manual, playerId: manual.playerId ?? player.playerId };
  });
  return [...merged, ...manualByKey.values()];
}

module.exports = {
  ESPN_TEAM_CODES,
  STATUSES,
  toNameKey,
  buildRosterMatcher,
  listEspnTeamEntries,
  describeInjury,
  mapEspnInjury,
  mapManualInjury,
  listActiveManualRows,
  mergeInjuries,
};
