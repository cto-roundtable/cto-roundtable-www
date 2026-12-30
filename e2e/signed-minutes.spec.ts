import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { cookieHeader, cookiesFor, persona } from './support/run'

// The signed PDF of an årsmøte, filed by the board on the meeting's page. Writes, so: hq
// migrations 058 and 059 on the branch, the årsmøte synced into it, and the preview server
// started with BOARD_PROTOCOLS_DIR (a folder instead of the production bucket).

const SLUG = '2026-12-08-ekstraordinaert-arsmote'
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text} ${randomUUID()}\n%%EOF\n`)

test.describe.configure({ mode: 'serial' })

test('the board files the signed PDF, opens it, and replaces it with a new version', async ({ page, context }) => {
  await context.addCookies(cookiesFor(persona('board')))
  await page.goto(`/member/board/${SLUG}`)
  const section = page.locator('[data-test="signed-minutes"]')
  await expect(section.getByRole('heading', { name: 'Signert protokoll' })).toBeVisible()

  const file = async (data: Buffer) => {
    await section
      .locator('input[type=file]')
      .setInputFiles({ name: 'signert.pdf', mimeType: 'application/pdf', buffer: data })
    const submit = section.getByRole('button', { name: 'Legg inn signert protokoll' })
    await expect(submit, 'nobody is preselected as a signer').toBeDisabled()
    await section.getByLabel('Møteleder').selectOption({ index: 1 })
    await section.getByLabel('Signerte også').selectOption({ index: 1 })
    await expect(submit, 'the same person twice').toBeDisabled()
    await section.getByLabel('Signerte også').selectOption({ index: 2 })
    // The page has the new version when the list has been fetched again after the upload.
    const posted = page.waitForResponse((r) => r.url().endsWith('/signed-minutes') && r.status() === 201)
    await submit.click()
    const { protocol } = await (await posted).json()
    await expect(section.getByRole('link', { name: 'Åpne signert PDF' })).toHaveAttribute(
      'href',
      new RegExp(protocol.id),
    )
  }

  // A file from an earlier run on the same branch: replace it, so the spec can be rerun.
  await expect(section.getByText(/Ikke lagt inn ennå|Åpne signert PDF/)).toBeVisible()
  const replace = section.getByRole('button', { name: 'Bytt fil' })
  if (await replace.isVisible()) await replace.click()

  const first = pdf('first')
  await file(first)
  await expect(section.getByText(/møteleder, Mobai/)).toBeVisible()
  const link = section.getByRole('link', { name: 'Åpne signert PDF' })
  const firstUrl = (await link.getAttribute('href'))!
  expect((await (await page.request.get(firstUrl)).body()).equals(first)).toBe(true)
  await section.getByRole('button', { name: 'Sjekk at filen er uendret' }).click()
  await expect(section.getByText('Filen er uendret.')).toBeVisible()
  await page.screenshot({ path: 'e2e/.run/signed-minutes.png', fullPage: true })

  const second = pdf('second')
  await section.getByRole('button', { name: 'Bytt fil' }).click()
  await page.reload()
  await section.getByRole('button', { name: 'Bytt fil' }).click()
  await file(second)
  await expect(link).not.toHaveAttribute('href', firstUrl)
  expect((await (await page.request.get((await link.getAttribute('href'))!)).body()).equals(second)).toBe(true)
  // The first file is still there, as replaced.
  expect((await (await page.request.get(firstUrl)).body()).equals(first)).toBe(true)
  await expect(section.getByRole('link', { name: /^versjon \d+$/ }).first()).toBeVisible()
})

test('only the board, only a PDF, two different people, only an årsmøte', async ({ request, baseURL }) => {
  const board = { cookie: cookieHeader(persona('board')) }
  const member = { cookie: cookieHeader(persona('member')) }
  const url = (slug: string) => `${baseURL}/api/member/board/meetings/${slug}/signed-minutes`
  const { members } = await (await request.get(`${baseURL}/api/member/board/members`, { headers: board })).json()
  const sign = (a: string, b: string) =>
    JSON.stringify([
      { personId: a, role: 'chair', signedAt: '2026-12-29' },
      { personId: b, role: 'member', signedAt: '2026-12-29' },
    ])
  const form = (over: Record<string, unknown> = {}) => ({
    file: { name: 's.pdf', mimeType: 'application/pdf', buffer: pdf('x') },
    signatures: sign(members[0].id, members[1].id),
    method: 'mobai',
    ...over,
  })
  const post = async (slug: string, headers: Record<string, string>, over = {}) =>
    (await request.post(url(slug), { headers, multipart: form(over) as any })).status()

  expect(await post(SLUG, member)).toBe(403)
  expect(await post(SLUG, {})).toBe(401)
  expect(await post('2026-11-19-styremote-3', board), 'a styremøte issues its protocol').toBe(409)
  expect(
    await post(SLUG, board, { file: { name: 's.pdf', mimeType: 'application/pdf', buffer: Buffer.from('hi') } }),
  ).toBe(422)
  expect(await post(SLUG, board, { signatures: sign(members[0].id, members[0].id) })).toBe(422)
  expect(await post(SLUG, board, { signatures: sign(members[0].id, persona('member').personId) })).toBe(422)
  expect(await post(SLUG, board, { method: 'crayon' })).toBe(422)

  // The filed PDF is as closed as the page, and the styreprotokoll route cannot swap it.
  const { protocols } = await (
    await request.get(`${baseURL}/api/member/board/meetings/${SLUG}/protocols`, { headers: board })
  ).json()
  const id = protocols[0].id
  const file = `${baseURL}/api/member/board/protocols/${id}/pdf?signed=1`
  expect((await request.get(file, { headers: member })).status()).toBe(403)
  expect((await request.get(file)).status()).toBe(401)
  const swap = await request.post(`${baseURL}/api/member/board/protocols/${id}/signed`, {
    headers: board,
    multipart: form() as any,
  })
  expect(swap.status()).toBe(409)
})

test('a styreprotokoll is still issued in the portal and takes its signed file', async ({ request, baseURL }) => {
  const board = { cookie: cookieHeader(persona('board')) }
  const { members } = await (await request.get(`${baseURL}/api/member/board/members`, { headers: board })).json()
  const issued = await request.post(`${baseURL}/api/member/board/meetings/2026-11-19-styremote-3/protocol`, {
    headers: board,
    data: { chairPersonId: members[0].id, secondSignerPersonId: members[1].id },
  })
  expect([200, 201]).toContain(issued.status())
  const { protocol } = await issued.json()

  const signedPdf = pdf('board')
  const attach = (signatures: unknown[]) =>
    request.post(`${baseURL}/api/member/board/protocols/${protocol.id}/signed`, {
      headers: board,
      multipart: {
        file: { name: 's.pdf', mimeType: 'application/pdf', buffer: signedPdf },
        signatures: JSON.stringify(signatures),
        method: 'bankid',
      },
    })
  const by = (i: number, role: string) => ({ personId: members[i].id, role, signedAt: '2026-12-29' })
  expect((await attach([by(1, 'member'), by(2, 'member')])).status(), 'without the chair').toBe(422)

  const res = await attach([by(0, 'chair'), by(1, 'member')])
  expect(res.status()).toBe(200)
  const saved = (await res.json()).protocol
  expect(saved.completedAt).toBeTruthy()
  expect(saved.signatures.map((s: any) => s.method)).toEqual(['bankid', 'bankid'])
  const api = `${baseURL}/api/member/board/protocols/${protocol.id}`
  expect((await (await request.get(`${api}/pdf?signed=1`, { headers: board })).body()).equals(signedPdf)).toBe(true)
  const check = await (await request.get(`${api}/verify`, { headers: board })).json()
  expect(check).toMatchObject({ ok: true })
  expect(check.checked).toHaveLength(2)
})
