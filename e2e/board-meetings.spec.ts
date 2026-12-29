import { expect, test } from '@playwright/test'
import { cookieHeader, cookiesFor, persona } from './support/run'

// Styremøter and årsmøter in one list (/member/board), told apart by type. Reads only.
// Needs hq migration 058 on the branch and a sync of the hq meeting folders into it
// (`npm run sync:board-meetings`), which is what brings the 8.12.2026 årsmøte.

const SLUG = '2026-12-08-ekstraordinaert-arsmote'

test('an årsmøte is in the list as its own type, and opens as minutes', async ({ page, context }) => {
  await context.addCookies(cookiesFor(persona('board')))
  await page.goto('/member/board')

  const card = page.locator(`a[href="/member/board/${SLUG}"]`)
  await expect(card).toContainText('Ekstraordinært årsmøte')
  await expect(card.locator('.tag-arsmote')).toHaveText('Årsmøte')
  await expect(card).toContainText('Protokoll')
  await expect(card).toContainText('kl. 12:00 til 12:11')
  await expect(card).not.toContainText('Styremøte nr.')

  // A styremøte keeps its number and carries no årsmøte tag.
  const board = page.locator('a[href="/member/board/2026-11-19-styremote-3"]')
  await expect(board).toContainText('Styremøte nr. 3')
  await expect(board).toContainText('Referat')
  await expect(board.locator('.tag-arsmote')).toHaveCount(0)
  await page.screenshot({ path: 'e2e/.run/board-list.png', fullPage: true })

  await card.click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ekstraordinært årsmøte')
  await page.getByRole('button', { name: 'Vis alt' }).click()
  await expect(page.getByText('400 kr per medlem')).toBeVisible()
  // Issuing makes a styreprotokoll, so the panel is not offered here.
  await expect(page.locator('.protocol-panel')).toHaveCount(0)
  await page.screenshot({ path: 'e2e/.run/board-arsmote.png', fullPage: true })

  await page.goto('/member/board/2026-11-19-styremote-3')
  await expect(page.locator('.protocol-panel')).toBeVisible()
})

test('the årsmøte minutes are the board only, and no styreprotokoll is issued from them', async ({
  request,
  baseURL,
}) => {
  const cookie = (key: string) => ({ cookie: cookieHeader(persona(key)) })
  const url = `${baseURL}/api/member/board/meetings/${SLUG}`
  expect((await request.get(url, { headers: cookie('board') })).status()).toBe(200)
  expect((await request.get(url, { headers: cookie('member') })).status()).toBe(403)
  expect((await request.get(url)).status()).toBe(401)

  const issued = await request.post(`${url}/protocol`, { headers: cookie('board'), data: {} })
  expect(issued.status()).toBe(409)
})
