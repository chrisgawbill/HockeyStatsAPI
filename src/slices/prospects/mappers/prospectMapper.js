/**
 * Maps stored raw NHL payloads (the team's /v1/prospects list and each
 * prospect's /v1/player/{id}/landing) into the route's prospect contract.
 * Runs on every read; nothing normalized is stored.
 */

const {
  SCORE_MODEL,
  scoreProspect,
  rankProspects,
} = require('#slices/prospects/prospectScore.js');

const POSITION_GROUPS = ['forwards', 'defensemen', 'goalies'];

/**
 * Short events that sit in `seasonTotals` beside a player's club season
 * (international tournaments, rookie camps, cup weekends). They never count
 * as the player's current club. Abbreviations as seen in prospects' landing
 * payloads on 2026-12-12.
 */
const EVENT_LEAGUES = new Set([
  'WJC-20',
  'WJC-18',
  'Hlinka Gretzky Cup',
  'Prospects Challenge',
  'Memorial Cup',
  'Champions HL',
]);

const REGULAR_SEASON = 2;

/** Windows-1252 characters in 0x80-0x9F, by code point -> byte. */
const CP1252_BYTES = new Map([
  [0x20ac, 0x80],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x017d, 0x8e],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
]);

/**
 * Repairs UTF-8 text that was decoded as Windows-1252 or Latin-1 upstream
 * (`MontrÃ©al` -> `Montréal`, `Ã–stersunds IK` -> `Östersunds IK`,
 * `BÃ­lÃ­ TygÅ™i` -> `Bílí Tygři`). Text whose bytes do not form valid
 * UTF-8 (real accents such as `Montréal` or `JOÃO`), or that holds a
 * character neither encoding has, comes back unchanged.
 */
function repairMojibake(text) {
  // Only text with a would-be UTF-8 lead byte (Â-ô) can be mojibake.
  if (typeof text !== 'string' || !/[Â-ô]/.test(text)) return text;
  const bytes = [];
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    const byte = codePoint <= 0xff ? codePoint : CP1252_BYTES.get(codePoint);
    if (byte === undefined) return text;
    bytes.push(byte);
  }
  const repaired = Buffer.from(bytes).toString('utf8');
  return repaired.includes('�') ? text : repaired;
}

/**
 * The club a player plays for now: among the latest season's regular-season
 * rows (short events left out), the one with the most games, the later row
 * on a tie. `currentTeamAbbrev` on the landing is the NHL organization, not
 * the club, so it cannot answer this. Null without season rows.
 */
function pickCurrentClub(seasonTotals) {
  const clubRows = (seasonTotals ?? []).filter(
    (row) =>
      row.gameTypeId === REGULAR_SEASON && !EVENT_LEAGUES.has(row.leagueAbbrev),
  );
  if (clubRows.length === 0) return null;
  const latestSeason = Math.max(...clubRows.map((row) => row.season));
  return clubRows
    .filter((row) => row.season === latestSeason)
    .reduce((best, row) =>
      (row.gamesPlayed ?? 0) >= (best.gamesPlayed ?? 0) ? row : best,
    );
}

/** "First Last" from the `default` names, repaired; null when both are missing. */
function buildName(firstName, lastName) {
  const name = [firstName?.default, lastName?.default]
    .filter(Boolean)
    .join(' ');
  return name ? repairMojibake(name) : null;
}

const EASTERN_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
});

/**
 * The Eastern date a draft started, from its raw /v1/draft/picks payload
 * (`broadcastStartTimeUTC`, present from the 2023 draft on), or null. It is
 * the draft's first day, not the day of a particular pick.
 */
function readDraftStartDate(draftPayload) {
  const startsAt = draftPayload?.broadcastStartTimeUTC;
  const startsAtMs = startsAt ? Date.parse(startsAt) : NaN;
  return Number.isNaN(startsAtMs)
    ? null
    : EASTERN_DATE.format(new Date(startsAtMs));
}

/** The draft years picked in across a team's stored landings. */
function listDraftYears(landings) {
  const draftYears = Object.values(landings ?? {})
    .map((landing) => landing?.draftDetails?.year)
    .filter(Number.isInteger);
  return [...new Set(draftYears)];
}

/**
 * The real (unadjusted) totals of the current club season, or null:
 * `{ season, league, conference, gamesPlayed, goals, assists, points,
 * savePct }`. `conference` is an NCAA school's conference from
 * `conferences` (school -> conference, the `ncaa_conferences` table); null
 * when unknown, and for other leagues.
 * `season` (e.g. `20262027`) is the latest season the player has club games
 * in, which is last season's for one who has not played yet this season.
 * `savePct` is a goalie's save percentage as a fraction (0.915), null for
 * skaters.
 */
function mapCurrentSeason(club, position, conferences = {}) {
  if (!club) return null;
  return {
    season: club.season != null ? String(club.season) : null,
    league: club.leagueAbbrev ?? null,
    conference:
      club.leagueAbbrev === 'NCAA'
        ? (conferences[repairMojibake(club.teamName?.default)] ?? null)
        : null,
    gamesPlayed: club.gamesPlayed ?? null,
    goals: club.goals ?? null,
    assists: club.assists ?? null,
    points: club.points ?? null,
    savePct: position === 'G' ? (club.savePctg ?? null) : null,
  };
}

/**
 * The most recent NHL draft as of `todayMs`: this year's from July on (the
 * draft is in late June), else last year's.
 */
function findLatestDraftYear(todayMs) {
  const today = new Date(todayMs);
  return today.getUTCMonth() >= 6
    ? today.getUTCFullYear()
    : today.getUTCFullYear() - 1;
}

/**
 * One prospect in the route's shape. Fields the source lacks are null.
 * `draftPayloads` holds raw draft payloads by year; `draftDate` is that
 * draft's start date. `conferences` maps NCAA schools to conferences.
 */
function mapProspect(prospect, landing, draftPayloads = {}, conferences = {}) {
  const club = pickCurrentClub(landing?.seasonTotals);
  const draft = landing?.draftDetails;
  const position = prospect.positionCode ?? null;
  return {
    playerId: prospect.id ?? null,
    name: buildName(prospect.firstName, prospect.lastName),
    position,
    birthDate: prospect.birthDate ?? landing?.birthDate ?? null,
    headshot: prospect.headshot ?? landing?.headshot ?? null,
    currentTeam: repairMojibake(club?.teamName?.default) ?? null,
    currentLeague: club?.leagueAbbrev ?? null,
    draftYear: draft?.year ?? null,
    draftRound: draft?.round ?? null,
    draftOverall: draft?.overallPick ?? null,
    draftDate: draft?.year
      ? readDraftStartDate(draftPayloads[draft.year])
      : null,
    currentSeason: mapCurrentSeason(club, position, conferences),
  };
}

/** Every prospect id in a raw prospects payload, forwards first. */
function listProspectIds(prospectsPayload) {
  return listProspects(prospectsPayload)
    .map((prospect) => prospect.id)
    .filter((id) => id != null);
}

function listProspects(prospectsPayload) {
  return POSITION_GROUPS.flatMap((group) => prospectsPayload?.[group] ?? []);
}

/** Age in whole years on `todayMs`, or null without a birth date. */
function ageOn(birthDate, todayMs) {
  if (!birthDate) return null;
  const [year, month, day] = String(birthDate).split('-').map(Number);
  if (!year) return null;
  const today = new Date(todayMs);
  const hadBirthday =
    today.getUTCMonth() + 1 > month ||
    (today.getUTCMonth() + 1 === month && today.getUTCDate() >= day);
  return today.getUTCFullYear() - year - (hadBirthday ? 0 : 1);
}

/**
 * Every player in a stored row's pool (API-TEAMCARD-09): NHL's prospects
 * list first, then each stored landing the list leaves out (players found
 * through the draft records or rights moves), in the prospects list's entry
 * shape.
 */
function listPoolProspects(row) {
  const listed = listProspects(row?.prospects);
  const listedIds = new Set(listed.map((prospect) => String(prospect.id)));
  const extras = Object.entries(row?.landings ?? {})
    .filter(([id, landing]) => landing && !listedIds.has(id))
    .map(([id, landing]) => ({
      id: Number(id),
      firstName: landing.firstName,
      lastName: landing.lastName,
      positionCode: landing.position,
      birthDate: landing.birthDate,
      headshot: landing.headshot,
    }));
  return [...listed, ...extras];
}

/**
 * A stored row in the route's shape: `{ updatedAt, prospects, youngPlayers }`,
 * each list ranked by the blended score (API-TEAMCARD-07).
 *
 * - `youngPlayers`: players on the team's NHL roster now (`nhlRosterIds`, a
 *   Set of NHL player ids). Sent down, a player is a prospect again. Without
 *   a roster (`nhlRosterIds` null), a player whose current club is in the
 *   NHL counts as on it.
 * - Players older than `prospectMaxAge` (prospects) or `youngPlayerMaxAge`
 *   (young players) are left out. A player without a birth date stays.
 *
 * `draftPayloads` holds the raw draft payloads by year. `options.todayMs`
 * defaults to now. `options.reference` is the stored scoring reference:
 * `{ factors }` (NHLe factor rows by league or NCAA conference),
 * `{ conferences }` (school -> conference) and `{ model }` (the score's
 * parameters). Without factors every skater scores by draft position.
 */
function mapTeamProspects(
  row,
  draftPayloads = {},
  { todayMs = Date.now(), reference = {}, nhlRosterIds = null } = {},
) {
  const { factors = {}, conferences = {}, model = SCORE_MODEL } = reference;
  if (!row) return { updatedAt: null, prospects: [], youngPlayers: [] };
  const landings = row.landings ?? {};
  const latestDraftYear = findLatestDraftYear(todayMs);
  const prospects = [];
  const youngPlayers = [];
  for (const prospect of listPoolProspects(row)) {
    const mapped = mapProspect(
      prospect,
      landings[String(prospect.id)],
      draftPayloads,
      conferences,
    );
    const age = ageOn(mapped.birthDate, todayMs);
    const onNhlRoster = nhlRosterIds
      ? nhlRosterIds.has(mapped.playerId)
      : mapped.currentSeason?.league === 'NHL';
    const maxAge = onNhlRoster ? model.youngPlayerMaxAge : model.prospectMaxAge;
    if (age != null && age > maxAge) continue;
    const { score, rankBasis, alwaysListed, nhlEquivalentPoints } =
      scoreProspect(
        { ...mapped, season: mapped.currentSeason },
        { factors, todayMs, latestDraftYear, model },
      );
    (onNhlRoster ? youngPlayers : prospects).push({
      ...mapped,
      age,
      score,
      rankBasis,
      alwaysListed,
      nhlEquivalentPoints,
    });
  }
  return {
    updatedAt: new Date(row.fetched_at).toISOString(),
    prospects: rankProspects(prospects),
    youngPlayers: rankProspects(youngPlayers),
  };
}

module.exports = {
  repairMojibake,
  pickCurrentClub,
  mapProspect,
  mapTeamProspects,
  listProspectIds,
  listPoolProspects,
  listDraftYears,
  readDraftStartDate,
  mapCurrentSeason,
  findLatestDraftYear,
  ageOn,
};
