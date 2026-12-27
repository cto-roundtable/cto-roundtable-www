import { type APIRequestContext, expect, request, test } from '@playwright/test'
import { e2eEnv } from './support/guard'
import { anonymous, apiAs, branchApiToken, db } from './support/meeting'
import { cookiesFor, persona } from './support/run'

// Sweden admission votes (roundtable-sweden, hq migration 051) end to end through the API,
// on the e2e branch. The Sweden managers (not styret) start a vote on a pending Sweden
// application; the voters on Sweden's explicit list vote yes/no/blank with an optional
// note; nobody sees a tally or a note while it runs; at close the rule is at least 2/3 of
// yes + no, however few vote (Snorre 2026-12-04: one yes alone is 100 % yes); if nobody
// votes yes or no the application stays pending, and the managers read the notes with
// their choice and without an author.
// Styret sees nothing of it, and Norway's admission routes cannot touch a Sweden vote.
//
// The branch's Sweden list is replaced for the run (every current admission_roles row for
// roundtable-sweden is ended, on the BRANCH only): manager = the Sweden-only persona;
// voters = the Sweden-only persona, a Norwegian member (like Snorre, who votes from the
// Norwegian portal), a CTORI 3 and a CTORI 2 investor (four). The board and
// the committee are on no list.
//
// Needs the Sweden flag ON on the preview server (NUXT_ADMISSIONS_SWEDEN_ENABLED=true,
// exported before e2e/preview.sh up); off, the spec is skipped (the off gate is
// tests/unit/sweden-admission.test.ts).
//
// Run: e2e/preview.sh test e2e/sweden-admission.spec.ts

test.describe.configure({ mode: 'serial', timeout: 120_000 })

type Api = Awaited<ReturnType<typeof apiAs>>
const api: Record<string, Api> = {}
let anon: APIRequestContext
let sweden = ''
// An 'active' person with no membership who applied (Arash's shape on 2026-11-22): still an applicant.
let activeNoMembership = ''
const cand: Record<'a' | 'b' | 'd', { personId: string; joinRequestId: string; voteId: string }> = {
  a: { personId: '', joinRequestId: '', voteId: '' },
  b: { personId: '', joinRequestId: '', voteId: '' },
  d: { personId: '', joinRequestId: '', voteId: '' },
}

async function json(res: Awaited<ReturnType<Api['get']>>, want = 200) {
  const body = await res.json().catch(() => null)
  expect(res.status(), JSON.stringify(body)).toBe(want)
  return body
}

async function applicant(label: string, status: 'prospect' | 'active' = 'prospect') {
  const [p] = await db()`
    INSERT INTO persons (name, status) VALUES (${`E2E Sweden ${label} ${Date.now()}`}, ${status}) RETURNING id
  `
  const [jr] = await db()`
    INSERT INTO join_requests (person_id, group_id, why_join, source, status)
    VALUES (${p!.id}, ${sweden}, 'E2E: I want to join the Stockholm table.', 'form', 'pending') RETURNING id
  `
  return { personId: p!.id as string, joinRequestId: jr!.id as string, voteId: '' }
}

test.beforeAll(async () => {
  for (const k of ['sweden', 'member', 'invest-3', 'invest-2', 'board', 'committee-board']) api[k] = await apiAs(k)
  anon = await anonymous()
  const session = await (await api.sweden!.get('/api/auth/session')).json()
  test.skip(session.swedenAdmission?.enabled !== true, 'the Sweden admissions flag is off on this server')
  const [g] = await db()`SELECT id FROM network_groups WHERE slug = 'roundtable-sweden'`
  sweden = g!.id
  await db()`UPDATE admission_roles SET valid_to = NOW() WHERE group_id = ${sweden} AND valid_to IS NULL`
  const add = async (key: string, role: 'voter' | 'manager') =>
    db()`INSERT INTO admission_roles (group_id, person_id, role, note) VALUES (${sweden}, ${api[key]!.persona.personId}, ${role}, 'e2e')`
  await add('sweden', 'manager')
  for (const k of ['sweden', 'member', 'invest-3', 'invest-2']) await add(k, 'voter')
  cand.a = await applicant('A')
  cand.b = await applicant('B')
  cand.d = await applicant('D')
  activeNoMembership = (await applicant('C', 'active')).joinRequestId
})

test('the session says who is what; off the list there is no page', async () => {
  const s = await (await api.sweden!.get('/api/auth/session')).json()
  expect(s.swedenAdmission).toEqual({ enabled: true, isManager: true, isVoter: true })
  const m = await (await api.member!.get('/api/auth/session')).json()
  expect(m.swedenAdmission).toMatchObject({ isManager: false, isVoter: true })
  const b = await (await api.board!.get('/api/auth/session')).json()
  expect(b.swedenAdmission).toMatchObject({ isManager: false, isVoter: false })
  await json(await api.board!.get('/api/member/sweden/admission'), 404)
  expect((await anon.get('/api/member/sweden/admission')).status()).toBe(401)
})

test('a manager sees the applicants and the list; a voter sees neither', async () => {
  const body = await json(await api.sweden!.get('/api/member/sweden/admission'))
  expect(body.isManager).toBe(true)
  const a = body.candidates.find((c: any) => c.joinRequestId === cand.a.joinRequestId)
  expect(a).toMatchObject({ votable: true, liveVote: null })
  expect(body.candidates.find((c: any) => c.joinRequestId === activeNoMembership)).toMatchObject({ votable: true })
  expect(body.roles.managers.map((p: any) => p.personId)).toEqual([api.sweden!.persona.personId])
  expect(body.roles.voters).toHaveLength(4)
  const voter = await json(await api.member!.get('/api/member/sweden/admission'))
  expect(voter).toMatchObject({ isManager: false, candidates: null, roles: null })
})

test('only a manager starts a vote, styret cannot, and only once per application', async () => {
  for (const k of ['member', 'board']) {
    await json(
      await api[k]!.post('/api/member/sweden/admission/votes', { data: { joinRequestId: cand.a.joinRequestId } }),
      403,
    )
  }
  // Nobody on the voter list: such a vote could never decide, so it is refused.
  const ended =
    await db()`UPDATE admission_roles SET valid_to = NOW() WHERE group_id = ${sweden} AND role = 'voter' AND valid_to IS NULL RETURNING person_id`
  await json(
    await api.sweden!.post('/api/member/sweden/admission/votes', { data: { joinRequestId: cand.a.joinRequestId } }),
    409,
  )
  for (const r of ended)
    await db()`INSERT INTO admission_roles (group_id, person_id, role, note) VALUES (${sweden}, ${r.person_id}, 'voter', 'e2e')`
  const res = await json(
    await api.sweden!.post('/api/member/sweden/admission/votes', {
      data: { joinRequestId: cand.a.joinRequestId, days: 7, note: 'E2E: met at the first evening.' },
    }),
  )
  cand.a.voteId = res.id
  await json(
    await api.sweden!.post('/api/member/sweden/admission/votes', { data: { joinRequestId: cand.a.joinRequestId } }),
    409,
  )
  const [v] =
    await db()`SELECT roster_group, preset, jsonb_array_length(roster) AS n FROM admission_votes WHERE id = ${res.id}`
  expect(v).toMatchObject({ roster_group: 'roundtable-sweden', preset: 'two_thirds', n: 4 })
})

test("Norway's admission never shows or touches a Sweden vote", async () => {
  const norway = await json(await api.board!.get('/api/member/admission'))
  expect(norway.votes.map((v: any) => v.id)).not.toContain(cand.a.voteId)
  await json(await api.board!.get(`/api/member/admission/votes/${cand.a.voteId}`), 404)
  await json(await api.board!.post(`/api/member/admission/votes/${cand.a.voteId}/close`), 409)
  await json(await api.board!.post(`/api/member/admission/votes/${cand.a.voteId}/cancel`), 409)
  await json(
    await api.member!.post(`/api/member/admission/votes/${cand.a.voteId}/ballot`, { data: { choice: 'yes' } }),
    404,
  )
})

test('voters vote once with a note; only the managers see the running count, nobody a note', async ({ browser }) => {
  const url = `/api/member/sweden/admission/votes/${cand.a.voteId}`
  const before = await json(await api.member!.get(url))
  expect(before).toMatchObject({ state: 'open', onRoster: true, hasVoted: false, result: null, manager: null })
  expect(before.managerNote).toBe('E2E: met at the first evening.')
  await json(await api.member!.post(`${url}/ballot`, { data: { choice: 'yes', note: 'x'.repeat(2001) } }), 400)
  await json(await api.member!.post(`${url}/ballot`, { data: { choice: 'yes' } }))
  await json(await api.member!.post(`${url}/ballot`, { data: { choice: 'no' } }), 409)
  await json(await api.sweden!.post(`${url}/ballot`, { data: { choice: 'yes', note: '  E2E note: strong yes.  ' } }))
  await json(await api['invest-3']!.post(`${url}/ballot`, { data: { choice: 'no', note: 'E2E note: too early.' } }))
  await json(await api['invest-2']!.post(`${url}/ballot`, { data: { choice: 'blank' } }))
  // Not on the list: 404 to read, refused to vote.
  await json(await api['committee-board']!.get(url), 404)
  const res = await api['committee-board']!.post(`${url}/ballot`, { data: { choice: 'yes' } })
  expect([403, 404]).toContain(res.status())
  const mgr = await json(await api.sweden!.get(url))
  expect(mgr.result).toBeNull()
  expect(mgr.turnout).toEqual({ voted: 4, roster: 4 })
  expect(mgr.manager.notes).toBeNull()
  // The managers see where it stands while it runs (Snorre 2026-12-16); a voter sees no numbers.
  expect(mgr.manager.live).toEqual({ yes: 2, no: 1, blank: 1, ifClosedNow: 'passed', needed: 2 })
  const voter = await json(await api.member!.get(url))
  expect(voter.result).toBeNull()
  expect(voter.manager).toBeNull()
  expect(JSON.stringify(voter)).not.toMatch(/"(yes|no|blank|live)":/)
  // ...and on the page, the managers' panel shows it (phone width, English).
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const base = cookiesFor(persona('sweden'))
  await ctx.addCookies([...base, { ...base[0]!, name: 'ctr_locale', value: 'en', httpOnly: false }])
  const page = await ctx.newPage()
  await page.goto(`/member/sweden/admission/${cand.a.voteId}`)
  const live = page.locator('[data-test="sweden-admission-live"]')
  await expect(live).toBeVisible()
  await expect(live).toContainText('2')
  await expect(page.locator('[data-test="sweden-admission-live-outcome"]')).toContainText('If closed now: Admitted.')
  await page.locator('[data-test="sweden-admission-manager"]').screenshot({ path: 'e2e/.run/sweden-live-count.png' })
  await ctx.close()
  // The secret half has no person and no time, and holds the trimmed note.
  const rows = await db()`SELECT * FROM admission_secret_ballots WHERE vote_id = ${cand.a.voteId}`
  expect(Object.keys(rows[0]!).sort()).toEqual(['choice', 'id', 'note', 'vote_id'])
  expect(rows.map((r) => r.note).sort()).toEqual([null, null, 'E2E note: strong yes.', 'E2E note: too early.'].sort())
})

test('a manager closes it: 2 yes 1 no 1 blank (4 ballots) is two-thirds, passed; the managers read the notes', async () => {
  const url = `/api/member/sweden/admission/votes/${cand.a.voteId}`
  await json(await api.member!.post(`${url}/close`), 403)
  const closed = await json(await api.sweden!.post(`${url}/close`))
  expect(closed.state).toBe('closed')
  expect(closed.result).toMatchObject({ yes: 2, no: 1, blank: 1, outcome: 'passed', needed: 2, quorum: 1 })
  expect(closed.manager.notes).toHaveLength(2)
  expect(closed.manager.live).toBeNull() // closed: the stored result, for everyone on the roster
  for (const n of closed.manager.notes) expect(Object.keys(n).sort()).toEqual(['choice', 'note'])
  expect(closed.manager.notes).toContainEqual({ choice: 'no', note: 'E2E note: too early.' })
  // A voter sees the result, never the notes.
  const voter = await json(await api.member!.get(url))
  expect(voter.result.outcome).toBe('passed')
  expect(voter.manager).toBeNull()
  const [jr] = await db()`SELECT status, resolved_at FROM join_requests WHERE id = ${cand.a.joinRequestId}`
  expect(jr!.status).toBe('accepted')
  expect(jr!.resolved_at).not.toBeNull()
  const [p] = await db()`SELECT status FROM persons WHERE id = ${cand.a.personId}`
  expect(p!.status).toBe('prospect') // becoming a member stays the add-new-member step
})

test('1 yes 2 no 1 blank is below two-thirds (no tie, no lot): failed, the application is rejected', async () => {
  const res = await json(
    await api.sweden!.post('/api/member/sweden/admission/votes', { data: { joinRequestId: cand.b.joinRequestId } }),
  )
  cand.b.voteId = res.id
  const url = `/api/member/sweden/admission/votes/${res.id}`
  await json(await api.member!.post(`${url}/ballot`, { data: { choice: 'yes' } }))
  await json(await api['invest-3']!.post(`${url}/ballot`, { data: { choice: 'no' } }))
  await json(await api['invest-2']!.post(`${url}/ballot`, { data: { choice: 'no' } }))
  await json(await api.sweden!.post(`${url}/ballot`, { data: { choice: 'blank' } }))
  const closed = await json(await api.sweden!.post(`${url}/close`))
  expect(closed.result).toMatchObject({ yes: 1, no: 2, blank: 1, outcome: 'failed', needed: 2 })
  expect(closed.manager.notes).toEqual([])
  const [jr] = await db()`SELECT status FROM join_requests WHERE id = ${cand.b.joinRequestId}`
  expect(jr!.status).toBe('rejected')
  // A closed vote takes no more ballots.
  await json(await api.sweden!.post(`${url}/ballot`, { data: { choice: 'yes' } }), 409)
})

test('only blanks decide nothing: the application stays pending, and a new vote can start', async () => {
  const res = await json(
    await api.sweden!.post('/api/member/sweden/admission/votes', { data: { joinRequestId: cand.d.joinRequestId } }),
  )
  const url = `/api/member/sweden/admission/votes/${res.id}`
  await json(await api.member!.post(`${url}/ballot`, { data: { choice: 'blank' } }))
  await json(await api['invest-3']!.post(`${url}/ballot`, { data: { choice: 'blank' } }))
  const closed = await json(await api.sweden!.post(`${url}/close`))
  expect(closed.result).toMatchObject({ yes: 0, no: 0, blank: 2, outcome: 'no_votes', needed: null, quorum: 1 })
  const [jr] = await db()`SELECT status, resolved_at FROM join_requests WHERE id = ${cand.d.joinRequestId}`
  expect(jr).toMatchObject({ status: 'pending', resolved_at: null })
  const list = await json(await api.sweden!.get('/api/member/sweden/admission'))
  expect(list.candidates.find((c: any) => c.joinRequestId === cand.d.joinRequestId)).toMatchObject({
    votable: true,
    liveVote: null,
  })
  const again = await json(
    await api.sweden!.post('/api/member/sweden/admission/votes', { data: { joinRequestId: cand.d.joinRequestId } }),
  )
  await json(await api.sweden!.post(`/api/member/sweden/admission/votes/${again.id}/cancel`))
})

// Nils's vote closed 2026-12-17 and stood uncounted for ten days, since only a page view counted it.
test('the daily job counts a vote past its window; a running one is left alone', async () => {
  const start = async (label: string) => {
    const a = await applicant(label)
    const v = await json(
      await api.sweden!.post('/api/member/sweden/admission/votes', { data: { joinRequestId: a.joinRequestId } }),
    )
    await json(await api.member!.post(`/api/member/sweden/admission/votes/${v.id}/ballot`, { data: { choice: 'yes' } }))
    return { ...a, voteId: v.id as string }
  }
  const due = await start('Due')
  const running = await start('Running')
  await db()`
    UPDATE admission_votes SET opened_at = NOW() - interval '7 days', closes_at = NOW() - interval '1 minute'
    WHERE id = ${due.voteId}
  `
  const { baseUrl } = e2eEnv()
  const as = async (key: string) =>
    request.newContext({
      baseURL: baseUrl,
      extraHTTPHeaders: { authorization: `Bearer ${await branchApiToken(key, ['events:read'])}` },
    })
  const board = await as('board')
  const url = '/api/admin/admissions/count-due'
  const state = async (id: string) =>
    (await db()`SELECT closed_at, closed_by, yes, no, blank, result FROM admission_votes WHERE id = ${id}`)[0]!

  // No token, or an owner off the board: nothing happens.
  expect((await anon.post(url, { failOnStatusCode: false })).status()).toBe(401)
  expect((await (await as('member')).post(url, { failOnStatusCode: false })).status()).toBe(401)
  const dry = await json(await board.post(`${url}?dryRun=1`))
  expect(dry.sweden).toContain(due.voteId)
  expect(dry.sweden).not.toContain(running.voteId)
  expect((await state(due.voteId)).closed_at).toBeNull()

  const out = await json(await board.post(url))
  expect(Object.keys(out).sort()).toEqual(['dryRun', 'norway', 'sweden'])
  expect(out.sweden).toContain(due.voteId)
  expect(await state(due.voteId)).toMatchObject({ closed_by: null, yes: 1, no: 0, blank: 0, result: 'passed' })
  const [jr] = await db()`SELECT status FROM join_requests WHERE id = ${due.joinRequestId}`
  expect(jr!.status).toBe('accepted')
  const [p] = await db()`SELECT status FROM persons WHERE id = ${due.personId}`
  expect(p!.status).toBe('prospect')
  expect((await state(running.voteId)).closed_at).toBeNull()
  // A second run finds nothing left.
  expect(await json(await board.post(url))).toEqual({ dryRun: false, sweden: [], norway: [] })
  await json(await api.sweden!.post(`/api/member/sweden/admission/votes/${running.voteId}/cancel`))
})

// Snorre 2026-12-15: Niklas, a Stockholm member who was not at the first evening, opened a
// running vote and got "Page not found", and asked if it had closed. A Stockholm member off
// the roster now sees who it is about, that it runs, the turnout and why they have no
// ballot; nothing the managers or the applicant wrote. Outside Sweden it stays a 404.
test('a Stockholm member off the roster sees that it runs and why, and nothing else', async ({ browser }) => {
  const me = api.sweden!.persona.personId
  // The Sweden persona off the voter list, so the vote's roster is the other three...
  await db()`UPDATE admission_roles SET valid_to = NOW() WHERE group_id = ${sweden} AND person_id = ${me} AND role = 'voter' AND valid_to IS NULL`
  const e = await applicant('E')
  const res = await json(
    await api.sweden!.post('/api/member/sweden/admission/votes', {
      data: { joinRequestId: e.joinRequestId, note: 'E2E: SECRET manager note.' },
    }),
  )
  const url = `/api/member/sweden/admission/votes/${res.id}`
  // ...then off the manager list too: a plain Stockholm member, like Niklas.
  await db()`UPDATE admission_roles SET valid_to = NOW() WHERE group_id = ${sweden} AND person_id = ${me} AND valid_to IS NULL`
  try {
    await json(await api.member!.post(`${url}/ballot`, { data: { choice: 'yes' } }))
    const view = await json(await api.sweden!.get(url))
    expect(view).toMatchObject({
      id: res.id,
      state: 'open',
      onRoster: false,
      hasVoted: false,
      limited: true,
      result: null,
      turnout: { voted: 1, roster: 3 },
    })
    expect(view.candidateName).toContain('E2E Sweden E')
    expect(Object.keys(view).sort()).toEqual([
      'candidateName',
      'closedAt',
      'closesAt',
      'hasVoted',
      'id',
      'limited',
      'onRoster',
      'openedAt',
      'result',
      'state',
      'turnout',
    ])
    const text = JSON.stringify(view)
    expect(text).not.toContain('SECRET manager note')
    expect(text).not.toContain('I want to join the Stockholm table')
    // The list shows the running vote to them, marked; they cannot vote.
    const list = await json(await api.sweden!.get('/api/member/sweden/admission'))
    expect(list).toMatchObject({ isManager: false, candidates: null, roles: null })
    expect(list.votes.find((v: any) => v.id === res.id)).toMatchObject({ limited: true, onRoster: false })
    expect(JSON.stringify(list)).not.toContain('SECRET manager note')
    await json(await api.sweden!.post(`${url}/ballot`, { data: { choice: 'yes' } }), 403)
    // The roster still sees it all; outside the Stockholm chapter and off every list: 404.
    expect((await json(await api.member!.get(url))).managerNote).toBe('E2E: SECRET manager note.')
    await json(await api.board!.get(url), 404)
    await json(await api['committee-board']!.get(url), 404)

    // The page says why, instead of "Page not found".
    const ctx = await browser.newContext()
    const base = cookiesFor(persona('sweden'))
    // English, so the text check does not depend on the persona's chapter default (sv).
    await ctx.addCookies([...base, { ...base[0]!, name: 'ctr_locale', value: 'en', httpOnly: false }])
    const page = await ctx.newPage()
    await page.goto(`/member/sweden/admission/${res.id}`)
    const why = page.locator('[data-test="sweden-admission-not-on-roster"]')
    await expect(why).toBeVisible()
    await expect(why).toContainText('first evening')
    await expect(page.locator('[data-test="sweden-admission-candidate-name"]')).toContainText('E2E Sweden E')
    await expect(page.locator('[data-test="sweden-admission-ballot"]')).toHaveCount(0)
    await expect(page.getByText('SECRET manager note')).toHaveCount(0)
    await expect(page.getByText('Page not found')).toHaveCount(0)
    await page.goto('/member/sweden/admission')
    await expect(page.locator('[data-test="sweden-admission-not-on-roster"]')).toBeVisible()
    await ctx.close()
  } finally {
    for (const role of ['manager', 'voter'])
      await db()`INSERT INTO admission_roles (group_id, person_id, role, note) VALUES (${sweden}, ${me}, ${role}, 'e2e')`
    await json(await api.sweden!.post(`${url}/cancel`))
  }
})
