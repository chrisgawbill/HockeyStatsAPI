# API-OPENAPI-01 — OpenAPI spec for every route the web app calls (backend)

Copied from HockeyStatsWebApp `docs/tickets/API-OPENAPI-01.md` (main at
93ce923). Delivery rules: the WebApp's `docs/agent-development.md`.

**Status:** ACTIVE (implemented on `feature/openapi-spec`, pull request open;
not merged, not deployed).

**Origin:** Front end architecture review, Product Owner picks of 2026-12-19,
gap 6 ("API responses are trusted as typed, and mapping lives in two styles",
option B). Needed before the web app's ARCH-12.

**How the work is built (Product Owner):** reusable code, no spaghetti code;
behavior does not change unless the ticket says so. **Delivery:** its own PR,
one squashed commit authored as Chris, with no AI or co-author lines; the
Product Owner merges.

**Goal:** HockeyStatsAPI publishes an OpenAPI 3.1 description of its routes
and checks it in tests, so the web app can generate its types from the real
contract.

**Dependencies:** none.

**Product Owner checkpoint:** where the spec is served (answered below:
behind the diagnostics key, not public).

**Decisions:**

- 2026-12-19, Product Owner: gap 6 option B, generate types from an OpenAPI
  spec in HockeyStatsAPI.
- 2026-12-20, Product Owner: `GET /openapi.json` is served only with the
  `x-diagnostics-key` header, like `/health`. The committed file is the
  copy the web app pins.
- 2026-12-20, Product Owner: the spec is built from JSDoc `@openapi` blocks
  on the routes with swagger-jsdoc (schemas in YAML component files), and a
  check fails when the committed file is out of date.
- 2026-12-20, Product Owner: the raw NHL payloads the API passes through
  (boxscore, landing, the corsi, faceoff and team summary reports) describe
  and require the fields the web app reads; other fields are allowed
  everywhere, so NHL additions do not break the check.
- 2026-12-20, Product Owner: the spec's version is package.json's, bumped
  to 2.5.0 for this release.

**Scope:**

- An OpenAPI 3.1 document covering every route the web app calls (reads,
  favorites, players, reports, push, auth, diagnostics), with response and
  request schemas, and errors.
- Served at `/openapi.json` (diagnostics key) and committed in the repo.
- A contract test that validates responses against the document, so the
  spec cannot drift.

**Exclusions:** no route or response changes. `POST /python-service` is not
documented: the web app has a client for it in `lib/genAIHandler.ts`, but
nothing calls that client. Routes only the notifier or cron jobs call
(dispatch, poll, notifier events) and routes the web app does not call
(rivalries, rink quest) are left out.

**Acceptance:**

- Every web app route is in the document with its schemas.
- The contract test fails when a response stops matching.

**Verify:** `pnpm test` (includes the contract test and the
committed-file check); `pnpm openapi:check`.

**Evidence:**

- 2026-12-20: `pnpm test` 307 pass, 0 fail (1 skipped, as before). Every
  response from the route tests is validated against the document; the
  6 tests whose stub services returned placeholder or partial values now
  return real shapes (4), or opt out with `contract: false` where they only
  check wiring (2).
- 2026-12-20: renaming `gameState` in the schedule mapper fails 5 tests
  with `must have required property 'gameState'`.
- 2026-12-20: Redocly CLI lint: no structural errors; it flags only the
  missing `servers` entry and the recommended `operationId`s, both left out
  on purpose.

**Release follow-ups:** after merge and deploy, the web app's ARCH-12 pins
`openapi/openapi.json` from main as `react/openapi/hockeystats.json`.
