import { mkdirSync } from 'node:fs'
import { type Browser, expect, type Page, test } from '@playwright/test'
import { e2eEnv } from './support/guard'
import { db } from './support/meeting'
import { RUN_DIR } from './support/run'
import { sessionCookies } from './support/session'

// The CTORI confirmation step end to end (ctori-4 item formation, Snorre 2026-12-21;
// server/utils/investConfirmation.ts, hq migration 057, which must be on the branch, and the
// preview server started with NUXT_PII_KEYS and NUXT_PII_READER_PERSON_IDS):
//   - a returning holding subscriber only confirms (everything prefilled);
//   - a Norwegian personal subscriber fills address, phone and fødselsnummer; the number is
//     ciphertext in Neon and never comes back from the API;
//   - a Swede sees the personnummer field and the BankID question;
//   - a new holding is looked up in Brreg by org nr;
//   - the committee sees who confirmed and what is missing (no values);
//   - only the PII reader gets the export, and only with a fresh sign-in, one audit row each.
// The people are synthetic ("E2E ..."), created on the branch and deleted after; the offering's
// status is set to committing ON THE BRANCH and put back. Screens in `.run/confirmation/`.

test.describe.configure({ mode: 'serial', timeout: 120_000 })

const SLUG = 'ctori-4'
const DIR = `${RUN_DIR}/confirmation`
const PHONE = { width: 390, height: 844 }
const DESKTOP = { width: 1280, height: 900 }
const READER = process.env.NUXT_PII_READER_PERSON_IDS?.split(',')[0] ?? 'ffef15b7-b23e-4fde-bbf2-69e2e177c56b'
const FNR = '01019000083' // a valid-checksum test number, not a person
const SYNTH_ORG = '999999999' // mod 11 ok, not in Brreg

let offeringId = ''
let statusBefore = ''
const people: Record<string, { id: string; name: string }> = {}

async function person(
  key: string,
  name: string,
  chapter: string,
  sub: Record<string, unknown>,
  extra?: (id: string) => Promise<void>,
) {
  const sql = db()
  const [p] = (await sql`INSERT INTO persons (name, status) VALUES (${name}, 'active') RETURNING id`) as {
    id: string
  }[]
  await sql`INSERT INTO memberships (person_id, group_id) SELECT ${p!.id}, id FROM network_groups WHERE slug = ${chapter}`
  await sql`INSERT INTO contact_infos (person_id, type, label, value, is_primary) VALUES (${p!.id}, 'email', 'primary', ${`${key}@e2e.invalid`}, true)`
  if (extra) await extra(p!.id)
  await sql`
    INSERT INTO invest_subscriptions (offering_id, person_id, phase, interest_level, amount_nok, vehicle, organization_id, source)
    VALUES (${offeringId}, ${p!.id}, 'interest', ${sub.level as string}, ${sub.amount as number}, ${sub.vehicle as string},
            ${(sub.org as string) ?? null}, 'portal')`
  people[key] = { id: p!.id, name }
}

async function pageAs(browser: Browser, personId: string, name: string, viewport = PHONE, locale = 'nb-NO') {
  const env = e2eEnv()
  const phone = viewport === PHONE
  const ctx = await browser.newContext({ viewport, locale, isMobile: phone, hasTouch: phone })
  await ctx.addCookies(sessionCookies(personId, name, env.sessionSecret, env.baseUrl))
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  return { page, errors, ctx, close: () => ctx.close() }
}

async function openConfirm(page: Page) {
  await page.goto(`/member/invest/${SLUG}`)
  await expect(page.locator('#bekreft')).toBeVisible({ timeout: 30_000 })
}

test.beforeAll(async () => {
  mkdirSync(DIR, { recursive: true })
  const sql = db()
  const [t] = (await sql`SELECT to_regclass('person_national_ids') AS t`) as { t: string | null }[]
  test.skip(!t?.t, 'hq migration 057 is not on this branch')
  const [o] = (await sql`SELECT id, status FROM invest_offerings WHERE slug = ${SLUG}`) as any[]
  offeringId = o.id
  statusBefore = o.status
  await sql`UPDATE invest_offerings SET status = 'committing' WHERE id = ${offeringId}`

  // A: a returning holding subscriber with everything (state a in the design)
  const [org] = (await sql`
    INSERT INTO organizations (name, org_number, registry_country, org_form, role)
    VALUES ('E2E Kari Holding AS', ${SYNTH_ORG}, 'NO', 'AS', 'holding')
    ON CONFLICT (registry_country, org_number) WHERE org_number IS NOT NULL DO UPDATE SET name = EXCLUDED.name
    RETURNING id`) as { id: string }[]
  await sql`DELETE FROM postal_addresses WHERE organization_id = ${org!.id}`
  await sql`INSERT INTO postal_addresses (organization_id, street, postal_code, city, source, observed_at)
            VALUES (${org!.id}, 'Testveien 1', '0150', 'Oslo', 'brreg', now())`
  await person(
    'kari',
    'E2E Kari Nordmann',
    'cto-roundtable',
    { level: 'yes', amount: 100000, vehicle: 'holding', org: org!.id },
    async (id) => {
      await sql`INSERT INTO person_organizations (person_id, organization_id, relationship_type) VALUES (${id}, ${org!.id}, 'owner')`
      await sql`INSERT INTO contact_infos (person_id, type, label, value, is_primary) VALUES (${id}, 'phone', 'mobil', '+4790000001', true)`
    },
  )
  // B: a Norwegian personal subscriber with nothing but name and e-mail
  await person('ola', 'E2E Ola Personlig', 'cto-roundtable', { level: 'yes', amount: 50000, vehicle: 'personal' })
  // C: a Swede who said maybe
  await person('astrid', 'E2E Astrid Svensson', 'roundtable-sweden', {
    level: 'maybe',
    amount: 50000,
    vehicle: 'unsure',
  })
  // D: a holding subscriber with no holding on file
  // E: a member who never answered
  await person('nils', 'E2E Nils Nykommer', 'cto-roundtable', { level: 'yes', amount: 50000, vehicle: 'personal' })
  await sql`DELETE FROM invest_subscriptions WHERE person_id = ${people.nils!.id}`
  await person('per', 'E2E Per Nyholding', 'cto-roundtable', { level: 'yes', amount: 200000, vehicle: 'holding' })
})

test.afterAll(async () => {
  const sql = db()
  const ids = Object.values(people).map((p) => p.id)
  if (ids.length) {
    await sql`DELETE FROM invest_subscriptions WHERE person_id = ANY(${ids})`
    await sql`DELETE FROM persons WHERE id = ANY(${ids})`
  }
  await sql`DELETE FROM organizations WHERE registry_country = 'NO' AND org_number = ${SYNTH_ORG}`
  if (offeringId) await sql`UPDATE invest_offerings SET status = ${statusBefore} WHERE id = ${offeringId}`
})

test('a returning holding subscriber only confirms', async ({ browser }) => {
  for (const [vp, tag] of [
    [PHONE, 'phone'],
    [DESKTOP, 'desktop'],
  ] as const) {
    const { page, errors, close } = await pageAs(browser, people.kari!.id, people.kari!.name, vp)
    await openConfirm(page)
    const card = page.locator('#bekreft')
    await expect(card).toContainText('E2E Kari Holding AS')
    await expect(card).not.toContainText('Fødselsnummer')
    await card.screenshot({ path: `${DIR}/a-holding-prefilled-${tag}.png` })
    if (tag === 'desktop') {
      await page.getByText('Jeg bekrefter at jeg blir med').click()
      await page.getByRole('button', { name: 'Bekreft', exact: true }).click()
      await expect(page.locator('#invest-confirmed')).toBeVisible()
      await card.screenshot({ path: `${DIR}/a-holding-confirmed-${tag}.png` })
      const [row] =
        (await db()`SELECT phase, committed_at, legal_name FROM invest_subscriptions WHERE person_id = ${people.kari!.id}`) as any[]
      expect(row.phase).toBe('committed')
      expect(row.committed_at).toBeTruthy()
    }
    expect(errors).toEqual([])
    await close()
  }
})

test('a personal subscriber fills in the rest; the number is ciphertext and never comes back', async ({ browser }) => {
  const { page, errors, ctx, close } = await pageAs(browser, people.ola!.id, people.ola!.name, PHONE)
  await openConfirm(page)
  const card = page.locator('#bekreft')
  await expect(card).toContainText('Bare Snorre Edwin kan lese det')
  await card.screenshot({ path: `${DIR}/b-personal-empty-phone.png` })
  await page.getByLabel('Gateadresse').fill('Testgata 2')
  await page.getByLabel('Postnummer').fill('0151')
  await page.getByLabel('Sted').fill('Oslo')
  await page.getByLabel('Mobilnummer').fill('900 00 002')
  await page.getByLabel(/Fødselsnummer eller D-nummer/).fill('01019000084')
  await expect(card).toContainText('ikke et gyldig fødselsnummer')
  await page.getByLabel(/Fødselsnummer eller D-nummer/).fill(FNR)
  await card.screenshot({ path: `${DIR}/b-personal-filled-phone.png` })
  await page.getByText('Jeg bekrefter at jeg blir med').click()
  await page.getByRole('button', { name: 'Bekreft', exact: true }).click()
  await expect(page.locator('#invest-confirmed')).toBeVisible()
  await expect(card).toContainText('slutter på 83')
  await expect(card).toContainText('Bare Snorre Edwin kan lese det')
  await card.screenshot({ path: `${DIR}/b-personal-confirmed-phone.png` })

  const [n] =
    (await db()`SELECT country_code, kind, key_version, encode(ciphertext, 'hex') AS hex FROM person_national_ids WHERE person_id = ${people.ola!.id}`) as any[]
  expect(n.kind).toBe('fnr')
  expect(n.key_version).toBe(1)
  expect(n.hex.includes(Buffer.from(FNR).toString('hex'))).toBe(false)
  // The API never says it back, not even in full JSON.
  const api = await ctx.request.get(`/api/member/invest/${SLUG}/confirmation`)
  const text = await api.text()
  expect(text.includes(FNR)).toBe(false)
  expect(JSON.parse(text).nationalId.kind).toBe('fnr')
  expect(errors).toEqual([])
  await close()
})

test('a Swede sees the personnummer and the BankID question', async ({ browser }) => {
  const { page, errors, close } = await pageAs(browser, people.astrid!.id, people.astrid!.name, PHONE, 'sv-SE')
  await page.goto(`/member/invest/${SLUG}`)
  await expect(page.locator('#bekreft')).toBeVisible({ timeout: 30_000 })
  await page.getByText('Privat, i eget namn').click()
  const card = page.locator('#bekreft')
  await expect(card).toContainText('Personnummer')
  await expect(card).toContainText('svenskt BankID')
  await card.screenshot({ path: `${DIR}/c-sweden-personal-phone.png` })
  await page.getByText('Genom mitt holdingbolag').click()
  await page.getByRole('button', { name: 'Svenskt AB' }).click()
  await card.screenshot({ path: `${DIR}/c-sweden-ab-phone.png` })
  expect(errors).toEqual([])
  await close()
})

test('a new holding is looked up in Brreg by org nr', async ({ browser }) => {
  const { page, errors, close } = await pageAs(browser, people.per!.id, people.per!.name, DESKTOP)
  await openConfirm(page)
  await page.getByLabel('Organisasjonsnummer (9 siffer)').fill('974760673')
  await page.getByLabel('Organisasjonsnummer (9 siffer)').blur()
  const card = page.locator('#bekreft')
  await expect(card).toContainText('REGISTERENHETEN I BRØNNØYSUND', { timeout: 15_000 })
  await card.screenshot({ path: `${DIR}/d-brreg-lookup-desktop.png` })
  await page.getByLabel('Mobilnummer').fill('900 00 004')
  await page.getByText('Jeg bekrefter at jeg blir med').click()
  await page.getByRole('button', { name: 'Bekreft', exact: true }).click()
  await expect(page.locator('#invest-confirmed')).toContainText('REGISTERENHETEN I BRØNNØYSUND')
  const [row] = (await db()`
    SELECT s.phase, o.org_number, o.name, a.source
    FROM invest_subscriptions s JOIN organizations o ON o.id = s.organization_id
    LEFT JOIN postal_addresses a ON a.organization_id = o.id
    WHERE s.person_id = ${people.per!.id}`) as any[]
  expect(row).toMatchObject({ phase: 'committed', org_number: '974760673', name: 'REGISTERENHETEN I BRØNNØYSUND' })
  expect(errors).toEqual([])
  await close()
})

test('someone who never answered can still join while committing, and is asked to confirm at once', async ({
  browser,
}) => {
  const sql = db()
  const { page, errors, close } = await pageAs(browser, people.nils!.id, people.nils!.name)
  await page.goto('/member')
  await expect(page.locator('.invest-banner')).toContainText('er du med?')
  await page.goto(`/member/invest/${SLUG}`)
  await page.getByRole('button', { name: 'Ja, jeg er med' }).click()
  await page
    .getByRole('button', { name: /50.000/ })
    .first()
    .click()
  await page.getByText('Personlig', { exact: true }).click()
  await page.getByRole('button', { name: 'Send svar' }).click()
  await expect(page.locator('#bekreft')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: 'Send svar' })).toHaveCount(0)
  const [row] =
    (await sql`SELECT phase, interest_level FROM invest_subscriptions WHERE person_id = ${people.nils!.id}`) as any[]
  expect(row).toMatchObject({ phase: 'interest', interest_level: 'yes' })
  await page.goto('/member')
  await expect(page.locator('.invest-banner')).toContainText('bekreft at du er med')
  await page.locator('.invest-banner').screenshot({ path: `${DIR}/e-banner-confirm.png` })
  expect(errors).toEqual([])
  await close()
})

test('the committee sees who confirmed and what is missing; only the reader exports, freshly signed in', async ({
  browser,
}) => {
  const [reader] = (await db()`SELECT name FROM persons WHERE id = ${READER}`) as any[]
  const { page, errors, ctx, close } = await pageAs(browser, READER, reader.name, DESKTOP)
  await page.goto(`/member/invest/${SLUG}/komite`)
  const list = page.locator('#invest-confirmations')
  await expect(list).toBeVisible({ timeout: 30_000 })
  await expect(list).toContainText('E2E Ola Personlig')
  await expect(list).not.toContainText(FNR)
  await expect(list).toContainText('Stiftelsesliste')
  // Real members' names are masked; the synthetic E2E rows stay readable.
  const real = list.locator('.row').filter({ hasNotText: 'E2E ' })
  await list.screenshot({ path: `${DIR}/e-committee-list-desktop.png`, mask: [real], maskColor: '#333' })

  const before = Number(
    ((await db()`SELECT count(*) AS n FROM api_audit_log WHERE scope = 'pii:decrypt'`) as any[])[0].n,
  )
  const csv = await ctx.request.get(`/api/member/invest/${SLUG}/komite/stiftelse?format=json`)
  expect(csv.status()).toBe(200)
  expect(csv.headers()['cache-control']).toContain('no-store')
  const body = await csv.json()
  expect(body.stiftere.find((s: any) => s.navn === 'E2E Ola Personlig')?.id).toBe(FNR)
  expect(body.stiftere.find((s: any) => s.navn === 'E2E Kari Holding AS')?.id).toBe(SYNTH_ORG)
  await close()

  // An old session (iat 20 minutes ago): refused with reauth, and logged.
  const env = e2eEnv()
  const stale = await browser.newContext()
  const old = Date.now() - 20 * 60 * 1000
  const payload = JSON.stringify({ personId: READER, name: reader.name, iat: old, exp: old + 86_400_000 })
  const { createHmac } = await import('node:crypto')
  const sig = createHmac('sha256', env.sessionSecret).update(payload).digest('hex')
  const host = new URL(env.baseUrl).hostname
  await stale.addCookies([
    {
      name: 'ctr_session',
      value: encodeURIComponent(payload),
      domain: host,
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
    },
    { name: 'ctr_session_sig', value: sig, domain: host, path: '/', httpOnly: true, secure: true, sameSite: 'Lax' },
  ])
  const r = await stale.request.get(`/api/member/invest/${SLUG}/komite/stiftelse`)
  expect(r.status()).toBe(403)
  await stale.close()

  // Another committee member: the 404, and logged.
  const [other] = (await db()`
    SELECT p.id, p.name FROM memberships m JOIN network_groups g ON g.id = m.group_id JOIN persons p ON p.id = m.person_id
    WHERE g.slug = 'current-komite' AND p.status = 'active' AND p.id <> ${READER} LIMIT 1`) as any[]
  if (other) {
    const o = await pageAs(browser, other.id, other.name, DESKTOP)
    const r2 = await o.ctx.request.get(`/api/member/invest/${SLUG}/komite/stiftelse`)
    expect(r2.status()).toBe(404)
    const conf = await o.ctx.request.get(`/api/member/invest/${SLUG}/komite/confirmations`)
    expect((await conf.json()).canExport).toBe(false)
    await o.close()
  }
  const after = Number(
    ((await db()`SELECT count(*) AS n FROM api_audit_log WHERE scope = 'pii:decrypt'`) as any[])[0].n,
  )
  expect(after - before).toBe(other ? 3 : 2)
  expect(errors).toEqual([])
})
