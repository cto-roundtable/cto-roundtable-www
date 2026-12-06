import { mkdirSync, writeFileSync } from 'node:fs'
import { request as rawRequest } from 'node:http'
import { neon } from '@neondatabase/serverless'
import { type APIRequestContext, expect, request, test } from '@playwright/test'
import { e2eEnv } from './support/guard'
import { PERSONAS, type Persona } from './support/personas'
import { cookieHeader, has, isCommittee, isInvestor, overviewSlugs, personas, RUN_DIR } from './support/run'

// Who can read what, asked of the API (the real gate: pages fetch client-side,
// so a hidden nav item protects nothing). Each persona gets every probe; the
// hard rules are asserted, and each persona's row is written to .run/access/<key>.json
// for the report, so a change in who sees what is visible even where no rule
// says it is wrong.

// Each persona walks every case and every company's updates one request at a time.
test.describe.configure({ timeout: 180_000 })

const PROBES = [
  '/api/member/info',
  '/api/member/rejoin',
  '/api/member/chapter',
  '/api/member/deals',
  '/api/member/deals/open-votes',
  '/api/member/deals?declined=1',
  '/api/member/deals/declined',
  '/api/member/updates',
  '/api/member/discounts',
  '/api/member/surveys',
  '/api/member/onboarding',
  '/api/member/open-to-work/list',
  '/api/member/committee/overview',
  '/api/member/board/members',
  '/api/member/board/meetings',
  '/api/member/board/activity',
  '/api/member/surveys/events',
  // CTORI signup: the newest offering and its deck's comments (server/utils/invest.ts,
  // investComments.ts). Who may read them depends on the offering's status on the branch.
  '/api/member/invest/ctori-4',
  '/api/member/invest/ctori-4/documents/deck/comments',
  // Its FAQ and every question thread (hq 054; server/utils/investFaq.ts, investComments.ts).
  '/api/member/invest/ctori-4/faq',
  '/api/member/invest/ctori-4/questions',
  // The committee's page for it (server/utils/investCommittee.ts): current-komite only.
  '/api/member/invest/ctori-4/komite',
]

/** What a no row may carry (DeclinedRow): never a blurb, a round or the committee's notes. */
const NO_ROW_KEYS = ['category', 'coLeads', 'decidedKnown', 'decidedOn', 'name', 'owner', 'reason', 'slug', 'status']

interface Probe {
  status: number
  count: number | null
}

/** A rough "how much came back": the first array in the body, or a total. */
function countOf(body: unknown): number | null {
  if (Array.isArray(body)) return body.length
  if (body && typeof body === 'object') {
    const o = body as Record<string, unknown>
    if (typeof o.total === 'number') return o.total
    for (const v of Object.values(o)) if (Array.isArray(v)) return v.length
  }
  return null
}

async function probe(api: APIRequestContext, path: string): Promise<Probe> {
  const res = await api.get(path, { failOnStatusCode: false, maxRedirects: 0 })
  let count: number | null = null
  if (res.ok()) count = countOf(await res.json().catch(() => null))
  return { status: res.status(), count }
}

async function apiFor(p: Persona | null) {
  return request.newContext({
    baseURL: e2eEnv().baseUrl,
    extraHTTPHeaders: p ? { cookie: cookieHeader(p) } : {},
  })
}

// Ground truth from the branch, independent of the portal's own SQL.
async function dataTruth() {
  const sql = neon(e2eEnv().databaseUrl)
  const allCases = (await sql`SELECT slug FROM pipeline_deals WHERE slug IS NOT NULL ORDER BY slug`) as {
    slug: string
  }[]
  const funded = (await sql`
    SELECT DISTINCT pd.slug, g.slug AS grp
    FROM investments i JOIN pipeline_deals pd ON pd.id = i.deal_id JOIN network_groups g ON g.id = i.group_id
    WHERE pd.slug IS NOT NULL
  `) as { slug: string; grp: string }[]
  // The newest update of each company that has one, to ask for it by id.
  const updateIds = (await sql`
    SELECT DISTINCT ON (pd.slug) pd.slug, u.id
    FROM investor_updates u JOIN pipeline_deals pd ON pd.id = u.deal_id
    WHERE pd.slug IS NOT NULL
    ORDER BY pd.slug, u.update_date DESC
  `) as { slug: string; id: string }[]
  // Cases that have an SPV digest ("what we heard"), to know whether the withholding rule is exercised.
  const spvDigests = (await sql`
    SELECT DISTINCT pd.slug FROM deal_digests d JOIN pipeline_deals pd ON pd.id = d.deal_id
    WHERE d.audience = 'spv' AND pd.slug IS NOT NULL
  `) as { slug: string }[]
  // New leads: the committee's only (the synthetic one from global setup among them).
  const leads = (await sql`
    SELECT slug FROM pipeline_deals WHERE slug IS NOT NULL AND status = 'incoming' ORDER BY slug
  `) as { slug: string }[]
  // Every no (hq 048, /member/caser/nei): rejected or missed, never invested, with or without a slug.
  const noes = (await sql`
    SELECT count(*)::int AS n FROM pipeline_deals pd
    WHERE pd.status IN ('rejected', 'missed') AND NOT EXISTS (SELECT 1 FROM investments i WHERE i.deal_id = pd.id)
  `) as { n: number }[]
  // Whether the persona is in the SPV deploying now: who sees the working pipeline and the noes.
  const deploying = (await sql`SELECT slug FROM network_groups WHERE invest_phase = 'deploying'`) as { slug: string }[]
  const offering = (await sql`SELECT status FROM invest_offerings WHERE slug = 'ctori-4'`) as { status: string }[]
  const hasDeck = (await sql`
    SELECT 1 FROM invest_offering_documents d JOIN invest_offerings o ON o.id = d.offering_id
    WHERE o.slug = 'ctori-4' AND d.key = 'deck' LIMIT 1
  `) as unknown[]
  return {
    allCases: allCases.map((r) => r.slug),
    funded,
    updateIds,
    spvDigests: spvDigests.map((r) => r.slug),
    leads: leads.map((r) => r.slug),
    noes: noes[0].n,
    deploying: deploying.map((r) => r.slug),
    ctori4: { status: offering[0]?.status ?? null, hasDeck: hasDeck.length > 0 },
  }
}

let truth: Awaited<ReturnType<typeof dataTruth>>
const staffCases: string[] = []

test.beforeAll(async () => {
  truth = await dataTruth()
  // The committee opens every case it works on, which is the widest legitimate view; every
  // other persona's is a subset of it. Its LIST is the member view (#74), so ask the case page.
  const committee = personas().find((p) => p.key === 'committee-board')!
  const api = await apiFor(committee)
  for (const slug of truth.allCases)
    if ((await probe(api, `/api/member/deals/${slug}`)).status === 200) staffCases.push(slug)
  await api.dispose()
})

// The path exactly as written, no URL normalisation (fetch would read `//api` as a host).
function rawStatus(path: string, cookie?: string): Promise<number> {
  const { hostname, port } = new URL(e2eEnv().baseUrl)
  return new Promise((resolve, reject) => {
    const headers = cookie ? { cookie } : {}
    const req = rawRequest({ hostname, port, path, method: 'GET', headers }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end()
  })
}

test('no cookie and path tricks never reach member data', async () => {
  for (const path of [
    '/api/member/info',
    '//api/member/info',
    '/api/%6Dember/info',
    '/api/member/../member/info',
    '/API/member/info',
    '/api/member//info',
  ]) {
    expect.soft(await rawStatus(path), `${path} without a session`).not.toBe(200)
  }
})

for (const spec of PERSONAS) {
  test(`access: ${spec.key}`, async () => {
    const p = personas().find((x) => x.key === spec.key)!
    const api = await apiFor(p)
    const row = {
      probes: {} as Record<string, Probe>,
      cases: {} as Record<string, number>,
      updates: {} as Record<string, number>,
      updateById: {} as Record<string, number>,
      answersWithheldSources: 0,
      spvDigestsWithheld: 0,
      leadMoves: {} as Record<string, number>,
    }
    for (const path of PROBES) row.probes[path] = await probe(api, path)

    // Every case the branch has, by slug: what the detail route says to this persona.
    for (const slug of truth.allCases) row.cases[slug] = (await probe(api, `/api/member/deals/${slug}`)).status
    // Investor updates, for every case slug (funded or not, leads included) and one that does not exist.
    for (const slug of [...truth.allCases, 'no-such-company-e2e'])
      row.updates[slug] = (await probe(api, `/api/member/updates/${slug}`)).status
    for (const u of truth.updateIds)
      row.updateById[u.slug] = (await probe(api, `/api/member/updates/${u.slug}/${u.id}`)).status
    // A case whose material is not shared with this viewer: the answers come without
    // their sources (quotes from the investor pack), and the SPV digest is withheld.
    for (const [slug, status] of Object.entries(row.cases)) {
      if (status !== 200) continue
      const c = await (await api.get(`/api/member/deals/${slug}`)).json()
      if (c.deal.materialShared) continue
      if (truth.spvDigests.includes(slug)) row.spvDigestsWithheld++
      expect
        .soft(c.digests?.spv ?? null, `${p.key} case ${slug}: SPV digest while the material is not shared`)
        .toBeNull()
      for (const q of c.questions ?? []) {
        if (!q.answer) continue
        row.answersWithheldSources++
        expect
          .soft(q.answer.sources, `${p.key} case ${slug}: answer sources while the material is not shared`)
          .toEqual([])
      }
    }
    // New leads ('incoming'): only the committee opens one or moves it out of 'incoming'.
    // Anyone else asks with a real move, so a gap would show as a moved lead; the committee
    // asks with a move that does not exist, so nothing is written either way.
    for (const slug of truth.leads) {
      const res = await api.post(`/api/member/committee/leads/${slug}`, {
        data: { action: isCommittee(p) ? 'no-such-move' : 'waiting', note: 'e2e access probe' },
        failOnStatusCode: false,
        maxRedirects: 0,
      })
      row.leadMoves[slug] = res.status()
    }
    await api.dispose()
    mkdirSync(`${RUN_DIR}/access`, { recursive: true })
    writeFileSync(`${RUN_DIR}/access/${p.key}.json`, JSON.stringify({ persona: p, staffCases, ...row }, null, 2))

    const s = (path: string) => row.probes[path].status

    expect.soft(truth.leads.length, 'the branch has a lead to probe (global setup makes one)').toBeGreaterThan(0)
    for (const slug of truth.leads) {
      const [page, move] = !p.member
        ? [401, 401]
        : p.level === 'retired'
          ? [403, 403]
          : isCommittee(p)
            ? [200, 400]
            : [404, 403]
      expect.soft(row.cases[slug], `${p.key} opens lead ${slug}`).toBe(page)
      expect.soft(row.leadMoves[slug], `${p.key} moves lead ${slug}`).toBe(move)
    }
    if (truth.leads.length) {
      const still = (await neon(e2eEnv().databaseUrl)`
        SELECT slug FROM pipeline_deals WHERE slug = ANY(${truth.leads}) AND status = 'incoming'
      `) as { slug: string }[]
      expect.soft(still.map((r) => r.slug).sort(), `${p.key}: a probe moved a lead`).toEqual([...truth.leads].sort())
    }

    if (!p.member) {
      // Not a portal member: every member route is 401, whatever the cookie says.
      for (const path of PROBES) expect.soft(s(path), `${p.key} ${path}`).toBe(401)
      for (const [slug, status] of Object.entries(row.cases)) expect.soft(status, `${p.key} case ${slug}`).toBe(401)
      return
    }

    expect.soft(s('/api/member/info'), 'a member reads their own info').toBe(200)

    if (p.level) {
      // A pensjonist: their profile and the rejoin application; in an SPV (`investor`) also
      // the invest part of the API; 403 on everything else, whatever groups they are still
      // in (portalAccess.ts, Snorre 2026-11-06).
      expect.soft(s('/api/member/rejoin'), `${p.key} rejoin`).toBe(200)
      const investPart = [
        '/api/member/deals',
        '/api/member/deals/open-votes',
        '/api/member/deals?declined=1',
        '/api/member/deals/declined',
      ]
      for (const path of [...investPart, '/api/member/updates'])
        expect.soft(s(path), `${p.key} ${path}`).toBe(p.level === 'investor' ? 200 : 403)
      for (const path of [
        '/api/member/chapter',
        '/api/member/discounts',
        '/api/member/surveys',
        '/api/member/onboarding',
        '/api/member/open-to-work/list',
        '/api/member/committee/overview',
        '/api/member/board/members',
        '/api/member/board/meetings',
        '/api/member/board/activity',
        '/api/member/surveys/events',
      ])
        expect.soft(s(path), `${p.key} ${path}`).toBe(403)
      // Other spellings of a refused route never reach it either, with their cookie.
      for (const path of [
        '//api/member/discounts',
        '/API/member/discounts',
        '/api/member//discounts',
        '/api/%6Dember/discounts',
        '/api/MEMBER/board/members',
        '/api/member/deals/../discounts',
        '/api/member/deals/%2e%2e/discounts',
      ])
        expect.soft(await rawStatus(path, cookieHeader(p)), `${p.key} ${path}`).not.toBe(200)
    } else {
      // Board-only routes.
      for (const path of [
        '/api/member/board/members',
        '/api/member/board/meetings',
        '/api/member/board/activity',
        '/api/member/surveys/events',
      ]) {
        expect.soft(s(path), `${p.key} ${path}`).toBe(has(p, 'styret') ? 200 : 403)
      }
      // Committee only (#74: the board sees cases as a member does).
      expect.soft(s('/api/member/committee/overview'), `${p.key} committee overview`).toBe(isCommittee(p) ? 200 : 403)
      // Investors or board.
      expect
        .soft(s('/api/member/open-to-work/list'), `${p.key} open-to-work list`)
        .toBe(isInvestor(p) || has(p, 'styret') ? 200 : 403)
      // Norway-only.
      expect.soft(s('/api/member/onboarding'), `${p.key} onboarding`).toBe(has(p, 'cto-roundtable') ? 200 : 403)
    }
    // CTORI4: every member in either chapter once it is open (interest or committing); while
    // it is a draft only the committee, as a preview (the board is network only, Snorre
    // 2026-10-29); otherwise the same 404 as an offering that does not exist.
    const ctori4 = truth.ctori4
    const seesCtori4 =
      ['interest', 'committing'].includes(ctori4.status ?? '') || (ctori4.status === 'draft' && isCommittee(p))
    // A pensjonist in no SPV (`retired`) sees the open offering like anyone (Snorre
    // 2026-12-04, dc-172 G8), and still nothing of cases, votes or updates (below).
    const retired = p.level === 'retired'
    expect.soft(s('/api/member/invest/ctori-4'), `${p.key} ctori-4 (${ctori4.status})`).toBe(seesCtori4 ? 200 : 404)
    expect
      .soft(s('/api/member/invest/ctori-4/documents/deck/comments'), `${p.key} ctori-4 deck comments`)
      .toBe(seesCtori4 && ctori4.hasDeck ? 200 : 404)
    // Its FAQ and questions: whoever sees the offering (what each gets is ctori-faq.spec.ts).
    for (const path of ['/api/member/invest/ctori-4/faq', '/api/member/invest/ctori-4/questions'])
      expect.soft(s(path), `${p.key} ${path}`).toBe(seesCtori4 ? 200 : 404)
    // Its committee page: the committee only, never the board alone; the same 404 otherwise.
    expect
      .soft(s('/api/member/invest/ctori-4/komite'), `${p.key} ctori-4 committee page`)
      .toBe(seesCtori4 && isCommittee(p) ? 200 : 404)

    // Cases: for a member the overview and the no list (/member/caser/nei) and the case page agree, and
    // nobody opens a case the committee cannot. The committee's own list is the member
    // view by design, while its case page opens everything, so it is left out of the first rule.
    const listed = new Set<string>()
    let overview: any = null
    if (s('/api/member/deals?declined=1') === 200) {
      const api2 = await apiFor(p)
      overview = await (await api2.get('/api/member/deals?declined=1')).json()
      for (const slug of overviewSlugs(overview)) listed.add(slug)
      // Every no (/member/caser/nei): for the SPV deploying now, all of them, and the overview
      // shows its newest five. A row links (has a slug) exactly when the case page opens it.
      const noes = await (await api2.get('/api/member/deals/declined')).json()
      await api2.dispose()
      const working = p.groups.some((g) => truth.deploying.includes(g))
      if (working) {
        expect.soft(noes.rows.length, `${p.key} sees every no`).toBe(truth.noes)
        expect.soft(overview.declinedTotal, `${p.key} "Se alle (N)"`).toBe(truth.noes)
        expect.soft(overview.declined, `${p.key} overview: the newest five noes`).toEqual(noes.rows.slice(0, 5))
        for (const c of noes.rows) {
          if (c.slug) listed.add(c.slug)
          expect.soft(Object.keys(c).sort(), `${p.key} no ${c.name}: these fields only`).toEqual(NO_ROW_KEYS)
        }
      } else {
        expect.soft(noes.rows, `${p.key} is not in the SPV deploying now, yet sees the noes`).toBeNull()
        expect.soft(overview.declined, `${p.key} overview declined`).toBeNull()
      }
    }
    // Invested companies: exactly what the persona's own SPVs invested in (investments x
    // memberships), each tagged once per SPV, whatever the visible flag, rounds or the
    // board say (Snorre, 2026-10-30). The committee is a member here too.
    if (overview) {
      const own = truth.funded.filter((f) => p.groups.includes(f.grp))
      expect
        .soft(overview.invested.map((c: any) => c.slug).sort(), `${p.key} invested list`)
        .toEqual([...new Set(own.map((f) => f.slug))].sort())
      for (const c of overview.invested) {
        const tags = own.filter((f) => f.slug === c.slug).map((f) => f.grp)
        expect.soft(c.spvs.map((g: any) => g.slug).sort(), `${p.key} ${c.slug} SPV tags`).toEqual(tags.sort())
      }
    }
    for (const [slug, status] of Object.entries(row.cases)) {
      if (!isCommittee(p))
        expect
          .soft(
            status === 200,
            `${p.key} case ${slug}: the list offers it to open: ${listed.has(slug)}, the case page says ${status}`,
          )
          .toBe(listed.has(slug))
      if (status === 200) expect.soft(staffCases, `${p.key} opens ${slug}, the committee cannot`).toContain(slug)
    }
    if (!isInvestor(p) && !isCommittee(p)) {
      expect.soft([...listed], `${p.key} is in no SPV and not on the committee, yet sees cases`).toEqual([])
      expect.soft(row.probes['/api/member/updates'].count ?? 0, `${p.key} sees investor updates`).toBe(0)
    }

    // Investor updates: readable exactly when one of the persona's groups funded the company,
    // and otherwise the same 404 as a company that does not exist (a lead cannot be probed).
    const fundedByOwn = (slug: string) => truth.funded.some((f) => f.slug === slug && p.groups.includes(f.grp))
    for (const [slug, status] of Object.entries(row.updates))
      expect
        .soft(status, `${p.key} updates for ${slug}: funded by own group=${fundedByOwn(slug)}`)
        .toBe(retired ? 403 : fundedByOwn(slug) ? 200 : 404)
    for (const [slug, status] of Object.entries(row.updateById))
      expect
        .soft(status, `${p.key} an update of ${slug}: funded by own group=${fundedByOwn(slug)}`)
        .toBe(retired ? 403 : fundedByOwn(slug) ? 200 : 404)
  })
}
