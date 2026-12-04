import { mkdirSync } from 'node:fs'
import { type Browser, expect, type Page, test } from '@playwright/test'
import { anonymous, apiAs, db } from './support/meeting'
import { cookiesFor, persona, RUN_DIR } from './support/run'

// CTORI questions and FAQ (Snorre 2026-12-04; hq migration 054 must be on the branch, and
// an FAQ loaded there, e.g. `node scripts/invest-faq.mjs import ctori-4 <file> --confirm`).
// The red thread: a question from any place (a slide, the deck as a whole, an FAQ item,
// the offering in general) is one thread, answered by the committee, shared with everyone,
// and put in the FAQ, which points back at it. Checks who sees what at every step, that
// only the committee writes the FAQ (the board alone and members get the 404), the old
// reply/public/withdraw routes on every place, the order, and that origin names nobody.
// Phone screens of the four pages in `.run/ctori-faq/`, names blurred.
//
// ctori-4's status is set ON THE BRANCH (interest) and put back; every thread and FAQ item
// made here is deleted afterwards. Production is never touched.

test.describe.configure({ mode: 'serial', timeout: 120_000 })

const SLUG = 'ctori-4'
const DIR = `${RUN_DIR}/ctori-faq`
const PHONE = { width: 390, height: 844 }
const DESKTOP = { width: 1280, height: 900 }
const TAG = 'E2E-FAQ'
let offeringId = ''
let statusBefore = ''
let firstItem: { id: string; question: string; section: string } = { id: '', question: '', section: '' }

async function setStatus(status: string) {
  await db()`UPDATE invest_offerings SET status = ${status} WHERE id = ${offeringId}`
}

async function cleanup() {
  const sql = db()
  await sql`UPDATE invest_faq_items SET from_thread_id = NULL
            WHERE offering_id = ${offeringId} AND from_thread_id IN (
              SELECT id FROM invest_document_comments WHERE offering_id = ${offeringId} AND body LIKE ${`${TAG}%`})`
  await sql`DELETE FROM invest_document_comments WHERE offering_id = ${offeringId} AND parent_id IN (
              SELECT id FROM invest_document_comments WHERE offering_id = ${offeringId}
              AND (body LIKE ${`${TAG}%`} OR faq_item_id IN (
                SELECT id FROM invest_faq_items WHERE offering_id = ${offeringId} AND question LIKE ${`${TAG}%`})))`
  await sql`DELETE FROM invest_document_comments WHERE offering_id = ${offeringId}
            AND (body LIKE ${`${TAG}%`} OR faq_item_id IN (
              SELECT id FROM invest_faq_items WHERE offering_id = ${offeringId} AND question LIKE ${`${TAG}%`}))`
  await sql`DELETE FROM invest_faq_items WHERE offering_id = ${offeringId} AND question LIKE ${`${TAG}%`}`
}

async function pageAs(
  browser: Browser,
  key: string,
  viewport = PHONE,
): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const phone = viewport === PHONE
  const ctx = await browser.newContext({ viewport, locale: 'nb-NO', isMobile: phone, hasTouch: phone })
  await ctx.addCookies(cookiesFor(persona(key)))
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  return { page, errors, close: () => ctx.close() }
}

async function get(key: string, path: string) {
  const api = await apiAs(key)
  const r = await api.get(`/api/member/invest/${SLUG}${path}`)
  const body = r.status() === 200 ? await r.json() : null
  await api.dispose()
  return { status: r.status(), body }
}

async function post(key: string, path: string, data: object, method: 'post' | 'patch' = 'post') {
  const api = await apiAs(key)
  const r = await api[method](`/api/member/invest/${SLUG}${path}`, { data })
  const body = await r.json().catch(() => null)
  await api.dispose()
  return { status: r.status(), body }
}

test.beforeAll(async () => {
  mkdirSync(DIR, { recursive: true })
  const [o] = (await db()`SELECT id, status FROM invest_offerings WHERE slug = ${SLUG}`) as any[]
  offeringId = o.id
  statusBefore = o.status
  await cleanup()
  await setStatus('interest')
  const [it] = (await db()`
    SELECT id, question, section FROM invest_faq_items
    WHERE offering_id = ${offeringId} AND status = 'published' ORDER BY position LIMIT 1`) as any[]
  expect(it, 'an FAQ is loaded on the branch (scripts/invest-faq.mjs import)').toBeTruthy()
  firstItem = it
})

test.afterAll(async () => {
  await cleanup()
  if (statusBefore) await setStatus(statusBefore)
})

test('the FAQ: published items to members without origin; everything to the committee', async () => {
  const counts = (await db()`
    SELECT count(*) FILTER (WHERE status = 'published')::int AS published, count(*)::int AS total
    FROM invest_faq_items WHERE offering_id = ${offeringId}`) as any[]
  for (const key of ['member', 'sweden', 'invest-3', 'board', 'retired-investor-3']) {
    const { status, body } = await get(key, '/faq')
    expect(status, key).toBe(200)
    expect(body.canManage, key).toBe(false)
    expect(body.items.length, key).toBe(counts[0].published)
    for (const it of body.items) {
      expect(Object.keys(it).sort(), key).toEqual(['answer', 'id', 'question', 'section'])
    }
  }
  const c = await get('committee-board', '/faq')
  expect(c.body.canManage).toBe(true)
  expect(c.body.items.length).toBe(counts[0].total)
  expect(c.body.items[0].origin).toBeDefined()
  expect((await get('retired', '/faq')).status).toBe(403)
  const anon = await anonymous()
  expect((await anon.get(`/api/member/invest/${SLUG}/faq`)).status()).toBe(401)
  await anon.dispose()
})

test('only the committee writes the FAQ: a member, a Swede and the board alone get the 404', async () => {
  const fake = '00000000-0000-4000-8000-000000000000'
  for (const key of ['member', 'sweden', 'board', 'invest-3']) {
    expect((await post(key, '/faq', { section: 'S', question: `${TAG} x`, answer: 'A' })).status, key).toBe(404)
    expect((await post(key, `/faq/${firstItem.id}`, { status: 'retired' }, 'patch')).status, key).toBe(404)
    expect((await post(key, `/faq/${firstItem.id}/move`, { dir: 'down' })).status, key).toBe(404)
    expect((await post(key, `/questions/${fake}/faq`, { section: 'S', question: 'Q', answer: 'A' })).status, key).toBe(
      404,
    )
  }
  const [still] = (await db()`SELECT status FROM invest_faq_items WHERE id = ${firstItem.id}`) as any[]
  expect(still.status).toBe('published')
})

test('the red thread: asked, answered, shared, in the FAQ, from every place', async () => {
  const member = persona('member')
  // 1. A general question for the committee only, and one on an FAQ item for everyone.
  const general = await post('member', '/questions', { body: `${TAG} general: what if I sell my holding?` })
  expect(general.status).toBe(200)
  const onFaq = await post('member', '/questions', {
    body: `${TAG} on the FAQ item`,
    visibility: 'all',
    faqItemId: firstItem.id,
  })
  expect(onFaq.status).toBe(200)
  expect(
    (await post('member', '/questions', { body: `${TAG} x`, faqItemId: '00000000-0000-4000-8000-000000000000' }))
      .status,
  ).toBe(400)
  // On the deck: as a whole ("Spør om presentasjonen") and on a slide.
  const deck = await get('member', '/documents/deck/comments')
  const slide = deck.body.outline[1]?.id ?? deck.body.outline[0]?.id
  const whole = await post('member', '/documents/deck/comments', { kind: 'question', body: `${TAG} whole deck` })
  expect(whole.status).toBe(200)
  const onSlide = await post('member', '/documents/deck/comments', {
    kind: 'comment',
    body: `${TAG} on a slide`,
    slide,
    visibility: 'all',
  })
  expect(onSlide.status).toBe(200)

  // Every row has the offering; a place each.
  const rows = (await db()`
    SELECT id, offering_id, document_id, faq_item_id, slide FROM invest_document_comments
    WHERE id = ANY(${[general.body.id, onFaq.body.id, whole.body.id, onSlide.body.id]})`) as any[]
  for (const r of rows) expect(r.offering_id).toBe(offeringId)
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]))
  expect(byId[general.body.id].document_id).toBeNull()
  expect(byId[general.body.id].faq_item_id).toBeNull()
  expect(byId[onFaq.body.id].faq_item_id).toBe(firstItem.id)
  expect(byId[whole.body.id].document_id).not.toBeNull()
  expect(byId[whole.body.id].slide).toBeNull()

  // 2. The member sees all four as theirs, with their place.
  const mine = (await get('member', '/questions')).body.threads.filter((t: any) => t.body.startsWith(TAG))
  const place = Object.fromEntries(mine.map((t: any) => [t.id, t.place]))
  expect(place[general.body.id].kind).toBe('general')
  expect(place[onFaq.body.id]).toMatchObject({ kind: 'faq', faqItemId: firstItem.id, faqQuestion: firstItem.question })
  expect(place[whole.body.id]).toMatchObject({ kind: 'document', documentKey: 'deck' })
  expect(place[onSlide.body.id]).toMatchObject({ kind: 'slide', documentKey: 'deck', slide })
  expect(place[onSlide.body.id].slideNumber).toBeGreaterThan(0)

  // Another member: only what was shared with everyone, the writer named (PUBLIC_SHOWS_AUTHOR).
  let other = (await get('invest-3', '/questions')).body.threads.filter((t: any) => t.body.startsWith(TAG))
  expect(other.map((t: any) => t.id).sort()).toEqual([onFaq.body.id, onSlide.body.id].sort())
  expect(other.find((t: any) => t.id === onFaq.body.id).author.name).toBe(member.name)
  // The FAQ page carries the thread on its item, for everyone.
  const faqThreads = (await get('invest-3', '/faq')).body.threads.filter((t: any) => t.body.startsWith(TAG))
  expect(faqThreads.map((t: any) => t.id)).toEqual([onFaq.body.id])

  // 3. The committee sees everything with names, and answers: the general one for everyone,
  //    the FAQ one privately (the old reply route works on every place).
  const inbox = (await get('committee-board', '/questions')).body
  expect(inbox.canReply).toBe(true)
  const ours = inbox.threads.filter((t: any) => t.body.startsWith(TAG))
  expect(ours).toHaveLength(4)
  for (const t of ours) expect(t.author.name).toBe(member.name)
  expect(inbox.sections).toContain(firstItem.section)
  expect((await post('member', `/comments/${general.body.id}/reply`, { body: 'x' })).status).toBe(403)
  const r1 = await post('committee-board', `/comments/${general.body.id}/reply`, {
    body: `${TAG} reply: it stays yours`,
    public: true,
  })
  expect(r1.status).toBe(200)
  const r2 = await post('committee-board', `/comments/${onFaq.body.id}/reply`, { body: `${TAG} private reply` })
  expect(r2.status).toBe(200)
  const [reply2] =
    (await db()`SELECT faq_item_id, offering_id FROM invest_document_comments WHERE id = ${r2.body.id}`) as any[]
  expect(reply2).toEqual({ faq_item_id: firstItem.id, offering_id: offeringId })

  // Shared by the answer: another member sees the general question WITHOUT the asker's name.
  other = (await get('invest-3', '/questions')).body.threads.filter((t: any) => t.body.startsWith(TAG))
  const shared = other.find((t: any) => t.id === general.body.id)
  expect(shared.public).toBe(true)
  expect(shared.author).toBeUndefined()
  expect(shared.replies.map((r: any) => r.body)).toEqual([`${TAG} reply: it stays yours`])
  expect(shared.replies[0].author).toBeUndefined()
  // The private reply on a shared question is the asker's only.
  expect(other.find((t: any) => t.id === onFaq.body.id).replies).toHaveLength(0)
  const ownFaq = (await get('member', '/questions')).body.threads.find((t: any) => t.id === onFaq.body.id)
  expect(ownFaq.replies).toHaveLength(1)

  // 4. "Legg i FAQ-en": a published item that points back at the thread, origin without names.
  const promoted = await post('committee-board', `/questions/${general.body.id}/faq`, {
    section: firstItem.section,
    question: `${TAG} What if I sell my holding company?`,
    answer: `${TAG} The shares stay with the holding.\n\n- one\n- **two**`,
  })
  expect(promoted.status).toBe(200)
  const [item] = (await db()`
    SELECT status, from_thread_id, origin, published_at, section FROM invest_faq_items WHERE id = ${promoted.body.id}`) as any[]
  expect(item.status).toBe('published')
  expect(item.from_thread_id).toBe(general.body.id)
  expect(item.published_at).not.toBeNull()
  expect(item.origin).toEqual([
    { kind: 'thread', label: 'Member question in the portal', date: expect.any(String), ref: general.body.id },
  ])
  expect(JSON.stringify(item.origin)).not.toContain(member.name)
  // It lands at the end of its section, and the section's items stay together.
  const order = (await get('committee-board', '/faq')).body.items as any[]
  const sectionItems = order
    .map((it, i) => [it.section, i] as const)
    .filter(([s]) => s === firstItem.section)
    .map(([, i]) => i)
  expect(sectionItems.at(-1)! - sectionItems[0]! + 1).toBe(sectionItems.length)
  expect(order[sectionItems.at(-1)!].id).toBe(promoted.body.id)
  // Everyone sees the item, and the thread says it is in the FAQ.
  const faqForMember = (await get('invest-3', '/faq')).body.items
  expect(faqForMember.some((it: any) => it.id === promoted.body.id)).toBe(true)
  other = (await get('invest-3', '/questions')).body.threads
  expect(other.find((t: any) => t.id === general.body.id).faqItem).toEqual({
    id: promoted.body.id,
    question: `${TAG} What if I sell my holding company?`,
  })

  // 5. Order, retire: a move swaps within the section; a retired item is gone for members.
  const up = await post('committee-board', `/faq/${promoted.body.id}/move`, { dir: 'up' })
  expect(up.status).toBe(200)
  const after = (await get('committee-board', '/faq')).body.items as any[]
  const i = after.findIndex((it) => it.id === promoted.body.id)
  expect(after[i + 1].section).toBe(firstItem.section)
  expect((await post('committee-board', `/faq/${promoted.body.id}/move`, { dir: 'sideways' })).status).toBe(400)
  expect((await post('committee-board', `/faq/${promoted.body.id}`, { question: '' }, 'patch')).status).toBe(400)
  expect((await post('committee-board', `/faq/${promoted.body.id}`, { status: 'retired' }, 'patch')).status).toBe(200)
  expect((await get('invest-3', '/faq')).body.items.some((it: any) => it.id === promoted.body.id)).toBe(false)
  expect(
    (await get('invest-3', '/questions')).body.threads.find((t: any) => t.id === general.body.id).faqItem,
  ).toBeNull()
  expect((await post('committee-board', `/faq/${promoted.body.id}`, { status: 'published' }, 'patch')).status).toBe(200)
  // A new item in a new section goes last, as a draft that members do not see.
  const fresh = await post('committee-board', '/faq', {
    section: `${TAG} section`,
    question: `${TAG} new?`,
    answer: 'Yes.',
  })
  expect(fresh.status).toBe(200)
  const last = (await get('committee-board', '/faq')).body.items.at(-1)
  expect(last).toMatchObject({ id: fresh.body.id, status: 'draft' })
  expect((await get('member', '/faq')).body.items.some((it: any) => it.id === fresh.body.id)).toBe(false)
  // A member cannot ask on a draft.
  expect((await post('member', '/questions', { body: `${TAG} draft?`, faqItemId: fresh.body.id })).status).toBe(400)

  // 6. Every write names its writer for the audit trail.
  const audit = (await db()`
    SELECT action, changed_by FROM audit_log WHERE table_name = 'invest_faq_items' AND row_id = ${promoted.body.id}
    ORDER BY changed_at LIMIT 1`) as any[]
  expect(audit[0]).toEqual({ action: 'INSERT', changed_by: `portal:${persona('committee-board').personId}` })
  const auditQ = (await db()`
    SELECT changed_by FROM audit_log WHERE table_name = 'invest_document_comments' AND row_id = ${general.body.id} LIMIT 1`) as any[]
  expect(auditQ[0].changed_by).toBe(`portal:${member.personId}`)

  // 7. Withdraw works on a thread in the FAQ, and it leaves the shared list.
  expect((await post('member', `/comments/${onFaq.body.id}/withdraw`, {})).status).toBe(200)
  other = (await get('invest-3', '/faq')).body.threads
  expect(other.some((t: any) => t.id === onFaq.body.id)).toBe(false)
})

test('the offering page: the deck first, then the FAQ and question cards', async ({ browser }) => {
  const { body } = await get('member', '')
  expect(body.faq.items).toBeGreaterThan(0)
  expect(typeof body.questions.shared).toBe('number')
  expect(body.questions.waiting).toBeUndefined()
  expect((await get('committee-board', '')).body.questions.waiting).toEqual(expect.any(Number))

  const { page, errors, close } = await pageAs(browser, 'member')
  await page.goto(`/member/invest/${SLUG}`)
  const cards = page.locator('.qa-cards')
  await expect(cards).toBeVisible({ timeout: 20_000 })
  const deckTop = await page.locator('.doc-card').first().boundingBox()
  const signupTop = await page.locator('#nettmote').boundingBox()
  expect(deckTop!.y).toBeLessThan(signupTop!.y)
  await expect(page.locator('.committee-link')).toHaveCount(0)
  await page.screenshot({ path: `${DIR}/offering-phone.png` })
  expect(errors).toEqual([])
  await close()
})

test('phone screens: FAQ, Spørsmål og svar, the deck, the committee inbox', async ({ browser }) => {
  // Something to show: a shared question with an answer, from the member, on the FAQ item.
  const q = await post('member', '/questions', {
    body: `${TAG} Do I get a vote on every company?`,
    visibility: 'all',
    faqItemId: firstItem.id,
  })
  await post('committee-board', `/comments/${q.body.id}/reply`, {
    body: `${TAG} Yes: every member of the SPV votes.`,
    public: true,
  })
  const waiting = await post('invest-3', '/questions', { body: `${TAG} When is the money drawn?` })
  expect(waiting.status).toBe(200)
  // Names blurred in the page itself: a mask drifts once the page has scrolled.
  const blurNames = (page: Page) =>
    page.addStyleTag({ content: '.asker, .reply-by, .qt .meta, .it .meta { filter: blur(6px) !important; }' })

  // FAQ, one item open by its link.
  {
    const { page, errors, close } = await pageAs(browser, 'member')
    await page.goto(`/member/invest/${SLUG}/faq`)
    await expect(page.getByRole('heading', { name: firstItem.section })).toBeVisible({ timeout: 20_000 })
    await blurNames(page)
    await page.screenshot({ path: `${DIR}/faq-top-phone.png` })
    await page.goto(`/member/invest/${SLUG}/faq#faq-${firstItem.id}`)
    const item = page.locator(`#faq-${firstItem.id}`)
    await expect(item.getByText(`${TAG} Do I get a vote on every company?`)).toBeVisible({ timeout: 20_000 })
    await blurNames(page)
    await expect(item.getByRole('button', { name: 'Spør om dette' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'still et eget spørsmål' })).toBeVisible()
    await page.screenshot({ path: `${DIR}/faq-phone.png` })
    // "Spør om dette" opens the composer under the answer, "bare komiteen" by default.
    await item.getByRole('button', { name: 'Spør om dette' }).click()
    await expect(item.locator('.qc')).toBeVisible()
    await expect(item.locator('.qc .qc-on')).toHaveText('Bare komiteen')
    await page.screenshot({ path: `${DIR}/faq-ask-phone.png` })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    expect(errors).toEqual([])
    await close()
  }
  // Spørsmål og svar: the composer, shared with everyone (with a place chip), the member's own.
  {
    const { page, errors, close } = await pageAs(browser, 'invest-3')
    await page.goto(`/member/invest/${SLUG}/sporsmal`)
    await expect(page.getByRole('heading', { name: 'Still et spørsmål' })).toBeVisible({ timeout: 20_000 })
    await blurNames(page)
    const sharedQ = page.locator('.qt', { hasText: `${TAG} Do I get a vote on every company?` })
    await expect(sharedQ.locator('.place-chip')).toContainText(`FAQ: `)
    await expect(page.locator('.qt', { hasText: `${TAG} When is the money drawn?` }).locator('.status')).toHaveText(
      'Venter på svar',
    )
    await page.screenshot({
      path: `${DIR}/sporsmal-phone.png`,
      fullPage: true,
    })
    // The chip goes back to the FAQ item, opened.
    await sharedQ.locator('.place-chip').click()
    await expect(page).toHaveURL(new RegExp(`/faq#faq-${firstItem.id}$`))
    await expect(page.locator(`#faq-${firstItem.id} .v-expansion-panel-text`)).toBeVisible({ timeout: 20_000 })
    expect(errors).toEqual([])
    await close()
  }
  // The deck: no list under it; "Spør om presentasjonen" asks about the whole deck.
  {
    const { page, errors, close } = await pageAs(browser, 'member')
    await page.goto(`/member/invest/${SLUG}/dokument/deck`)
    await expect(page.locator('.shared-line')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('heading', { name: 'Kommentarer og spørsmål', level: 2 })).toHaveCount(0)
    // The frame says ready (the slide counter) before the screenshot; both toolbar buttons show an icon.
    await expect(page.locator('.dv-counter')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.ask-deck .v-icon')).toBeVisible()
    await expect(page.locator('.comment-toggle .v-icon')).toBeVisible()
    // Every toolbar button fits on a phone (the fullscreen one is last).
    const bar = await page.locator('.dv-bar').boundingBox()
    const full = await page.getByRole('button', { name: 'Fullskjerm' }).boundingBox()
    expect(full!.x + full!.width).toBeLessThanOrEqual(bar!.x + bar!.width + 1)
    await page.waitForTimeout(800)
    await page.screenshot({ path: `${DIR}/deck-phone.png` })
    await page.getByRole('button', { name: 'Spør om presentasjonen' }).click()
    const panel = page.locator('.dcl-panel')
    await expect(panel.getByRole('heading', { name: 'Spørsmål om presentasjonen' })).toBeVisible()
    await expect(panel.getByText('Hele presentasjonen')).toBeVisible()
    await page.screenshot({ path: `${DIR}/deck-ask-phone.png` })
    expect(errors).toEqual([])
    await close()
  }
  // The committee's inbox, waiting first, and its FAQ tab; and the five menu items on a desktop.
  {
    const { page, errors, close } = await pageAs(browser, 'committee-board')
    await page.goto(`/member/invest/${SLUG}/komite/sporsmal`)
    const card = page.locator('.it', { hasText: `${TAG} When is the money drawn?` })
    await expect(card).toBeVisible({ timeout: 20_000 })
    await blurNames(page)
    await expect(card.getByRole('button', { name: 'Legg i FAQ-en' })).toBeVisible()
    await expect(card.getByText('Bare komiteen ser spørsmålet')).toBeVisible()
    await page.screenshot({ path: `${DIR}/inbox-phone.png`, fullPage: true })
    // Promote from the page: the dialog is prefilled with the question.
    await card.getByRole('button', { name: 'Legg i FAQ-en' }).click()
    const dialog = page.locator('.v-dialog')
    await expect(dialog.getByLabel('Spørsmål', { exact: true })).toHaveValue(`${TAG} When is the money drawn?`)
    await page.screenshot({ path: `${DIR}/inbox-promote-phone.png` })
    await dialog.getByRole('button', { name: 'Avbryt' }).click()
    await page.getByRole('tab', { name: /^FAQ/ }).click()
    await expect(page.getByRole('button', { name: 'Nytt punkt' })).toBeVisible()
    await page.screenshot({ path: `${DIR}/inbox-faq-phone.png`, fullPage: true })
    expect(errors).toEqual([])
    await close()
  }
  {
    const { page, close } = await pageAs(browser, 'committee-board', DESKTOP)
    await page.goto(`/member/invest/${SLUG}/faq`)
    for (const name of ['Som medlem', 'FAQ', 'Spørsmål og svar', 'Komitésiden', 'Spørsmål (komiteen)'])
      await expect(page.locator('.nav-sub', { hasText: new RegExp(`^${name.replace(/[()]/g, '\\$&')}$`) })).toBeVisible(
        { timeout: 20_000 },
      )
    await close()
    const m = await pageAs(browser, 'member', DESKTOP)
    await m.page.goto(`/member/invest/${SLUG}/faq`)
    await expect(m.page.locator('.nav-sub', { hasText: 'Spørsmål og svar' })).toBeVisible({ timeout: 20_000 })
    await expect(m.page.locator('.nav-sub', { hasText: 'Komitésiden' })).toHaveCount(0)
    await expect(m.page.locator('.nav-sub', { hasText: 'Spørsmål (komiteen)' })).toHaveCount(0)
    // A member who opens the inbox gets nothing of it.
    await m.page.goto(`/member/invest/${SLUG}/komite/sporsmal`)
    await expect(m.page.getByText('Fant ikke denne siden.')).toBeVisible({ timeout: 20_000 })
    await expect(m.page.locator('.it')).toHaveCount(0)
    await m.close()
  }
})
