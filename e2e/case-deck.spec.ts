import { mkdirSync } from 'node:fs'
import { type APIRequestContext, type Browser, expect, type Page, request, test } from '@playwright/test'
import PDFDocument from 'pdfkit'
import { e2eEnv } from './support/guard'
import { anonymous, apiAs, branchApiToken, db } from './support/meeting'
import { cookiesFor, persona, RUN_DIR } from './support/run'

// A founder's pitch deck on a case, commentable like the CTORI deck (hq migration 056 must be
// on the branch). The admin API uploads a PDF deck (ctr deals upload <slug> deck); members
// of the deploying SPV and the committee pin comments on a page and a point; an agent posts
// through POST /api/admin/deals/:slug/documents/:key/comments (comments:write, a committee
// scope) and is shown as an agent. Who sees what: the committee every thread with names, a
// member only their own (decision 2026-10-22 §5), nobody a thing on a case they cannot see
// or whose material is not shared with them. Then the page itself, in a browser: the pages
// drawn, the pins on them, a new pin by a tap.
//
// The preview server needs DEAL_DOCUMENTS_DIR (the deck is written there instead of GCS).
// Everything is made on the e2e branch, on a synthetic deal. Production is never touched.
// Run: e2e/preview.sh test e2e/case-deck.spec.ts

test.describe.configure({ mode: 'serial', timeout: 180_000 })

type Api = Awaited<ReturnType<typeof apiAs>>
const api: Record<string, Api> = {}
let uploader: APIRequestContext
let agent: APIRequestContext
let boardAgent: APIRequestContext
let readOnly: APIRequestContext
const slug = `e2e-case-deck-${Date.now().toString(36)}`
const DIR = `${RUN_DIR}/case-deck`
const PHONE = { width: 390, height: 844 }
const DESKTOP = { width: 1280, height: 900 }
const docUrl = `/api/member/deals/${slug}/doc/deck/comments`
let memberThread = ''
let agentThread = ''

async function json(res: Awaited<ReturnType<Api['get']>>, want = 200) {
  const body = await res.json().catch(() => null)
  expect(res.status(), JSON.stringify(body)).toBe(want)
  return body
}

async function bearer(token: string) {
  return request.newContext({ baseURL: e2eEnv().baseUrl, extraHTTPHeaders: { authorization: `Bearer ${token}` } })
}

/** A three-page landscape deck, made here (pdfkit), so no founder material is used. */
function deck(): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: [960, 540], margin: 48, info: { CreationDate: new Date(0) } })
    const parts: Buffer[] = []
    doc.on('data', (b: Buffer) => parts.push(b))
    doc.on('end', () => resolve(Buffer.concat(parts)))
    const colours = ['#1e88e5', '#43a047', '#fb8c00']
    colours.forEach((c, i) => {
      if (i) doc.addPage()
      doc.rect(0, 0, 960, 90).fill(c)
      doc
        .fillColor('#111')
        .fontSize(44)
        .text(`E2E deck, page ${i + 1}`, 48, 160)
      doc.fontSize(20).text(i === 1 ? 'ARR 1.2M NOK, 40 customers' : 'Synthetic content for the e2e run.', 48, 260)
    })
    doc.end()
  })
}

async function pageAs(browser: Browser, key: string, viewport = DESKTOP) {
  const phone = viewport === PHONE
  const ctx = await browser.newContext({ viewport, locale: 'nb-NO', isMobile: phone, hasTouch: phone })
  await ctx.addCookies(cookiesFor(persona(key)))
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  return { page, errors, close: () => ctx.close() }
}

async function openDeck(page: Page) {
  await page.goto(`/member/caser/${slug}/dokument/deck`)
  const frame = page.frameLocator('iframe.dv-frame')
  await expect(frame.locator('section.slide')).toHaveCount(3, { timeout: 60_000 })
  return frame
}

test.beforeAll(async () => {
  for (const k of ['committee-board', 'board', 'invest-3', 'member', 'outsider']) api[k] = await apiAs(k)
  uploader = await bearer(await branchApiToken('committee-board', ['deals:write']))
  agent = await bearer(await branchApiToken('committee-board', ['comments:write']))
  boardAgent = await bearer(await branchApiToken('board', ['comments:write']))
  readOnly = await bearer(await branchApiToken('committee-board', ['comments:read']))
  // A case in active work, visible to the deploying SPV (invest-3) with its material shared.
  await db()`
    WITH org AS (INSERT INTO organizations (name) VALUES (${`E2E case deck ${slug}`}) RETURNING id)
    INSERT INTO pipeline_deals (organization_id, status, slug, investor_visible, investor_blurb)
    SELECT id, 'reviewing', ${slug}, true, 'e2e: a synthetic case for the deck comments' FROM org
  `
  mkdirSync(DIR, { recursive: true })
})

test('the deck goes up as a PDF (ctr deals upload <slug> deck)', async () => {
  const put = await uploader.put(`/api/admin/deals/${slug}/documents/deck?title=${encodeURIComponent('Pitch deck')}`, {
    data: await deck(),
    headers: { 'content-type': 'application/pdf' },
  })
  expect((await json(put)).document.version).toBe(1)
})

test('who opens the deck view: the case check, then the material', async () => {
  const committee = await json(await api['committee-board']!.get(docUrl))
  expect(committee.document).toMatchObject({
    key: 'deck',
    title: 'Pitch deck',
    version: 1,
    contentType: 'application/pdf',
  })
  expect(committee.canReply).toBe(true)
  const spv = await json(await api['invest-3']!.get(docUrl))
  expect(spv.canReply).toBe(false)
  expect(spv.threads).toEqual([])
  // A member in no SPV cannot see the case: the 404 of a missing one.
  await json(await api.member!.get(docUrl), 404)
  expect((await api.outsider!.get(docUrl)).status()).toBeGreaterThanOrEqual(401)
  expect((await (await anonymous()).get(docUrl)).status()).toBe(401)
  await json(await api['invest-3']!.get(`/api/member/deals/${slug}/doc/nope/comments`), 404)
})

test('a member pins a comment on a page and a point; nothing else is accepted', async () => {
  const post = (data: Record<string, unknown>) => api['invest-3']!.post(docUrl, { data, failOnStatusCode: false })
  const ok = await json(
    await post({
      kind: 'comment',
      body: 'E2E: page 2 says 40 customers, the email said 25',
      slide: 'page-2',
      target: { level: 'page', point: { x: 30, y: 52, vw: 1280, vh: 760 } },
    }),
  )
  memberThread = ok.id
  await json(await post({ kind: 'comment', body: 'x', visibility: 'all' }), 400)
  await json(await post({ kind: 'comment', body: 'x', slide: 'page-0' }), 400)
  await json(await post({ kind: 'objection', body: 'x', slide: 'page-1' }), 400)
  await json(await post({ kind: 'comment', body: '  ', slide: 'page-1' }), 400)
  await json(await post({ kind: 'comment', body: 'x', slide: 'page-1', target: { point: { x: 120, y: 1 } } }), 400)
  // The board (not the committee, in invest-3) writes one too: it is theirs alone.
  await json(await api.board!.post(docUrl, { data: { kind: 'founder_question', body: 'E2E: board member asks' } }))
})

test('an agent posts as the agent: comments:write, a committee scope', async () => {
  const url = `/api/admin/deals/${slug}/documents/deck/comments`
  const ok = await agent.post(url, {
    data: { body: 'E2E agent: ARR on page 1 is not in the data room', page: 1, point: { x: 70, y: 40 } },
  })
  expect(ok.status(), await ok.text()).toBe(201)
  const c = (await ok.json()).comment
  expect(c).toMatchObject({
    document: { key: 'deck', version: 1 },
    page: 1,
    point: { x: 70, y: 40 },
    kind: 'comment',
    agent: { name: 'e2e committee-board' },
  })
  agentThread = c.id
  // The document as a whole, and a question for the founder.
  expect((await agent.post(url, { data: { body: 'E2E agent: whole deck', kind: 'founder_question' } })).status()).toBe(
    201,
  )
  for (const [data, want] of [
    [{ body: 'x', kind: 'objection', page: 1 }, 400],
    [{ page: 1 }, 400],
    [{ body: 'x', point: { x: 1, y: 1 } }, 400],
    [{ body: 'x', page: 1, version: 9 }, 404],
  ] as const) {
    expect((await agent.post(url, { data })).status(), JSON.stringify(data)).toBe(want)
  }
  expect((await agent.post(`/api/admin/deals/${slug}/documents/nope/comments`, { data: { body: 'x' } })).status()).toBe(
    404,
  )
  expect(
    (await agent.post('/api/admin/deals/e2e-no-such-deal/documents/deck/comments', { data: { body: 'x' } })).status(),
  ).toBe(404)
  // A board member who is not on the committee: refused, whatever the scope says.
  expect((await boardAgent.post(url, { data: { body: 'x' } })).status()).toBe(403)
  // A token without the scope.
  expect((await readOnly.post(url, { data: { body: 'x' } })).status()).toBe(403)
  expect((await agent.get(url)).status()).toBe(405)
  // The audit row holds the place, never the text.
  const [audit] = await db()`
    SELECT status, summary FROM api_audit_log WHERE path LIKE ${`%${slug}/documents/deck/comments`} AND status = 201
    ORDER BY at LIMIT 1`
  expect(audit?.summary).toMatchObject({ key: 'deck', page: 1, version: 1 })
  expect(JSON.stringify(audit?.summary)).not.toContain('E2E agent')
})

test('who sees which thread', async () => {
  const committee = await json(await api['committee-board']!.get(docUrl))
  expect(committee.threads.length).toBe(4)
  const a = committee.threads.find((t: any) => t.id === agentThread)
  expect(a).toMatchObject({ agent: { name: 'e2e committee-board' }, slide: 'page-1', page: 1, mine: false })
  expect(a.author).toBeUndefined()
  const m = committee.threads.find((t: any) => t.id === memberThread)
  expect(m.author.name).toBe(persona('invest-3').name)
  expect(m).toMatchObject({ slide: 'page-2', target: { level: 'page', point: { x: 30, y: 52 } } })

  const spv = await json(await api['invest-3']!.get(docUrl))
  expect(spv.threads.map((t: any) => t.id)).toEqual([memberThread])
  expect(spv.threads[0].author).toBeUndefined()
  const board = await json(await api.board!.get(docUrl))
  expect(board.threads.length).toBe(1)
  expect(board.threads[0].kind).toBe('founder_question')
  expect(JSON.stringify(board)).not.toContain('E2E agent')
  expect(JSON.stringify(spv)).not.toContain('E2E agent')
})

test('the committee replies; the member sees "the committee", nobody else can reply', async () => {
  const reply = (who: string, id: string) =>
    api[who]!.post(`/api/member/deals/${slug}/comments/${id}/reply`, {
      data: { body: 'E2E: checked with the founder, 40 is right' },
      failOnStatusCode: false,
    })
  await json(await reply('committee-board', memberThread))
  await json(await reply('committee-board', agentThread))
  await json(await reply('invest-3', memberThread), 404)
  await json(await reply('board', agentThread), 404)
  const spv = await json(await api['invest-3']!.get(docUrl))
  expect(spv.threads[0].replies.length).toBe(1)
  expect(spv.threads[0].replies[0].author).toBeUndefined()
})

test("the case's input list and the agents' feed carry the place", async () => {
  const caseSpv = await json(await api['invest-3']!.get(`/api/member/deals/${slug}`))
  const mine = caseSpv.comments.find((c: any) => c.id === memberThread)
  expect(mine.place).toMatchObject({ documentKey: 'deck', version: 1, page: 2 })
  expect(caseSpv.comments.length).toBe(1)
  const caseCommittee = await json(await api['committee-board']!.get(`/api/member/deals/${slug}`))
  // Roots only: replies stay in their thread.
  expect(caseCommittee.comments.length).toBe(4)
  expect(caseCommittee.comments.find((c: any) => c.id === agentThread).agent).toEqual({ name: 'e2e committee-board' })

  const feed = await (await readOnly.get(`/api/admin/comments?deal=${slug}`)).json()
  const fromAgent = feed.comments.find((c: any) => c.id === agentThread)
  expect(fromAgent).toMatchObject({
    author: null,
    byKind: 'agent',
    agent: { name: 'e2e committee-board' },
    place: { document: { key: 'deck', version: 1 }, page: 1, point: { x: 70, y: 40 } },
  })
  expect(feed.comments.filter((c: any) => c.parentId).length).toBe(2)
})

test('material not shared: the deck view is the 404, for writing too', async () => {
  await db()`UPDATE pipeline_deals SET investor_visible = false WHERE slug = ${slug}`
  try {
    await json(await api['invest-3']!.get(docUrl), 404)
    expect(
      (await api['invest-3']!.post(docUrl, { data: { kind: 'comment', body: 'x' }, failOnStatusCode: false })).status(),
    ).toBe(404)
    // The committee always sees the material.
    await json(await api['committee-board']!.get(docUrl))
  } finally {
    await db()`UPDATE pipeline_deals SET investor_visible = true WHERE slug = ${slug}`
  }
})

test('in the browser: the committee opens the deck from Materialet and pins by a tap', async ({ browser }) => {
  const { page, errors, close } = await pageAs(browser, 'committee-board')
  await page.goto(`/member/caser/${slug}#materiale`)
  const row = page.locator('#materiale a.doc-main')
  await expect(row).toHaveAttribute('href', `/member/caser/${slug}/dokument/deck`)
  await expect(page.locator('#materiale a.doc-raw')).toHaveAttribute('href', /\/api\/member\/deals\/.+\/documents\//)
  await page.screenshot({ path: `${DIR}/committee-case-materiale.png`, fullPage: false })
  await row.click()
  const frame = page.frameLocator('iframe.dv-frame')
  await expect(frame.locator('section.slide')).toHaveCount(3, { timeout: 60_000 })
  // Page 1, one at a time: the agent's pin is there, at its point.
  await expect(frame.locator('#page-1 .pin')).toHaveCount(1)
  await page.screenshot({ path: `${DIR}/committee-deck-page1.png` })
  // Open the agent's thread from its pin: labelled as an agent.
  await frame.locator('#page-1 .pin').click()
  await expect(page.locator('.dcl-panel')).toContainText('E2E agent: ARR on page 1')
  await expect(page.locator('.dcl-panel .kind-agent')).toBeVisible()
  await page.screenshot({ path: `${DIR}/committee-agent-thread.png` })
  await page.locator('.dcl-panel').getByRole('button', { name: 'Lukk' }).click()
  // Next page, switch on "Kommenter", tap a point.
  await page.getByRole('button', { name: 'Neste' }).click()
  await expect(frame.locator('#page-2 .pin')).toHaveCount(1)
  await page.locator('.comment-toggle').click()
  await frame.locator('#page-2 .pg').click({ position: { x: 200, y: 120 } })
  await expect(page.locator('.dcl-panel')).toContainText('Side 2')
  await page.locator('.dcl-panel textarea:not(.v-textarea__sizer)').fill('E2E: committee pin from the browser')
  await page.locator('.dcl-panel').getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.locator('.dcl-panel')).toContainText('E2E: committee pin from the browser')
  await expect(frame.locator('#page-2 .pin')).toHaveCount(2)
  await page.screenshot({ path: `${DIR}/committee-new-pin.png` })
  expect(errors).toEqual([])
  await close()
  const committee = await json(await api['committee-board']!.get(docUrl))
  const mine = committee.threads.find((t: any) => t.body === 'E2E: committee pin from the browser')
  expect(mine).toMatchObject({ slide: 'page-2', target: { level: 'page' } })
  expect(mine.target.point.x).toBeGreaterThan(0)
})

test('in the browser, on a phone: an SPV member sees only their own pin', async ({ browser }) => {
  const { page, errors, close } = await pageAs(browser, 'invest-3', PHONE)
  const frame = await openDeck(page)
  await expect(frame.locator('#page-1 .pin')).toHaveCount(0)
  await page.screenshot({ path: `${DIR}/member-phone-page1.png` })
  await page.getByRole('button', { name: 'Neste' }).click()
  await expect(frame.locator('#page-2 .pin')).toHaveCount(1)
  await frame.locator('#page-2 .pin').click()
  await expect(page.locator('.dcl-panel')).toContainText('page 2 says 40 customers')
  await expect(page.locator('.dcl-panel')).toContainText('Komiteen')
  await expect(page.locator('.dcl-panel')).not.toContainText('E2E agent')
  await page.screenshot({ path: `${DIR}/member-phone-thread.png` })
  expect(errors).toEqual([])
  await close()
})
