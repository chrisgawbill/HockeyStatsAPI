/**
 * Maps stored raw NHL payloads (the team's /v1/prospects list and each
 * prospect's /v1/player/{id}/landing) into the route's prospect contract.
 * Runs on every read; nothing normalized is stored.
 */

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
 * One prospect in the route's shape. Fields the source lacks are null.
 * `draftPayloads` holds raw draft payloads by year; `draftDate` is that
 * draft's start date.
 */
function mapProspect(prospect, landing, draftPayloads = {}) {
  const club = pickCurrentClub(landing?.seasonTotals);
  const draft = landing?.draftDetails;
  return {
    playerId: prospect.id ?? null,
    name: buildName(prospect.firstName, prospect.lastName),
    position: prospect.positionCode ?? null,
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

/**
 * A stored row in the route's shape: `{ updatedAt, prospects }`.
 * `draftPayloads` holds the raw draft payloads by year.
 */
function mapTeamProspects(row, draftPayloads = {}) {
  if (!row) return { updatedAt: null, prospects: [] };
  const landings = row.landings ?? {};
  return {
    updatedAt: new Date(row.fetched_at).toISOString(),
    prospects: listProspects(row.prospects).map((prospect) =>
      mapProspect(prospect, landings[String(prospect.id)], draftPayloads),
    ),
  };
}

module.exports = {
  repairMojibake,
  pickCurrentClub,
  mapProspect,
  mapTeamProspects,
  listProspectIds,
  listDraftYears,
  readDraftStartDate,
};
