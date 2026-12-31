# CTO Roundtable Website

## Stack
- **Framework**: Nuxt 4 (Vue 3, TypeScript)
- **UI**: Vuetify 3, custom dark theme (#111 background)
- **Database**: Neon Serverless Postgres via `@neondatabase/serverless`
- **Analytics**: PostHog
- **Deployment**: Google Cloud Run (europe-north1) via Artifact Registry
- **Linting**: Biome
- **i18n**: `@nuxtjs/i18n` v10 for the member portal (nb, en, sv)
- **Design**: Pencil.dev (`design/design.pen`)

## Development

```bash
npm install
npm run dev        # starts Nuxt dev server via openlogs
npm run build      # production build
npm run preview    # preview production build
```

### Logs (openlogs)

The `dev` script runs via `openlogs` which captures all output to `.openlogs/`. To read logs:

```bash
# Clean text logs (no ANSI codes) — best for reading
cat .openlogs/nuxt-dev.txt

# Latest run (any command)
cat .openlogs/latest.txt

# Raw logs (with ANSI codes)
cat .openlogs/nuxt-dev.raw.log
```

Logs are per-run with timestamps (e.g. `nuxt-dev.2026-03-28T13-26-17Z.txt`). The `nuxt-dev.txt` symlink always points to the latest dev server run. The `.openlogs/` directory is gitignored.

### Persona e2e (who sees what)

`e2e/preview.sh up|test|publish|down` runs the built portal on a Neon branch of
production and walks it as each kind of member (screenshots, video, and an
access matrix of every member API route). See `e2e/README.md`. Run it before
merging anything that changes who can see what, and add a persona to
`e2e/support/personas.ts` when the code starts checking a new group (a new
`invest-N`, a new role). Never point it at production: the guard refuses.

### Mutation gate (the pure rules)

When a change touches a pure, unit-tested file (`server/utils/voteRules.ts`, the
pure functions in `server/utils/dealRounds.ts`), run Uncle Bob's mutator on it
before the PR: it plants small bugs (`>` to `>=`, `+` to `-`) and reports each one
the tests did not catch. The `ub-mode` skill in the cto-roundtable plugin installs
the tools at pinned commits; with them in `~/.cache/ub-tools`:

```bash
COV='mkdir -p coverage && node --test --experimental-strip-types --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info tests/unit/*.test.ts'
~/.cache/ub-tools/crapper/crapper --coverage-command "$COV" server/utils/voteRules.ts
~/.cache/ub-tools/mutator/mutator --use-existing-coverage --test-command "npm run -s test:unit" server/utils/voteRules.ts
```

A survivor is a missing test unless it is equivalent (cannot change behaviour).
Known equivalent ones, so nobody forces a test for them: `voteRules.ts`
`lot ?? 'tie'` and the `present: 0` initial counts; `dealRounds.ts` `b ?? null`
and the `turnout: 0` initial tally. Both files run in about 5 seconds the first
time and 1 to 2 after (it is differential). `.metrics/`, `target/` and
`coverage/` are ignored.

## Architecture

### Server API routes (`server/`)
Database credentials and sensitive tokens live in **private** `runtimeConfig` (never exposed to the browser). API routes in `server/api/` handle all DB queries.

- `server/utils/db.ts` — Neon connection helper, and `setActor(sql, who)`: the first statement of every write transaction, so Neon's audit triggers name the writer (`portal:<person id>`; ctoroundtable-hq migration 046 and `security.md` "Audit trail")
- `server/api/members.get.ts` — GET /api/members (from Postgres)

### Client pages (in `app/`)
- `app/pages/index.vue` — Home page, uses `WhoAreWe` component
- `app/pages/investment.vue` — Portfolio companies
- `app/pages/members.vue` — Legacy hardcoded member list
- `app/components/WhoAreWe.vue` — Member list with two-line layout, calls `/api/members`

### Auth (member portal sign-in)

Two ways in, one session. Both end in `issueSession(event, personId, name)`
(`server/utils/session.ts`): a stateless 30-day `ctr_session` cookie plus its HMAC
(`ctr_session_sig`, keyed by `SESSION_SECRET`). The payload carries `iat` (issued
at), so a sensitive step can ask for a recent sign-in. Cookies issued before `iat`
existed count as old.

- **Magic link** (the anchor, always there): `POST /api/auth/request` mails a
  15-minute one-shot token (`auth_tokens`). `GET /api/auth/verify` consumes it and
  redirects to `/member?via=link`. The request answers before it does any member
  work (rate limit, token, mail run un-awaited), so members and non-members get the
  same answer in the same time. The link host comes from `config.siteUrl`, never
  the Host header.
- **Passkeys** (an option): SimpleWebAuthn v13. Helpers are in
  `server/utils/passkeys.ts`, routes under `server/api/auth/passkey/`. Tables:
  `webauthn_credentials` (hq migration 022) and `webauthn_spent_challenges` (027).
  - *Adding one*: on `/member/security` (nav "Innlogging"), and as a one-time
    onboarding step right after a mail sign-in (`?onboarding=1`; "Ikke nå" stops it
    and the nudge on that browser). Adding needs a session issued in the last 10
    minutes (`REAUTH_WINDOW_MS`, else 403 `{code:'reauth'}`). The cap is 10 per
    member (409 `{code:'limit'}`). Every new passkey mails the member (Resend,
    fire-and-forget), so one added from a stolen session gets noticed. The page
    names the account ("for <name> (<email>)") before anything is bound to it.
  - *Signing in*: "Sign in with passkey" on the login card, or the email field's
    autofill (conditional UI; restarted on an expired challenge and on returning
    to a stale tab).
  - *Challenges*: a 5-minute `ctr_webauthn` cookie (httpOnly, strict, HMAC over
    `'webauthn-challenge:' + body` with `SESSION_SECRET`), bound to purpose and,
    for registration, the person. Every verify records sha256(challenge) in
    `webauthn_spent_challenges` and refuses a second use, so each challenge is
    one-shot. Expired rows are purged opportunistically.
  - *Checks*: rpID is `config.siteUrl`'s host without `www.` (`ctoroundtable.no`,
    so a passkey works on both hosts). Accepted origins are siteUrl and its
    www/apex twin. In production an empty siteUrl makes the passkey routes 500
    instead of trusting the Host header. User verification is `required`. The
    counter must move forward (synced passkeys report 0, which is allowed). The
    userHandle must name the owner. Credential ids over 1366 characters are
    refused. Every login failure gets the same 401. Members list, rename and
    delete only their own passkeys.
  - *Audit*: one JSON line per event on stdout (`{"audit":"passkey","action":...}`:
    registered, renamed, deleted, login_ok, login_failed with a reason). These
    hold person and credential row ids only, and Cloud Logging keeps them.
  - Losing a device costs a mail: sign in by link, then delete the passkey.

**The login gate is `server/utils/membership.ts`**: `getPortalAccess(personId)`,
`isPortalMember(personId)` and `findSignInPerson(email)`, over the pure rule in
`server/utils/portalAccess.ts` (pinned by `tests/unit/portal-access.test.ts`). Two levels:
- `member`: an active person in a chapter group (see Chapters below). The whole portal.
- `investor`: a pensjonist (`retired`) in an SPV (a group with an `invest_phase`), Snorre
  2026-11-06. The invest part only: overview (own status, groups, standing vote), Caser and
  votes, the CTORI offering, investor updates, passkeys. The `/api/member/` middleware
  refuses every other member route with 403 (`LEVEL_API_PREFIXES`, deny by default);
  the nav and a page guard in `layouts/member.vue` only follow. `isBoardMember` and
  `isCommitteeMember` require `active`, so a group left over after retiring grants nothing.
  SPV vote rosters and pipeline digests include `retired` members.
- `retired`: any other pensjonist who was in a chapter: the overview, Innlogging and the
  open CTORI offering (page, deck, FAQ, questions, the interest answer, the banner and the
  "CTORI 4" nav item), so a pensjonist can join the next SPV (Snorre 2026-12-04, ctori-4
  dc-172 G8: "Det MÅ være tilgang for dem"). Nothing of cases, votes or investor updates:
  the session never sets `isInvestor` / `canSeeCases` for them, and the middleware 403s.
- Every pensjonist (`investor` or `retired`) can apply to become active again from the
  overview (`RejoinCard`, `/api/member/rejoin`, `server/utils/rejoin.ts`): a pending
  `join_requests` row to their chapter group (`internal_notes` starts `Rejoin:`), and a mail
  to every active `styret` member. One open application at a time. The board decides and
  accepts by hand (person `active`, request `accepted`); styremøte prep reads new
  join_requests, so it is on the agenda too. e2e: `e2e/rejoin.spec.ts`.
Every way in uses the gate: the magic-link request, passkey login, the
`/api/member/` middleware on every request, and `/api/auth/session` (a session
that fails the gate is reported as signed out). So a session lives exactly as long
as its holder could get a new one. Widening who may sign in is a change to
`portalAccess.ts` only. A sign-in request from a known person the gate refuses logs
`{"audit":"signin","action":"refused","personId","status"}` (the page answers the same
either way, so this is the only trace). Routes under `/api/auth/` are outside the middleware and must call the
gate themselves (`requirePortalSession` in `server/utils/passkeys.ts`).

**Known gaps (follow-ups, from the passkeys security review, 2026-10-15):**
- Deleting a passkey does not end sessions already issued with it. Sessions are
  stateless; the fix is a per-person `sessions_valid_after` or a sessions table
  ("sign out everywhere"). Never write copy that promises otherwise.
- There is no `frame-ancestors 'self'` yet. It belongs site-wide in
  `nuxt.config.ts` routeRules (anti-framing, and it stops a cross-site page from
  clobbering the challenge cookie).
- `attestationType: 'none'` and no aaguid stored: accepted on purpose.

### Member portal languages (i18n)

The member portal (`/member/**`) speaks Norwegian (`nb`, default), English (`en`) and Swedish (`sv`) through `@nuxtjs/i18n` with `strategy: 'no_prefix'`, so URLs do not change. The public site is not translated.

- **Messages** live in `i18n/locales/{nb,en,sv}.json`, grouped per page: `nav.*`, `layout.*`, `auth.*`, `common.*` (words used by several pages), `member.<page>.*`. The three files have identical keys. When you add a string, add it to all three. The Swedish texts were machine-drafted and want a native check.
- **In a page**: `const { t, n } = useI18n()` and `t('member.page.key')`. Whole sentences go in one key with named interpolation (`{name}`). Plurals use `t(key, count)` with `singular | plural`. Bold or links inside a sentence use `<i18n-t>` with slots, never `v-html`. Labels in script arrays must be resolved in a `computed`, or they won't follow a language switch.
- **Dates** go through `useLocaleDate()` (`formatDate(value, 'long' | 'short')`, `format(value, options)`): nb-NO, en-GB or sv-SE, always `Europe/Oslo`. Do not hard-code `'nb-NO'`.
- **Which language** (`app/composables/useMemberLocale.ts`, applied in `app/layouts/member.vue`):
  1. The member's own choice from the switcher (`MemberLocaleSwitcher.vue`, cookie `ctr_locale`, one year).
  2. Otherwise, after sign-in, their chapter (`chapters` on `/api/auth/session`): Swedish chapter only means `sv`, everyone else gets `nb`.
  3. Otherwise, on the login card, the browser language, or English if it names none of ours.

  The module's own browser detection is off because it would write the cookie on the first visit and hide the chapter default.
- **Not translated**:
  - the board-only pages (`/member/board/**`, `/member/activity`, `BoardProtocolPanel`, `BoardMeetingDoc`), which hold the Norwegian association's board documents;
  - messages that come from the server (API errors, the onboarding prompt);
  - survey content stored in the database. The page around a survey follows the visitor's language, and the questions stay in the language the survey was written in.

### Chapters: Norway and Sweden

The network has two chapters, and a chapter is a group, not a column (`server/utils/chapter.ts`): `no` = `cto-roundtable`, `se` = `roundtable-sweden`. They run separately (board vedtak 6, 2026-08-20); offers and the investment side are shared. Decision: `decisions/sweden-portal-scope.md` in the members-portal project; research: `ctoroundtable-hq/expansion/sweden/portal-segregation.md`.

- **Who gets in**: an active person in either chapter group, plus pensjonister in an SPV at the investor level (see the login gate above). Swedes become `active` when Snorre says so; while they are `prospect` nothing changes.
- **Never add a Swede to `cto-roundtable`.** The public directory (`/api/members`), the `alle@` alias, the `#roundtable` Slack sync and the `/sweden` "sitting CTOs" count key on that group and must stay Norwegian.
- **The session** carries `chapters`. The `/api/member/` middleware puts them on `event.context.chapters` and refuses `NORWAY_ONLY_API_PREFIXES` (AI onboarding) to a session without `no`.
- **A Swedish-only member** gets the Swedish nav and `/member/sweden` (overview: the chapter's evenings by `events.group_id`, its surveys, its channel) and `/member/sweden/faq`; `/member`, `/member/faq` and `/member/onboarding` redirect there. A member in both chapters gets the Norwegian portal plus a "Sverige" entry.
- **Shared pages, per chapter**: a hosting offer carries its chapter (`event_locations.group_id`, hq migration 025; a two-chapter member picks); the open-to-work list spans both chapters and marks Swedes; the board member report (`/member/activity`, nav "Medlemmer (styret)": pensjonister with their `retired_at` first, then active members with roles, member since and activity) has a chapter switch (Norway default).
- **Data that is Snorre's, not code's**: who is `active`, Oliver's Swedish membership, `roundtable-sweden.slack_channel`, a Sweden email alias, the Stockholm `events` rows.

### Undersøkelser etter arrangement (`/member/surveys`)

A short survey tied to an `events` row, answered in the portal. The board (`styret`, `requireBoard`) creates one per event from the default template, or as a draft to edit first. It can open, close and reopen the survey and set a deadline (`closes_at`). Members of the event's group (`events.group_id`) answer it and can edit their answer while it is open. A `roundtable-sweden` event gives an English survey. Results: the board sees everything, with text answers and names (a small circle that shares in trust, and the page says so). A respondent sees aggregates only, after answering. Answers are validated against the question schema in `server/utils/surveys.ts` on every write, and questions lock once the first answer is in. Tables: `event_surveys` and `event_survey_responses` (`ctoroundtable-hq/infrastructure/db/migrations/023_event_surveys.sql`). A banner on `/member` points at open surveys the member has not answered.

### Admin API for agents (`/api/admin/**`, the `ctr` CLI)

Machine access to portal data for agents on the boxes, so nothing automatic needs a
browser session or the shared `INGEST_API_KEY`. Each agent has its own bearer token
(`ctr_` + 43 base64url chars), owned by a board member who answers for it. Only the
token's sha256 is stored (`api_tokens`, hq migration 026), so a request is a hash
lookup. Scopes: `events:read`, `events:write`, `surveys:read`, `surveys:write`, and for
deal votes `deals:read`, `deals:write`, `rounds:write`, `comments:read`, `digests:write`,
`qa:read`, `qa:write` (hq migration 032), and `comments:write` for an agent's comment on a
case document (hq migration 056). The general meeting needs no scope (below):
`meetings:read`/`meetings:write` from hq migration 047 are still allowed by the CHECK but
unused, and no login can ask for them.

- **The gate** is `requireApiToken` in `server/utils/apiTokens.ts`, checked on every
  request: not revoked, not expired, the owner an active `styret` member right now
  (leaving the board disables every token you answer for), and the route's scope.
  `deals:read`, `comments:read`, `qa:read` and `comments:write` (`COMMITTEE_SCOPES`) also need the owner
  in `current-komite` (dc-61 H2, 2026-10-30): they read every case, named ballot and
  comment across the SPVs. The device approval and the mint script refuse them for an
  approver or owner who is not on the committee.
  Any token problem is the same 401 `Unauthorized`; a missing scope is a 403, and so is
  a committee scope on a token whose owner is not on the committee.
- **Every route uses `defineAdminRoute({ GET: { scope, handler }, ... })`**. Route files
  have no method suffix, so a wrong method is an authenticated, logged 405 rather than
  a silent fall-through. `server/api/admin/[...].ts` logs and 404s everything else.
- **Audit**: every `/api/admin/` request, refusals included, is one row in
  `api_audit_log` (`server/utils/audit.ts`). The row holds the token, owner, method,
  path, scope, target, status and a small `summary` (refusal reason, counts, dryRun).
  It never holds the token, a response body, or a member's free text. A trigger refuses
  UPDATE, DELETE and TRUNCATE.
- **Routes**: `whoami`, `events`, `events/import` (one finished Luma event: upserts
  `events` on `luma_event_id` and writes `event_hosted`/`event_attended` with the
  track-event-attendance dedup keys; only the two network calendars), `deals`, `deals/:slug`, `deals/:slug/documents/:key`, `deals/:slug/rounds`, `rounds`, `rounds/:id` and its actions, `comments`, `deals/:slug/digests`, `pipeline-digests` and its actions, `questions`, `questions/:id`, `questions/:id/answers`, `answers` (see Caser below), `surveys` (list, create), `surveys/:id` (show; PATCH
  close/reopen only), `surveys/:id/results` (names and free text only with
  `?texts=1`), `surveys/sweep` (`sweepPastEventSurveys`, `?dryRun=1`). The survey
  routes call the helpers in `server/utils/surveys.ts` and have no SQL of their own;
  `admissions/count-due` (see Opptak Sverige); the `meetings/**` routes likewise call `server/utils/generalMeetings.ts` (see Årsmøte below).
- **CLI**: `ctr`, in Rust, in its own repo (cto-roundtable/ctr-cli), `--json` everywhere.
  `ctr login` (device flow below) or env `CTR_API_TOKEN`; `CTR_API_URL`. The daily job
  on the cto-roundtable box (`members-portal-daily`, 06:00) is
  `ctr events import-luma && ctr surveys sweep` (import first: surveys go only to
  attendees). The old Node `cli/ctr.mjs` is gone.
- **Getting a token: the device flow** (RFC 8628 shape, `server/utils/deviceAuth.ts`,
  table `device_authorizations`, hq migration 029). The agent calls
  `POST /api/auth/device/code` with `{client_name, scopes}` and prints the `user_code`
  and `/member/device?code=…`. A `styret` member signed in within the last 10 minutes
  (`REAUTH_WINDOW_MS`) checks the name, scopes and IP there and approves or denies. The
  agent polls `POST /api/auth/device/token` (`authorization_pending`, `slow_down` under
  5 s, `expired_token`, `access_denied`, `invalid_grant`) and gets the token once. The
  `api_tokens` row is created at that pickup, owned by the approver, for 90 days, so the
  plaintext never sits anywhere in between. Codes live 10 minutes, at most 5 pending
  per IP. Only sha256(device_code) is stored, and every step (code, view, approve,
  deny, every poll) is an `api_audit_log` row.
- **Break-glass only**: `scripts/mint-api-token.mjs mint|list|revoke` with `DATABASE_URL`,
  for when the device flow is unavailable. Normal agents use `ctr login`.
  The token is printed once and revoked, never deleted. Revoking is still done here.

### Styremøter and årsmøter (`/member/board`)

One board-only list from `board_meetings`, told apart by `kind` (hq migration 058): `board`
(numbered) or `ordinary` / `extraordinary` (an årsmøte held outside the portal, no number).
An årsmøte run in the portal is the other thing, `general_meetings` (see Årsmøte below).
Names and labels: `app/utils/boardMeetings.ts`. The folder name in ctoroundtable-hq decides the
kind (`scripts/board-meeting-files.mjs`, unit-tested); a name that does not say is skipped.

- Publish with `npm run sync:board-meetings -- <hq>/styret/møter --only <folder>`. Without
  `--only` every referat is rewritten, and one edited after its protocol was signed then
  shows as drifted.
- An årsmøte has no protocol panel, and issuing one is a 409: the PDF renderer makes a
  styreprotokoll. Its minutes are signed outside the portal, and the board files the signed PDF
  under the text (`BoardSignedMinutes.vue`, `POST .../meetings/:slug/signed-minutes`,
  `fileSignedMinutes`): same register and bucket, no rendered PDF (hq migration 059), a new upload
  is a new version. A PDF from Mobai signing carries encrypted face references, so it stays
  board-only.
- Locally, `BOARD_PROTOCOLS_DIR` keeps the files in a folder instead of GCS.

### Styreprotokoll (board minutes as signed PDF)

Styremøte 2 (20.8.2026), vedtak 4: minutes are issued as a PDF and signed by two,
møteleder plus one. The motivation is styreansvar, so the design optimises for
evidence rather than convenience.

- `server/utils/protocolMarkdown.ts` — referat markdown -> blocks, and picks the
  sections that make up the formal protocol (til stede, vedtak, action points).
  Refuses characters the PDF font cannot set instead of mangling them.
- `server/utils/protocolPdf.ts` — pdfkit renderer. Base-14 fonts on purpose; see
  the header comment for why embedding a font and why headless Chrome are both out.
- `server/utils/boardProtocols.ts` — issuing, listing, archive verification.
- `npm run render:protocol -- <referat.md>` — render a PDF offline, no database.

The register lives in Neon (`board_protocols`, `board_protocol_signatures`, see
`ctoroundtable-hq/infrastructure/db/migrations/018_board_protocols.sql`) and the
PDFs in the `cto-roundtable-board-protocols` GCS bucket. Issuing freezes a copy
of the referat and hashes it; `scripts/sync-board-meetings.mjs` warns when the
referat later drifts away from a protocol that has already been issued.

Signing itself happens outside the portal, with BankID in an external service.
The portal generates the PDF, holds the signed file that comes back, and records
who signed what and when. The generated PDF prints its content hash on every
page so an externally signed copy, whose bytes necessarily differ, still names
the register row it came from.

### Åpen for jobb (`/member/jobb`)

Members opt in as open to new opportunities; the default is not listed. Any
member can set or withdraw their own flag. The list of who is open is for the
investment cohorts (`invest-*`) and the board (`styret`) only, because founders
asking "do you know a CTO" come in through the invest side. The gate is
`requireOpenToWorkViewer` in `server/utils/openToWork.ts`, checked per request.
Table: `open_to_work` (`ctoroundtable-hq/infrastructure/db/migrations/021_open_to_work.sql`),
one open row per person, withdrawn rows kept as `closed` history.

### Caser: deal votes, Q&A and input (`/member/caser`)

A case is a deal as an SPV sees it before and during its vote. Built in steps
(V2 read-only case page, then Q&A, comments, the ballot, the committee digest
and the pipeline feed); plan and rules: `research/portal-deal-votes-plan.md`
and `decisions/2026-10-22-vote-model.md` in the ctori-4 project (huddle). Schema:
`ctoroundtable-hq/infrastructure/db/migrations/032_deal_rounds.sql`.

- **All case SQL is in `server/utils/deals.ts`.** Who sees a case is one SQL
  condition (`caseVisibleSql`), shared by the list, the page and the document
  download, re-checked on every request:
  - committee (`current-komite`, `server/utils/committee.ts`): every case in active
    work, investor-visible, with a round or invested in, drafts included, and the new
    leads (`incoming`);
  - members of the ACTIVE SPV (`network_groups.invest_phase = 'deploying'`): every
    deal in active work (`ACTIVE_STATUSES`: reviewing, waiting, to_be_voted,
    pending_transfer) or marked investor-visible that no SPV has invested in yet
    (the working pipeline; unreviewed leads are left out, dc-33 2026-10-23), and a
    case once a round for the active SPV is open;
  - members of an SPV that invested (`investments`): that company, always, whatever
    the visible flag or rounds say (dc-59 H1, 2026-10-30). A completed SPV (Invest 1,
    2) sees the companies it invested in and nothing of the working pipeline.
  Visibility comes from the person's own memberships only (`viewer.groupIds`). The
  board (`styret`) adds nothing to what anyone sees of investments, anywhere in the
  portal (Snorre, 2026-10-29 and 10-30); board-only are the admin pages (styremøter,
  protocols, Medlemmer (styret), formerly Aktivitet, API tokens). A case you may not see is
  the same 404 as one that does not exist. Seeing a case
  is not seeing its material: the blurb and the documents are shared only once the
  committee marks it investor-visible or a round has opened (`materialSharedSql`);
  before that a member sees name, stage, ansvarlig and date, and can ask and give input.
- **New leads** (status `incoming`, `LEAD_STATUS`) are the committee's only (Snorre,
  2026-10-30): `caseVisibleSql` opens them to the committee and shuts them for everyone
  else, whatever the visible flag, a round or an SPV says; the committee overview and the
  pipeline digest leave them out. `/member/komite` lists them in the folded "Nye leads"
  (`listLeads`: ansvarlig, contacted_how and the company contact, created, last activity
  and note, the first deal_event, the Slack channel). The committee moves one out of
  `incoming` there or on the case page through `POST /api/member/committee/leads/:slug`
  (`moveLead`): to reviewing, waiting or `rejected` ("Si nei": on the members' no list at once,
  `declined_at` = today, the visible flag dropped; Snorre 2026-11-11 replaced dc-64's `passed`:
  whether the founder knows is `founder_told_at`, never a status), with an
  optional note to `last_activity_note`, a `status_change` event, and
  `setActor(sql, 'portal:<person id>')` (`app.changed_by`) in the same transaction so
  `audit_pipeline_deals` names the person. Only from `incoming`; 403 for anyone off the
  committee, 409 once it has moved.
- **Ansvarlig** is the deal's CURRENT `lead` and `co_lead` rows in `deal_people`
  (`valid_to IS NULL`), read through `dealOwnerJoin` in `server/utils/deals.ts`, on the
  overview, the case page, `/member/komite`, the admin API and question routing; never
  `pipeline_deals.driver_person_id` or a file (Snorre, 2026-10-30). hq migration 042
  refuses a current lead or co-lead who has no row in `memberships`.
- **Documents** (`deal_documents`): versioned, never overwritten (a ballot attests
  to a hash). Shown raw material first, the committee memo last. Bytes are in the
  private bucket `cto-roundtable-deal-documents` (`infrastructure/tofu/storage.tf`;
  Cloud Run gets it as `NUXT_GCS_DEAL_DOCUMENTS_BUCKET`, since only `NUXT_` names
  override runtimeConfig at runtime), proxied after the case check
  (`/api/member/deals/:slug/documents/:id`). Vote protocols go in the same bucket.
  Locally, `DEAL_DOCUMENTS_DIR` points the same keys at a folder (ignored on Cloud
  Run and whenever a bucket is set).
- **Publishing** (`ctr deals publish`): `PUT /api/admin/deals/:slug/documents/:key`
  uploads a version (same bytes as the current one change nothing), and
  `POST /api/admin/deals/:slug/rounds` creates a DRAFT round (`server/utils/dealRounds.ts`):
  the proposal and the current version of each named document are snapshotted and
  hashed into `bundle_sha256`, which every ballot attests to. The rules (A+, 48 h,
  2/3 of yes + no, choices to the committee only) are the server's, never the caller's.
- **Q&A** (`server/utils/dealQuestions.ts`, `deal_questions` / `deal_answers`): a
  member asks on the case page; the `deal-qa` job on the box claims the question
  (`PATCH /api/admin/questions/:id` `agent_working`, a compare-and-set), answers from
  the deal's investor pack with sources, or routes it to the deal's current lead
  (`deal_people`); the lead or a co-lead answers on the case page. The ANSWER is shown
  to everyone who can see the case, but its `sources` (investor-pack quotes) only once
  the material is shared with them (Snorre, 2026-10-29); WHO ASKED only to the
  committee, never in the admin API. An agent answer is labelled as unchecked until the owner or a committee member
  confirms it; a correction supersedes it. The asker gets a mail when it is answered
  and the owner when a question is routed to them (`server/utils/mail.ts`).
- **Comments** (`server/utils/dealComments.ts`, `deal_comments`): input that does not
  count as a vote (comment, objection, suggestion, question for the founder, "I know
  them"). Named to the committee, hidden from every other member (the board included): a
  member sees only their own and can withdraw it (the row is kept). Nothing is sealed
  in the database (decision 2026-10-22 §5, which replaced the plan's anonymous
  comments). The digest agent reads them with names.
- **Commentable documents** (`/member/caser/<slug>/dokument/<key>`, hq migration 056; Snorre
  2026-12-17: "commentable pitch deck as we did with our own tool, where both humans and agents
  can comment"). A PDF in "Materialet" (a founder's `deck`, the memo) opens here instead of as a
  file (the raw file is the row's download icon and the toolbar's). The pages are drawn in the
  browser with pdf.js (pinned `pdfjs-dist`, its worker, no text, annotation or scripting layer)
  into JPEGs, and `DocumentViewer` frames a page of ours with them (`app/utils/pdfPages.ts`,
  its `html` prop): the founder's bytes never reach the frame. The frame script for pins is ours
  too (`pdfPinsScript`), not the review-kit bridge, which pins to a block and would put every pin
  in a picture's corner; it speaks the bridge's `{hb: 1}` protocol, so `InvestDeckCommentLayer`
  (with `kinds`, `kindPrefix`, `visibilities`, `unit="page"`) and `useCaseDocumentComments`
  (the shape of `useDocumentComments`) run it unchanged. A pin is a `deal_comments` row with
  `document_id` (the version), `page` and `target.point` (% of the PAGE), so it is input on the
  case like any comment: the committee sees every thread with names, a member only their own,
  in the case's input list too (with its place); nothing is "for alle" on a case. Only the
  committee replies (`kind 'reply'`, `parent_id`; `/api/member/deals/:slug/comments/:id/reply`).
  An agent posts with `POST /api/admin/deals/:slug/documents/:key/comments` (`comments:write`,
  a committee scope; `{body, page?, point?: {x, y}, kind?, version?}`): `by_kind 'agent'`,
  `agent_ref` = its token's name, `api_token_id`, no person, shown labelled "Agent" to the
  committee only. Gate: `requireCaseDocument` (the case, then `materialShared`, then the key),
  rules pure in `server/utils/caseDeckRules.ts` (`tests/unit/case-deck.test.ts`), SQL in
  `server/utils/dealDocumentComments.ts`. e2e: `e2e/case-deck.spec.ts`. Not yet: words on a PDF
  page cannot be selected (images), and pins on an older version are listed, not drawn.
- **Digests** (`server/utils/dealDigests.ts`, `deal_digests`): the `deal-digest` job
  reads comments with names (`GET /api/admin/comments`) and posts a summary with
  themes, new information and questions for the founder
  (`POST /api/admin/deals/:slug/digests`). The committee's digest shows on the case
  page for staff; an `spv` digest ("what we heard") shows to everyone who can see the
  case and has its material (it is free text that may quote the pack, so it is
  withheld until then, Snorre 2026-10-29; the pipeline-digest source leaves it out too). `/member/komite` (committee only) lists every case in active work with what
  waits for the committee: questions with the owner, agent answers to confirm, new
  comments since the last digest, questions still with the agent (zeros shown), the
  vote, and the newest digest, grouped like the overview.
- **The overview** (`/member/caser`, `listCaseOverview`) is the one list of cases, and
  it is always the MEMBER view, the committee's own memberships included (the
  committee's view is `/member/komite`). Sections: decided, being carried out
  (`pending_transfer`); under review now (an open vote, `to_be_voted`, or
  reviewing/waiting with activity in the last `INACTIVE_AFTER_DAYS` = 56 days, on
  `last_activity_at`, else `updated_at`); inactive (folded); what the member's own SPVs
  invested in (`investments` joined to their memberships, one tag per SPV, newest
  `investments.invested_at` first, sortable by last activity or name, filterable by
  SPV, each row linking to `/member/updates/<slug>`); on request the newest
  `DECLINED_OVERVIEW_ROWS` (5) noes and "Se alle (N)". `/member/pipeline` redirects here. The actions (ask, object,
  "I know them", "Jeg er inhabil") live on the case page, in their sections, never on
  the list.
- **Every no** (`/member/caser/nei`, `listDeclined` in `server/utils/deals.ts`,
  `GET /api/member/deals/declined`, Snorre 2026-11-11): every deal in `DECLINED_STATUSES`
  (`rejected`: we said no; `missed`: they did, or the round closed) that no SPV invested in,
  with or without a slug, newest first by `declined_at`, else `created_at` ("Kom inn <år>").
  Name, status, category, reason, year, ansvarlig. Columns from hq migration 048:
  `decline_category` (`ticket_size`, `they_declined`, `missed_round`, `not_a_fit`,
  `company_dead`; a ticket-size row is marked so it cannot be missed), `decline_reason` (one
  member-safe line), `declined_at`, `founder_told_at` (not shown). Search on name and
  reason, filter by year and category, in the browser (`app/utils/noList.ts`, pure, pinned
  by `tests/unit/no-list.test.ts`). Who sees it: the same people as the overview's "Sagt
  nei til", a member of the SPV deploying now (as a member, the committee too); anyone else
  gets `rows: null`. A row links only when the case rule opens it for the viewer; the
  others are listed, not linked, and never carry a blurb or a round.
- **Follow-up page**: the case page of an invested company (status `invested`, or an
  `investments` row) follows up instead of reviewing: a link to its investor updates,
  no vote, no "Jeg er inhabil", no objection chips. Q&A becomes "Spørsmål om status"
  and input "Oppfølging" (kinds shown as follow-up idea, I can help, other; stored as
  032's `suggestion`, `signal`, `comment`), with the same routing and visibility.
- **Nav**: "Caser" always opens the member view. The committee gets two sub-items,
  "Som medlem" and "Komiteen". There is no "see as another role" (Snorre, 2026-10-30).
  Sub-menus start folded and open on one of their pages or with their chevron.
- **"Jeg er inhabil"** (`server/utils/dealConflicts.ts`, `deal_conflicts`, hq migration
  033, mandate §9, dc-33 H3): a member declares a conflict on a company on its case
  page (also linked from each feed row). It freezes into the roster when a round
  opens (`freezeRoster`), and then the member can only vote blank there. It can be
  withdrawn until a round is open. The committee sees who declared.
- **Pipeline digest** (`server/utils/pipelineDigests.ts`, `pipeline_digests`, hq
  migration 033, dc-33 H4): every second Monday the box job reads
  `GET /api/admin/pipeline-digests/source` (stages, dates and event KINDS, never the
  committee's event text), an agent drafts, and the job posts it. For the first four
  weeks a committee member approves each draft on `/member/komite` (optionally
  edited); once the group's first approved digest is 28 days old, new drafts are
  approved on their own. The job then calls `.../:id/send` (the portal mails the
  group; marked sent before the first mail, so a retry never mails twice) and posts
  to Slack itself (`PATCH .../:id {slackRef}`). The newest sent one sits on top of
  the feed.
- **The vote** (`server/utils/dealRounds.ts`, `deal_rounds` / `deal_ballots` /
  `deal_round_notices`, protocol `server/utils/votePdf.ts`). A committee member opens a
  draft on the case page (or the job does, `PATCH /api/admin/rounds/:id`): the roster
  of the SPV group is frozen and the 48 hours start. A roster member votes yes, no or
  blank with one tap and can change until the deadline; every cast is a new row
  (append-only) attesting to the round's `bundle_sha256`, and the latest on-time one
  counts. **No member sees how anyone else voted while it runs** (komité 2026-11-03: people
  piled onto the first no): no live counts, no other choice, before or after voting.
  Everyone who sees the case sees the turnout (how many, never how), and the counts
  once the round is closed. The committee sees every choice by name and the counts,
  live, on the case page and through `deals:read` (dc-95 H1, Snorre 2026-11-07); the
  `rounds:write` responses (open, cancel, ballots) leave the counts out, since their
  owner may be on the board only. That is ONE switch, `ROUND_RULES.ballot`
  (`'choices_committee'`); `ballotVisibility()` maps it and `countsShown(r, asCommittee)`
  applies it, and every place a tally or a ballot leaves the server (case page, admin
  API rounds and ballots, notice mails) asks them. A round takes the switch when it
  opens. `'choices_hidden'` also hides the choices from the committee (who voted, never
  what); `'choices_board_only'` is the old rule (live counts to members too, dc-59 H3):
  set it back to open it up again. The ballots are always stored with their person
  (`deal_ballots`, `result_snapshot`), so the count and the protocol never depend on
  it. A standing `memberships.default_vote = 'blank'` counts as blank until the
  member votes: each member sets it on `/member` per SPV ("Hvis jeg ikke stemmer, regn
  meg som blank", `POST /api/member/default-vote`, audited by 032's trigger, never
  'yes'). It is frozen into the roster at open, so a change counts from the next vote;
  the committee's named list shows each member's setting and flags a change since. At the deadline `POST /api/admin/rounds/:id/close`
  computes 2/3 of yes + no, freezes `result_snapshot` (named) and renders the
  protocol PDF (who took part, NOT what they chose) to the deal-documents bucket.
  The portal sends every vote mail itself (`POST .../notify`: open, reminder,
  result with the protocol attached) and records each in `deal_round_notices`; the
  `deal-rounds` job only triggers it and records its Slack posts (`.../notices`).
  Mail and on-behalf ballots come in through `.../ballots` while the round is open.
  A banner on `/member` points at open votes the member has not cast.
- **Hovedbok** (`server/utils/dealLedger.ts`, hq migration 039, dc-39): CTORI4 pays 10%
  of the gain, 4 to the follow-up owner, 3 to the committee, 3 to the case drivers.
  The model is the round's group's `network_groups.incentive_model` (`incentive_models`,
  never a hard-coded slug); CTORI1-3 have none and keep no ledger. Drivers are the
  deal's current `lead` + `co_lead` rows in `deal_people`, the follow-up owner its
  current `follow_up_owner` row, the committee `current-komite` at close. `closeRound`
  writes the snapshot (`deal_rounds.ledger`) in the UPDATE that closes the round, and
  the 039 trigger checks it against `deal_people`. A passed CTORI4 vote with no lead or
  owner is a 409 `{code: 'ledger_incomplete', missing}`; the committee's close screen on
  the case page (`POST /api/member/deals/:slug/rounds/:id/close`) names them, written as
  `deal_people` rows in the same transaction. A close through the admin API records
  `recorded_by: null`. The committee-only Hovedbok panel shows each snapshot with its
  shares (equal, follow-up by months held from `deal_follow_up_months`, or the newest
  `deal_ledger_splits` row) and hands the follow-up over (close the row, open a new one,
  dated). Members never see any of it.
- **Mail**: every portal mail goes through `server/utils/mail.ts` (Resend). Without
  `RESEND_API_KEY` a local run logs instead of sending.
- **Admin API**: `/api/admin/deals` and `/api/admin/deals/:slug` (GET; PATCH sets
  `investorVisible` / `investorBlurb`), `deals/:slug/documents/:key` (PUT),
  `deals/:slug/rounds` (POST); `/api/admin/questions` (queue),
  `/api/admin/questions/:id` (GET; PATCH claim, release, route, close),
  `/api/admin/questions/:id/answers` (POST, the agent's answer), `/api/admin/answers`
  (answers since a time, for the nightly `qa-investors.md` sync); `/api/admin/rounds`
  (GET), `rounds/:id` (GET with roster, named ballots and notices; PATCH open),
  `rounds/:id/close`, `cancel`, `ballots`, `notify`, `notices` (POST),
  `rounds/:id/protocol` (GET, the PDF); `/api/admin/comments` (GET, with names),
  `deals/:slug/digests` (GET, POST); `/api/admin/pipeline-digests` (GET, POST),
  `pipeline-digests/source` (GET), `pipeline-digests/:id` (GET, PATCH slackRef),
  `pipeline-digests/:id/send` (POST); `deals/:slug/documents/:key/comments` (POST, an agent's
  comment on a document). Scopes `deals:read deals:write rounds:write
  comments:read comments:write digests:write qa:read qa:write`. The route list with request and
  response JSON is memory `votes/admin-api.md` in ctori-4; `ctr` calls only what
  it lists.
- i18n keys live under `deals.*` (and `nav.deals`).

### Årsmøte: the forening's general meeting (`/member/arsmote`)

The second kind of vote in the portal, next to the deal votes, and deliberately
separate from them: its own tables (hq migration 045: `general_meetings`,
`meeting_items`, `meeting_attendance`, `meeting_ballots`, `meeting_ballot_receipts`,
`meeting_secret_ballots`, `meeting_events`), its own util and its own gate. Design:
ctori-4 memory `votes/meeting-votes-design.md`; rules from the vedtekter § 5 and § 9.

- **All meeting SQL is in `server/utils/generalMeetings.ts`; the counting rules are pure,
  in `server/utils/voteRules.ts`** (no database, no Nuxt), unit-tested with `npm run
  test:unit`. The deal vote does not use them: `dealRounds.ts` is untouched, and
  `tests/unit/regression-deals.test.ts` pins its rule, counting and hash, checks the
  two agree on 2/3 for every yes/no pair up to 60, and fails if a branch edits a deal file.
- **Gates are the opposite of the deals'.** The board (`styret`, `isBoardMember`) creates
  and sets up a meeting; the chair the meeting elected (`chair_person_id`, set by the
  board, may be outside it) opens and closes saker, records attendance and the lot,
  during the session only. `current-komite` gets nothing here, and the board gets nothing
  extra on deals. A draft is the board's; a `trial` meeting (roster = `styret`, protocol
  marked PRØVE) is its roster's; a real one is every member of the Norwegian chapter. A
  Swedish-only member, anyone else: the 404 of a missing meeting.
- **Flow**: draft (board adds saker, each a PRESET: `majority` § 5.5, `two_thirds` § 9,
  `three_quarters` § 10, `three_quarters_present` § 5.2; ballot `open` or `secret`) ->
  "Lås manntallet" (active members of `cto-roundtable`, `persons.status = 'active'`, so
  pensjonerte are out; re-freezable until the session) -> announced (members see the
  saksliste, a banner on `/member`) -> in_session (members check in, "Jeg er til stede";
  the chair opens one sak at a time, members vote yes/no/blank while present, the chair
  closes it and the count is frozen with a sha256) -> closed. No window: live.
- **Counting**: "avgitte stemmer" = yes + no by default (blank is not cast, dc-76 H1);
  `count_base = 'yes+no+blank'` on the meeting switches it. A majority sak with yes = no
  is a `tie`: the server never draws; the chair draws lots in the meeting and enters the
  outcome and how (`/lot`), once, logged. A base of 0 is `no_votes`.
- **Secret ballots**: one final ballot per person, written as a receipt (who) and a
  choice with no person and no timestamp (what), in one transaction. Nobody sees who
  voted what in the portal or the API; the protocol lists who voted. Open ballots are
  named, append-only, latest counts until close, and shown with names after close.
- **Kontingent (§ 5.3)**: `requires_paid_dues` + `duesStatus()` is the hook; until the
  payment check exists, freezing a roster with it on is refused.
- **Protocol**: each closed sak has "Til referatet" text (`itemProtocolText`) and
  `GET /api/member/meetings/:id/protocol` renders the PDF (`server/utils/meetingPdf.ts`)
  from the frozen snapshots. Nothing here sends mail or Slack.
- **Admin API** (`/api/admin/meetings/**`, `ctr meetings`, ctori-4 item ctr-meetings):
  `meetings` (GET list, POST create), `meetings/:id` (GET; PATCH setup, chair, referent),
  `:id/items` (POST), `:id/items/:itemId` (PATCH), `.../withdraw`, `.../open`, `.../close`,
  `.../lot`, `:id/roster`, `:id/announce`, `:id/cancel`, `:id/session` `{action}`,
  `:id/attendance/:personId` `{present, reason}` (POST), `:id/protocol` (GET, the PDF).
  No scope (`scope: null`): any valid token whose owner is in `styret` right now; the
  board role decides, so the ordinary `ctr login` works (Snorre, 2026-11-03). Each route is a thin caller of
  the same generalMeetings.ts function as its member route, with the token's OWNER as the
  viewer (`meetingCall` in `server/utils/meetingsAdmin.ts`, which builds it with
  `meetingViewerForOwner`): `requireApiToken`
  already refuses an owner who is not an active `styret` member right now (401), and
  the viewer checks the board again. `current-komite`, members and outsiders get the
  401 whatever their scopes. **Nothing votes through the API**: no route casts a ballot, registers
  one on someone's behalf or checks the owner in, and a secret ballot is as unreadable
  here as in the portal. `tests/unit/meetings-admin.test.ts` pins that in the source,
  `e2e/meeting-admin.spec.ts` runs the gate and a whole meeting on the e2e branch.
  The audit `summary` holds the action and ids only, never a title, reason or note.
- **Logging**: every board and chair action is a `meeting_events` row, written in the
  same statement as the guarded UPDATE (`updateAndLog`), so a refused action logs nothing.
- i18n keys live under `meetings.*` (and `nav.generalMeeting`, board only; members come
  in through the `/member` banner).

### Opptak: member admission votes (`/member/opptak`, `/bli-medlem`)

**Ships dark behind a feature flag** (Snorre, 2026-11-19), the repo's first:
`runtimeConfig.admissionsEnabled` from env `NUXT_ADMISSIONS_ENABLED`, off unless `true`
(`server/utils/admissionsFlag.ts`, client `useAdmissionsFlag()` via `admissionsEnabled` on
`/api/auth/session`). Off: every admission route and page is 404 for everyone but `styret`,
`/bli-medlem` and `/api/apply/**` are 404, no nav item for members; styret can look (labelled
"Ikke synlig for medlemmer ennå") and close/cancel/lot, but starting a vote, opening
admission or casting a ballot is a 409 with that text. On: as below. Every route calls
`requireAdmissions(isBoard, 'read' | 'act' | 'manage')` first, pinned by
`tests/unit/admissions-flag.test.ts`. A new flag copies this file. Switch it on with an `env`
block in `infrastructure/tofu/main.tf` (next to `NUXT_SITE_URL`), applied with
`infrastructure/tofu/box-tofu.sh`.

Vedtekter § 4.1: the board assesses a candidate, the members vote. hq migration 050. All SQL
in `server/utils/admission.ts`; the rules are pure in `server/utils/admissionRules.ts` on top of
`voteRules.ts` (preset `majority` § 5.5, blank not cast, tie by the board's lot), pinned by
`tests/unit/admission.test.ts`. Its own tables (`admission_votes`, `admission_ballot_receipts`,
`admission_secret_ballots`); the årsmøte and deal tables are not touched.

- **The list is the existing register**, not a new table: `persons.status = 'prospect'` plus
  pending `join_requests`, oldest first. A vote hangs off a join_request; for a prospect with
  none, starting the vote creates one (`source 'manual'`, `invited_by` = the board member).
  Sweden candidates and a pensjonist's rejoin (§ 4.4) are listed but get no member vote.
- **Board** (`styret`): opens/closes admission per group (`network_groups.admission_status`),
  starts a vote for ONE candidate with a note to the members and a window (7 days default),
  can close early, cancel, and record the lot on a tie. **Members**: the active members of
  `cto-roundtable` frozen at start (sha256) vote yes/no/blank, secret and final (receipt +
  choice with no person). Nobody sees a tally while it runs, only the turnout.
- **The result**: counted when the window passes (on the next read, `finalizeDue`) or when
  the board closes it. Passed: join_request `accepted` + `resolved_at`; the person stays a
  prospect until the add-new-member step makes them active. Failed or no votes: `rejected`.
- **Apply while closed**: `/bli-medlem` (`POST /api/apply`, the /sweden form's shapes and
  rate limit) always stores the application; closed only changes what the page says.
- Nothing here sends mail or Slack. i18n keys under `admission.*` (and `nav.admission`).
  e2e: `e2e/admission.spec.ts` (needs hq 050 on the branch).

### Opptak Sverige: Sweden admission votes (`/member/sweden/admission`)

**Ships dark behind its OWN flag** (Snorre, 2026-11-22: Sweden can go live without Norway):
`runtimeConfig.admissionsSwedenEnabled` from env `NUXT_ADMISSIONS_SWEDEN_ENABLED`
(`swedenAdmissionsEnabled()` / `requireSwedenAdmissions(isManager, action)` in
`server/utils/admissionsFlag.ts`, the same policy as Norway's with a Sweden manager in the place
of styret; `swedenAdmission` on `/api/auth/session`, `useSwedenAdmissionFlag()`). Neither flag
reads the other. hq migration 051, on top of 050's tables.

- **Who**: an explicit list in `admission_roles` (group, person, role `voter` | `manager`, a
  `valid_to` ends a row), not "every member" and never derived from `activity_events`. Voters:
  the six founding members at the first Stockholm evening (2026-11-17); managers: Snorre and
  Oliver. Snorre votes from the Norwegian portal (he is not in `roundtable-sweden`). Editing the
  list is SQL for now (insert a row; set `valid_to` + `removed_by` to remove), audited.
- **Managers, not styret**, see the applicants (pending `join_requests` to `roundtable-sweden`
  from someone not in the group: membership decides, not `persons.status`), start a vote on one,
  close it early or cancel it. The roster is the current voters, active persons only, frozen at
  start (sha256), `admission_votes.roster_group = 'roundtable-sweden'`, `preset = 'two_thirds'`.
- **Ballot**: yes/no/blank plus an optional note (at most 2000), secret and final. The note is
  on the anonymous half (`admission_secret_ballots.note`: no person, no time). Managers read the
  notes with their choice and without an author, and only once the vote is closed
  (`notesVisible`); voters never. While it runs only the managers see the count (below).
- **Rule** (pure, `server/utils/swedenAdmissionRules.ts`, `tests/unit/sweden-admission.test.ts`;
  Snorre's answers 2026-12-01): yes / (yes + no) >= 2/3, blank not cast, no tie, and a quorum
  of `SWEDEN_QUORUM` = 1 ballot (no minimum turnout since Snorre 2026-12-04). Passed: join_request `accepted`; failed:
  `rejected`; no decision (below the quorum, or no yes or no; stored as result `no_votes`):
  the application stays `pending` and the managers can start a new vote
  (`swedenJoinRequestStatusAfter`; Norway's `joinRequestStatusAfter` still rejects). A vote
  cannot start with fewer active voters than the quorum. New members do not join the voter
  list. Becoming a member stays the add-new-member step.
- **Off the roster** (Snorre 2026-12-15, after a Stockholm member got "Page not found" on a
  running vote): an active member of `roundtable-sweden` (session chapter `se`) or a voter who
  is not on a vote's roster gets the outsider view (`swedenVoteAccess` / `outsiderView` in
  `swedenAdmissionRules.ts`): the candidate's name, state, window and turnout, and why they have
  no ballot. No managers' note, no applicant details, no counts, no notes. The list shows them
  the running votes only. Anyone else: the 404. The nav stays voters and managers.
- **Who has voted** (Snorre 2026-12-16: the managers chase the ones who have not): the managers'
  panel on a vote lists the frozen roster with who has voted, when and how (`rosterTurnout` in
  `swedenAdmissionRules.ts`), while it runs and after. Never the choice: it reads the receipts and
  hq 055's `admission_ballot_sources` (one append-only row per receipt: `portal`, or `slack` with
  the mark's permalink), never `admission_secret_ballots`. The portal writes its row in the cast
  transaction once 055 exists; the `sweden-slack-votes` job (hq `infrastructure/scheduler/`) turns
  a ✅/❌ on the vote's Slack post into a ballot and writes the `slack` row. A receipt without a row
  (cast before 055) shows "kanal ikke registrert".
- **The running count** (Snorre 2026-12-16: "i want to see the running yes and nos"): while a
  vote is open the managers' panel shows yes / no / blank and what it would decide if closed now
  (`liveCountVisible`, `runningCount`; `manager.live` on the vote, null when closed). Voters and
  outsiders see no numbers until it is closed. The cost (put to Snorre in the PR, 2026-12-16): with a handful of voters, the
  count beside the who-voted list lets a manager who looks between two ballots tell how the
  second voted. Notes stay closed-only. Norway's admission vote and the deal votes are unchanged.
- **Counting without a page view** (2026-12-27; Nils's vote closed 12-17 and stood uncounted for ten
  days): `POST /api/admin/admissions/count-due[?dryRun=1]` counts every vote, Norway's and Sweden's,
  whose window has passed (`finalizeDue`, `finalizeDueSweden`, the same count a page view triggers).
  No scope, like the meetings; it answers with vote ids only. The daily box job
  (`members-portal-daily`) calls it. A page view still counts at once.
- **The wall**: all Sweden SQL is in `server/utils/swedenAdmission.ts`, every query scoped to
  `roster_group = 'roundtable-sweden'`; every query in `admission.ts` is scoped to
  `'cto-roundtable'`, so Norway's list, finalize, close, cancel and lot never see a Sweden vote.
  The unit test pins both scopes and that each side's routes call only their own gate.
- Nothing here sends mail or Slack. i18n keys under `swedenAdmission.*` (and
  `nav.swedenAdmission`); shared words come from `admission.*`. e2e: `e2e/sweden-admission.spec.ts`
  (needs hq 051 on the branch and `NUXT_ADMISSIONS_SWEDEN_ENABLED=true` exported before
  `e2e/preview.sh up`).

### CTORI signup (`/member/invest/<slug>`)

A CTORI cohort is an **offering** (`invest_offerings`: `ctori-1` … `ctori-4`) and a
member's answer to it is one `invest_subscriptions` row per offering and person, moving
interest → committed → signed → paid (or declined). Schema: hq migrations 031, 041, 043, 049 and 052.
Design and plan: `research/portal-signup-mapping.md` in the ctori-4 project (huddle).
Built so far: step 3, the **interest** phase ("er du med, og omtrent hvor mye"), which
binds nobody, and steps 5 + 6, the **binding confirmation** with encrypted ID numbers (below).

- **All SQL is in `server/utils/invest.ts`.** Who sees an offering: every portal member
  in either chapter (decision D6) while it is `interest` or `committing`; only the
  investment committee (`current-komite`) while it is a `draft` (a preview, labelled as
  one). Anything else is a 404. The board (`styret`) is network only and gets nothing
  extra on investment pages (Snorre, 2026-10-29).
- **Amounts are data**: `amount_options` (50/100/200/300k for ctori-4, dc-32), plus
  `amount_min` / `amount_step` for "annet beløp" (ctori-4: at least 50 000, in whole
  10 000s). `parseInterestInput` validates every write against the offering; nothing is
  hard-coded. "Kanskje" is interest with `interest_level = 'maybe'`; "Nei takk" is phase
  `declined`. Wanting to know more is the online session (below), not part of the answer
  (Snorre 2026-11-12): picking "Kanskje" shows a line pointing at the session card. The form
  no longer asks "vil vite mer" and sends no `wantsInfo`; `parseWantsInfo` turns anything
  but a boolean into null and the upsert keeps the saved `wants_info` (COALESCE), so old
  answers keep it. Pinned by `tests/unit/invest-committee.test.ts`.
- **Prefill** comes from the CTORI1-3 import (hq `backfill/import-ctori-subscribers.mjs`):
  "last time" (offering, amount, holding name) and the holdings the member owns. A
  holding is linked to the answer only when they own exactly one. Names only: no org
  number, address, phone or national ID is read here.
- **Totals** shown to members are anonymous and hidden below 3 yes/maybe answers.
- **Documents** (the deck now; vedtekter, aksjonæravtale, mandat at tegning) are
  `invest_offering_documents`: versioned rows with the bytes in Postgres (an HTML deck
  is ~25 KB), never edited. Served by `/api/member/invest/:slug/documents/:key` with a
  `sandbox` CSP (no scripts, opaque origin, framed only by the portal). The page
  `/member/invest/:slug/dokument/:key` shows it in `DocumentViewer`
  (`app/components/document/`): one slide at a time (prev/next, arrow keys, a swipe, a
  counter that jumps, a full view; iPhone has no element fullscreen, so there it covers
  the page), and links in the document open in a new tab. The viewer fetches the HTML
  and frames a copy as `srcdoc` with `app/utils/documentFrame.ts` added: the frame is
  sandboxed WITHOUT allow-same-origin (opaque origin, no cookies or API), and a `<meta>`
  CSP lets only that script run (by nonce), the same policy the API serves less
  `sandbox`. Viewer and frame talk by postMessage (`dv: 1`, checked on `event.source`).
  A slide is `[data-slide]`, else `section.slide`, else `.slides > section`; a document
  without slides scrolls as before, and a non-HTML document is framed from the API as
  it was. Built for the CTORI4 deck; other pages may use it, none does yet (ctori-4
  decision 2026-10-30-deck-viewer-scope). The invitation links there, not to share
  links.
- **Questions: one thread from the deck to the FAQ** (hq migrations 043, 044, 054,
  `invest_document_comments`; all SQL in `server/utils/investComments.ts`; Snorre 2026-12-04:
  "come up with a really neat way of keeping this red thread of questions"). Every question
  or comment about an offering is ONE thread (a root plus the committee's replies, one level),
  whatever door it came in by, and moves along one line: asked -> answered -> shared with
  everyone -> in the FAQ. Its PLACE stays with it: a spot on a slide (`document_id` + `slide`,
  `anchor`, `target`, `quote`), a document as a whole (`document_id`, no anchor), an FAQ item
  (`faq_item_id`, "Spør om dette"), or the offering in general (neither). `offering_id` is on
  every row (054's trigger fills it from the document, FAQ item or root, and keeps a reply on
  its root's place). On a document, a thread is written on the CURRENT version and stays tied
  to it ("written on version 1"); the slide is a `<section id>` of that version (checked on
  write; the outline is parsed per sha256) or a slide's number. The WRITER chooses who sees it
  (044): "bare komiteen" (`public` false, `DEFAULT_VISIBILITY`) or "alle" (`public` true on the
  root: every member who can see the offering, with the writer's name while
  `PUBLIC_SHOWS_AUTHOR`). The committee (`current-komite`, `isDocumentCommentReader`) sees every
  thread with names and is the only one that replies, privately or "for alle"; a public reply on
  a committee-only question shows the question and that reply to every member, without the
  asker's name. A member sees their own threads and never which committee member replied. The
  rule is ONE SQL condition (`threadRows`), the same for every place, so the reply, "for alle"
  and withdraw routes (`comments/:id/...`) work on every place. Every write runs `setActor`.
  How far a thread has come (`threadStatus`: venter på svar, besvart, delt, i FAQ-en, trukket)
  and its place chip and link (`placeLabel`) are pure in `app/utils/investQuestions.ts`
  (`tests/unit/invest-faq.test.ts`). Routes: `GET|POST .../questions` (every place; a POST is
  general or `faqItemId`), `.../documents/:key/comments` (the deck).
- **The deck page** (`/member/invest/:slug/dokument/:key`): no list under the frame (Snorre
  2026-12-04: clicking in the slide comes first); one line under it, "N spørsmål delt med alle ·
  Se spørsmål og svar". The toolbar has "Spør om presentasjonen" (a thread on the deck as a whole)
  and "Kommenter". On a phone both are icons inside the button's default slot: a default slot
  replaces Vuetify's `icon` prop, so an `icon` there renders an empty button. `?thread=<id>`
  opens that thread on its slide once the frame is ready (the links from the other pages).
- **Comments IN the deck** (ctori-4 dc-65): `InvestDeckCommentLayer` over the viewer's
  frame, on `useDocumentComments`. In the frame runs huddle's
  review-kit **bridge**, copied byte for byte into `app/vendor/huddle-review-kit/` (the
  frame half only, MIT; update it from huddle, never edit it here; biome skips it). The
  viewer injects it after its own script under the same CSP nonce. The bridge names the
  block a tap or a selection hit (`slide-4~div[1]/p[1]`) and draws numbered markers the
  layer sends it (`{hb: 1}` messages; markers only for the slide on screen, since a block
  on a hidden slide has no place). "Kommenter" off (the default): taps are the page's,
  selected words get a "Kommenter" chip. On: a tap on a block comments on it. A marker
  opens the thread beside the deck (a bottom sheet on a phone). Every new comment starts
  at "bare komiteen", whatever was chosen last.
- **The FAQ** (`/member/invest/:slug/faq`; hq migration 054, `invest_faq_items`; SQL in
  `server/utils/investFaq.ts`, pure rules in `server/utils/investFaqRules.ts`, pinned by
  `tests/unit/invest-faq.test.ts`; Snorre 2026-12-04: "it's not going to be a file, it goes
  directly into the system"). One row per question and answer: `section`, `position`, a
  plain-text `answer` (blank line = paragraph, "- " = list, `**bold**`; rendered by
  `InvestFaqAnswer` as text, never v-html), `status` draft | published | retired (never
  deleted), `origin` (meeting / slack / thread / document with a label, never names) and
  `from_thread_id`. Published items go to everyone who sees the offering; drafts, retired
  items and origin to the committee only (`faqItemView`). Order: sections in the order of their
  first item, every order write renumbers the offering to 10, 20, … so a section stays together
  and a move (within its section) is a swap. The page: sections of folded panels (several open
  at once), `#faq-<id>` opens one, "Spør om dette" asks on that item, and the threads on it the
  member may see sit under the answer. The content is one language (English for CTORI4); the
  page around it follows the member's. The content is member material: it lives in the database
  only, never in a repo; `scripts/invest-faq.mjs show|import` (with `DATABASE_URL`, import adds
  only questions not there yet, nothing without `--confirm`) loads a JSON file kept off GitHub.
- **Spørsmål og svar** (`/member/invest/:slug/sporsmal`): "Still et spørsmål" (a general
  thread), then "Delt med alle" (every thread shared with everyone, from every place, each with
  its place chip linking back: the deck on that thread, the FAQ item, or "Generelt", and "I
  FAQ-en" when it was promoted), then "Dine spørsmål" with their status.
- **The committee's question inbox** (`/member/invest/:slug/komite/sporsmal`; committee only:
  the write routes are the 404 for anyone else via `requireFaqManager`, and the page shows
  nothing without `canReply`). Tab "Spørsmål": every thread with names, filtered venter på svar
  (default) / alle / delt / i FAQ-en (`inInbox`), each with its place, who asked, who sees it,
  a reply box (privat / for alle; "for alle" preselected on a question for "alle"), and "Legg i
  FAQ-en": a dialog prefilled with the question and the latest reply (`promoteDraft`) and a
  section, saved as a published item with `from_thread_id` and origin `{kind: 'thread'}`
  (`POST .../questions/:id/faq`). Tab "FAQ": items by section with status, origin and how many
  threads hang on each; edit, move up/down, publish, back to draft, retire, "Nytt punkt"
  (`POST .../faq`, `PATCH .../faq/:id`, `POST .../faq/:id/move`). Nothing here sends mail or
  Slack. i18n keys under `invest.faq.*`, `invest.questions.*`, `invest.inbox.*`,
  `invest.cards.*`. e2e: `e2e/ctori-faq.spec.ts` (needs hq 054 and an FAQ on the branch).
- **Online info session sign-up** (hq migration 049, `invest_session_signups`; all SQL in
  `server/utils/investSessions.ts`, UI `InvestSessionSignup` under the deck and the FAQ and
  question cards; the
  committee's list `InvestSessionSignupList` is on the committee page). There is no fixed info meeting: a member asks for one
  ("Ja, jeg vil være med på et nettmøte"), and Snorre finds a time with everyone who signed
  up (2026-11-11). It is NOT an answer to the offering: a member who has not answered, or
  said yes, maybe or no, can sign up, and nothing here writes `invest_subscriptions` (a row
  there means "has answered"; `wants_info` stays the yes-only "vil vite mer før tegningen").
  One row per offering and person, an optional note (at most 280, "når passer best"), undo
  deletes it (audit_log keeps it). Open while the offering is `interest` or `committing`,
  and in `draft` for the committee preview. A member sees only their own; the committee
  (`current-komite`, never `styret`) gets the list on its page (below): name, e-mail, when,
  the note, and what they answered, plus "Kopier alle e-poster" (comma separated, for a
  calendar invite). `GET /api/member/invest/:slug` gives the committee only the count
  (`committee.sessionSignups`).
- **Finding the time, Doodle style** (hq migration 052, `invest_session_times` and
  `invest_session_time_picks`; all SQL and the pure rules in `server/utils/investSessionTimes.ts`,
  pinned by `tests/unit/invest-session-times.test.ts`; Snorre 2026-11-25, ctori-4 item
  session-times). The committee (`current-komite` via `requireSessionTimeManager`, the committee
  page's gate; everyone else the 404) adds up to 12 candidate times on `/komite`
  (`InvestSessionTimesManager`: Oslo wall time from `datetime-local`, converted in SQL with
  `AT TIME ZONE 'Europe/Oslo'`; 15 to 240 minutes, 60 default; an optional https Meet/Teams link),
  sets or changes the link, removes one (its ticks go too), and marks at most ONE as chosen
  (partial unique index). Members who see the offering tick every time that works on the card
  (`POST .../session/times {timeIds}` replaces their ticks): ticking creates the sign-up in the
  same transaction, and a composite FK refuses a tick without one, so undoing the sign-up
  deletes the ticks. Nothing ticked is allowed only for someone already signed up. Members see
  a time's link only once it is chosen; then the card shows that time and "Bli med i møtet"
  instead of the ticks, and a change of ticks is a 409. The committee sees per time who can make
  it (names) and "Påmeldt uten å krysse av". Writes only while the sign-up is open
  (`sessionSignupOpen`), every one with `setActor`. The link to share is
  `/member/invest/<slug>#nettmote` (the card's id; the page scrolls to it after it loads, and
  the committee page shows it with a copy button). A magic-link sign-in still lands on
  `/member`, so the hash only helps someone already signed in. Nothing here sends mail, Slack
  or a calendar invite. Routes: `session/times.post.ts`, `session-times/index.post.ts`,
  `session-times/[id].patch.ts|delete.ts`, `session-times/[id]/choose.post.ts`. i18n keys under
  `invest.sessionTimes.*`. e2e: `e2e/session-times.spec.ts` (needs hq 052 on the branch).
- **The answer is said back**: a saved yes gets a green success callout at the top of the
  form (Vuetify `type="success"`, tonal), a maybe a softer one (outlined).
- **The committee page** (`/member/invest/:slug/komite`, `GET /api/member/invest/:slug/komite`,
  `server/utils/investCommittee.ts`, Snorre 2026-11-12): the session sign-ups and every
  interest answer (name, answer, amount, vehicle, wants to help, note, updated; "vil vite
  mer" only while some row has it) with the totals on top, the same numbers as
  `invest-offering.mjs show` (`interestTotals`). `current-komite` only
  (`getCommitteePage`): a member, the board alone, anyone else gets the 404, and nothing is
  read before the gate. Reached from the "Komitésiden" sub-item under "CTORI 4" in the menu,
  not from the offering page (Snorre 2026-12-04). Tables on a wide screen, a card per row on a phone.
  e2e: `e2e/committee-page.spec.ts`.
- **The offering page** (`/member/invest/:slug`, Snorre 2026-12-04): the documents (the deck)
  first, right under them two cards, FAQ ("N spørsmål og svar") and Spørsmål og svar ("N delt
  med alle"; the committee also "N venter på komiteen"), then the session card, the facts and
  the answer. No committee links on the page: the menu has them.
- **Entry points**: `InvestOfferingBanner` on `/member` and `/member/sweden` ("{name} er
  åpen for interesse nå" while the status is `interest`) until the
  member has answered, and a nav item from `session.investOffering` with sub-items for every
  member ("Som medlem", "FAQ", "Spørsmål og svar"; the committee also "Komitésiden" and
  "Spørsmål (komiteen)"). A magic-link
  sign-in lands on `/member`, not on the deep link; the banner is what bridges that.
- **The binding confirmation** (ctori-4 item formation, Snorre 2026-12-21: "bind everyone that
  said yes into the system ... people missing information will have to fill in"; hq migration
  057; SQL in `server/utils/investConfirmation.ts`, pure rules in
  `server/utils/investConfirmationRules.ts`, pinned by `tests/unit/invest-confirmation.test.ts`).
  Opens when the offering goes `committing` (`invest-offering.mjs status ctori-4 committing`);
  the committee sees a read-only preview before that. While `committing` the interest answer
  stays open (`answerOpen`): whoever has not answered can still join, and a yes goes straight
  to the confirmation; the banner on `/member` asks a yes or maybe to confirm. A yes or maybe gets `InvestConfirmation`
  at the top of `/member/invest/:slug#bekreft` instead of the interest form: prefilled (legal
  name, amount, vehicle, the holding they own with Brreg's address), and asking ONLY what the
  stiftelse still needs (`missingFields`: vehicle, holding by org nr, the holding's address,
  home address for a personal subscriber, phone, the ID number). A Norwegian org nr is looked
  up in Brreg on the server (`server/utils/brreg.ts`; the name and address saved are Brreg's);
  a Swedish AB is typed (organisationsnummer Luhn-checked) with "can you sign alone" and a
  co-signer. Swedes are asked whether they have Swedish BankID (`signing_method`;
  formation/sweden-signing.md in ctori-4). Confirming sets phase `committed` and
  `committed_at`, records the tegning documents' sha256 if published (`TEGNING_DOCUMENT_KEYS`),
  and is refused while anything is missing (except the ID number while no key is configured).
  After that amount, vehicle and holding are locked here; "Jeg blir ikke med likevel" declines
  before confirming. **Who must give an ID number is one function, `nationalIdReasons`**:
  personal subscribers, Swedes and board members (`board_role`, set with
  `invest-offering.mjs board`); holding subscribers give the org nr instead.
- **National ID numbers** (decisions/2026-12-21-fnr-only-snorre.md): `server/utils/pii.ts`
  encrypts with AES-256-GCM before the INSERT into `person_national_ids` (AAD = person, country,
  kind; `key_version`), with keys from `NUXT_PII_KEYS` (Secret Manager `ctori4-www-pii-key` in Snorre's own project, tofu
  `pii_enabled`). Neon and every box see ciphertext. The member never reads it back (once, the
  last two digits, right after saving). No key = the field is not offered. Checksums: fnr and
  D-nummer mod 11, personnummer and samordningsnummer Luhn. **Decrypted in one place**:
  `GET /api/member/invest/:slug/komite/stiftelse` (the stiftelsesdokument's Stiftere,
  Aksjetegning and the board, CSV or JSON), only for `NUXT_PII_READER_PERSON_IDS` (Snorre, set
  in tofu, never in the database), with a sign-in from the last 10 minutes, `no-store`, and one
  `api_audit_log` row per attempt (scope `pii:decrypt`, refusals included). Not the committee.
- **The committee's confirmation list** (`InvestConfirmationList` on `/komite`,
  `GET .../komite/confirmations`): per yes, maybe and committed row, confirmed or not and the
  missing fields by name, never a value. e2e: `e2e/confirmation.spec.ts` (needs hq 057 on the
  branch and the preview server started with `NUXT_PII_KEYS` / `NUXT_PII_READER_PERSON_IDS`).
- **Operating it from a box** (the committee reads answers on its page now):
  `scripts/invest-offering.mjs show|publish|status` with `DATABASE_URL`. `publish`
  writes a new document version (same bytes write nothing). `status <slug> interest`
  is the launch, so it changes nothing without `--confirm`.

### Data sources
- **Members**: Neon Postgres (`persons`, `memberships`, `organizations` tables)
- **Portfolio companies**: Coda API (migration pending)

### Portal visits (who opened what, signed in)

Snorre 2026-11-25 (ctori-4 dc-145 H14): "er du logget inn så ser vi besøk på nettsiden.
Cookies er bare den ikke innlogget vei." A signed-in member is in the system and the board
needs the feedback, so page views under `/member` are logged server-side against the
person, whatever they answered in the cookie banner. PostHog stays for everything else.

- **No new table**: one `activity_events` row (hq migration 014) per view, `source =
  'portal'`, `event_type = 'page_view'`, `person_id`, `channel_id` = the page (lowercased,
  no query or hash), `dedup_key` `portal:view:<person>:<path>:<10-minute bucket>`. The
  same person and page within `VISIT_DEDUPE_MINUTES` (10) is one row (a NOT EXISTS plus
  the UNIQUE key). Rules pure in `server/utils/portalVisitRules.ts`
  (`tests/unit/portal-visits.test.ts`), SQL in `server/utils/portalVisits.ts`.
- **Write**: `app/plugins/portal-visits.client.ts` posts the page on `app:mounted` (the
  first page; Nuxt can finish that navigation before a plugin's `afterEach` exists) and on
  every `afterEach`, so client navigation counts. `POST /api/member/visit` takes the person
  from the session, never the body, answers 204 whatever the path, and every level may
  call it (`RETIRED_API_PREFIXES`). `setActor` on the insert.
- **Read**: the committee (`current-komite`, never the board alone: 404 like a missing
  offering) sees `PortalOfferingVisits` on `/member/invest/:slug/komite`
  (`GET /api/member/invest/:slug/visits`): who opened the offering's page and documents
  (not `/komite`), how often, first and last, and what they answered. The board report
  (`/member/activity`) has a "Portal" column (views in the window, last visit); the score,
  the status and "Sist sett" leave `source 'portal'` out, as does the member detail
  summary. The box loop: `DATABASE_URL=… node scripts/portal-visits.mjs ctori-4
  [--json] [--not-answered]`.
- `/privacy` says it (section 3 and Retention). e2e: `e2e/portal-visits.spec.ts`.

## Environment Variables

| Variable | Scope | Purpose |
|----------|-------|---------|
| `DATABASE_URL` | Server only | Neon Postgres connection string |
| `POSTHOG_TOKEN` | Public | PostHog analytics |
| `NUXT_ADMISSIONS_ENABLED` | Server only | Feature flag: member admission votes (`true` = on; unset = hidden) |
| `NUXT_ADMISSIONS_SWEDEN_ENABLED` | Server only | Feature flag: Sweden admission votes, independent of Norway's (`true` = on; unset = hidden) |
| `NUXT_PII_KEYS` | Server only | National ID encryption keys, `1:<base64 32 bytes>[,2:...]` (Secret Manager `ctori4-www-pii-key` in Snorre's own project). Unset = no ID field |
| `NUXT_PII_READER_PERSON_IDS` | Server only | Person ids that may decrypt national IDs (the stiftelse export). Snorre only |

See `.env.example` for template.

## Deployment (Google Cloud Run)

The site runs on Cloud Run in `europe-north1`, project `cto-roundtable`.

```bash
# Build and push Docker image to Artifact Registry
gcloud builds submit --tag europe-north1-docker.pkg.dev/cto-roundtable/ctoroundtable/www:latest

# Deploy new revision
gcloud run deploy cto-roundtable-www \
  --image europe-north1-docker.pkg.dev/cto-roundtable/ctoroundtable/www:latest \
  --region europe-north1

# Check current revision
gcloud run revisions list --service cto-roundtable-www --region europe-north1
```

**Secrets** are managed via Google Secret Manager and injected as env vars:
- `www-database-url` → `NUXT_DATABASE_URL`
- `www-posthog-token` → `NUXT_PUBLIC_POSTHOG_TOKEN`

**Note**: Nuxt runtime config reads env vars with `NUXT_` prefix in production. `DATABASE_URL` in `.env` becomes `NUXT_DATABASE_URL` in Cloud Run.

**CI/CD**: Cloud Build auto-deploys on push to `main` (trigger: `www-deploy-on-push`). Render is legacy (still connected to main but has wrong secrets).

**Deploy order** (`scripts/cloudbuild-deploy.sh`, `scripts/deploy-order.sh`,
`tests/unit/deploy-order.test.ts`): each build records when it started and labels the service
`build-started=<epoch>` and `commit-sha=<sha>`. A build refuses to deploy over a revision from a
build that started later, and after deploying it checks it stayed live (it deploys once more if
an older build slipped in, and fails red if it is still not live). Why: on 2026-11-25 #115 and
#116 merged 21 s apart; #115's build of the older commit finished 30 s after #116's and rolled
production back without a sound. So check what is live by label, not by a bundle you saw once:
`gcloud run services describe cto-roundtable-www --region europe-north1 --format='value(metadata.labels.commit-sha)'`.
A deliberate rollback is not a Cloud Build retry of an old commit any more (it is skipped): use
`gcloud run services update-traffic` or a manual `gcloud run deploy` of the old image.
