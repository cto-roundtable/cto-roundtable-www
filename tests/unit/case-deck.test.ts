// Comments ON a case's document (a founder's pitch deck): who sees which thread, what a pin
// may hold, what an agent may post, and the routes' gates (read as source, like
// meetings-admin.test.ts). The SQL itself runs in e2e/case-deck.spec.ts.
// Run: npm run test:unit.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { pdfPagesHtml } from '../../app/utils/pdfPages.ts'
import { API_SCOPES, COMMITTEE_SCOPES, needsCommittee } from '../../server/utils/apiTokens.ts'
import {
  buildDeckThreads,
  canSeeDeckRow,
  cleanDeckTarget,
  type DeckRow,
  deckAgentName,
  deckBody,
  deckPageOf,
  MAX_DECK_COMMENT,
  parseAgentComment,
} from '../../server/utils/caseDeckRules.ts'

const MEMBER = 'aaaaaaaa-0000-4000-8000-000000000001'
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002'
const KOMITE = 'aaaaaaaa-0000-4000-8000-000000000003'

let seq = 0
function row(over: Partial<DeckRow>): DeckRow {
  seq += 1
  const author = over.author_person_id === undefined ? MEMBER : over.author_person_id
  return {
    id: `r${seq}`,
    parent_id: null,
    kind: 'comment',
    page: 3,
    target: { level: 'page', point: { x: 10, y: 20, vw: 1000, vh: 800 } },
    body: `body ${seq}`,
    withdrawn_at: null,
    created_at: `2026-12-17T10:00:${String(seq).padStart(2, '0')}Z`,
    author_person_id: author,
    author_name: author ? `name of ${author.slice(-1)}` : null,
    by_kind: 'person',
    agent_ref: null,
    version: 1,
    root_author_person_id: author,
    root_withdrawn_at: null,
    ...over,
  }
}

const member = { personId: MEMBER, isCommittee: false }
const other = { personId: OTHER, isCommittee: false }
const committee = { personId: KOMITE, isCommittee: true }

describe('who sees a thread on a case document', () => {
  const mine = row({})
  const theirs = row({ author_person_id: OTHER, root_author_person_id: OTHER })
  const agent = row({
    author_person_id: null,
    author_name: null,
    root_author_person_id: null,
    by_kind: 'agent',
    agent_ref: 'deal-intake',
  })
  const replyToMine = row({
    parent_id: mine.id,
    kind: 'reply',
    page: null,
    target: null,
    author_person_id: KOMITE,
    root_author_person_id: MEMBER,
  })
  const withdrawnReply = row({ ...replyToMine, id: 'rw', withdrawn_at: '2026-12-17T11:00:00Z' })
  const replyToAgent = row({
    parent_id: agent.id,
    kind: 'reply',
    page: null,
    target: null,
    author_person_id: KOMITE,
    root_author_person_id: null,
  })
  const rows = [mine, theirs, agent, replyToMine, withdrawnReply, replyToAgent]

  test('the committee sees every row', () => {
    for (const r of rows) assert.ok(canSeeDeckRow(committee, r), r.id)
  })
  test("a member sees their own thread and the live replies on it, never another member's", () => {
    assert.ok(canSeeDeckRow(member, mine))
    assert.ok(canSeeDeckRow(member, replyToMine))
    assert.ok(!canSeeDeckRow(member, withdrawnReply))
    assert.ok(!canSeeDeckRow(member, theirs))
    assert.ok(!canSeeDeckRow(other, mine))
    assert.ok(!canSeeDeckRow(other, replyToMine))
  })
  test("an agent's comment and the replies on it are the committee's only", () => {
    for (const v of [member, other]) {
      assert.ok(!canSeeDeckRow(v, agent))
      assert.ok(!canSeeDeckRow(v, replyToAgent))
    }
  })
  test('a member still sees their own withdrawn comment, marked', () => {
    const gone = row({ withdrawn_at: '2026-12-17T12:00:00Z' })
    const [th] = buildDeckThreads(member, [gone])
    assert.equal(th?.withdrawnAt, '2026-12-17T12:00:00Z')
    assert.equal(th?.mine, true)
  })

  test('a member gets their thread without names: not theirs, not the committee member who replied', () => {
    const threads = buildDeckThreads(member, rows)
    assert.deepEqual(
      threads.map((t) => t.id),
      [mine.id],
    )
    const [th] = threads
    assert.equal(th?.author, undefined)
    assert.equal(th?.agent, undefined)
    assert.equal(th?.replies.length, 1)
    assert.equal(th?.replies[0]?.author, undefined)
    assert.equal(th?.slide, 'page-3')
    assert.deepEqual(th?.target?.point, { x: 10, y: 20, vw: 1000, vh: 800 })
  })
  test('the committee gets names, and the agent as an agent, never as a person', () => {
    const threads = buildDeckThreads(committee, rows)
    assert.equal(threads.length, 3)
    const a = threads.find((t) => t.id === agent.id)
    assert.deepEqual(a?.agent, { name: 'deal-intake' })
    assert.equal(a?.author, undefined)
    assert.equal(a?.mine, false)
    assert.equal(threads.find((t) => t.id === mine.id)?.author?.name, 'name of 1')
    assert.equal(threads.find((t) => t.id === mine.id)?.replies.length, 2)
    assert.equal(a?.replies.length, 1)
  })
  test('nothing on a case is "for alle"', () => {
    for (const t of buildDeckThreads(committee, rows)) {
      assert.equal(t.visibility, 'committee')
      assert.equal(t.public, false)
    }
  })
})

describe('what a pin may hold', () => {
  test('pages: page-N or N, 1 to 2000', () => {
    assert.equal(deckPageOf('page-1'), 1)
    assert.equal(deckPageOf('12'), 12)
    assert.equal(deckPageOf(7), 7)
    for (const bad of ['page-0', '0', 0, -1, 2001, 'slide-3', 'page-1x', 1.5, null, {}]) {
      assert.equal(deckPageOf(bad), null, String(bad))
    }
  })
  test('targets: only level page and a point in %, cleaned', () => {
    assert.equal(cleanDeckTarget(undefined), null)
    assert.deepEqual(cleanDeckTarget({ level: 'page', point: { x: 12.3456, y: 99.999, vw: 1280.4, vh: 720 } }), {
      level: 'page',
      point: { x: 12.35, y: 100, vw: 1280, vh: 720 },
    })
    // Unknown fields (a quote, a selector) are dropped, not stored.
    assert.deepEqual(cleanDeckTarget({ point: { x: 1, y: 2 }, prefix: 'x', selector: 'img' }), {
      point: { x: 1, y: 2, vw: 0, vh: 0 },
    })
    for (const bad of [{ level: 'block' }, { point: { x: 101, y: 1 } }, { point: { x: -1, y: 1 } }, [], 'x']) {
      assert.equal(cleanDeckTarget(bad), 'bad', JSON.stringify(bad))
    }
  })
  test('bodies', () => {
    assert.equal(deckBody('  hei\r\nder  '), 'hei\nder')
    assert.equal(deckBody('   '), 'empty')
    assert.equal(deckBody('x'.repeat(MAX_DECK_COMMENT + 1)), 'long')
  })
})

describe('what an agent may post', () => {
  test('a page and a point', () => {
    const r = parseAgentComment({
      body: 'ARR here differs from the email (1.2M vs 0.9M)',
      page: 5,
      point: { x: 40, y: 60 },
    })
    assert.ok(r.ok)
    if (r.ok) {
      assert.equal(r.value.page, 5)
      assert.deepEqual(r.value.target, { level: 'page', point: { x: 40, y: 60, vw: 0, vh: 0 } })
      assert.equal(r.value.kind, 'comment')
      assert.equal(r.value.version, null)
    }
  })
  test('a page alone, the whole document, a founder question, a named version', () => {
    const page = parseAgentComment({ body: 'b', page: 2 })
    assert.ok(page.ok && page.value.target?.level === 'page' && !page.value.target.point)
    const whole = parseAgentComment({ body: 'b' })
    assert.ok(whole.ok && whole.value.page === null && whole.value.target === null)
    const q = parseAgentComment({ body: 'b', kind: 'founder_question', version: 2 })
    assert.ok(q.ok && q.value.kind === 'founder_question' && q.value.version === 2)
  })
  test('refused with a sentence', () => {
    for (const bad of [
      {},
      { body: ' ' },
      { body: 'b', kind: 'objection' },
      { body: 'b', kind: 'reply' },
      { body: 'b', page: '3' },
      { body: 'b', page: 0 },
      { body: 'b', point: { x: 1, y: 1 } },
      { body: 'b', page: 1, point: { x: 150, y: 1 } },
      { body: 'b', version: 0 },
    ]) {
      const r = parseAgentComment(bad as Record<string, unknown>)
      assert.ok(!r.ok, JSON.stringify(bad))
      if (!r.ok) assert.ok(r.error.length > 5)
    }
  })
  test('the name it is shown under', () => {
    assert.equal(deckAgentName('  deal-intake   on box '), 'deal-intake on box')
    assert.equal(deckAgentName(''), 'agent')
    assert.equal(deckAgentName('x'.repeat(200)).length, 80)
  })
})

describe('the frame page for a PDF', () => {
  const page = { src: 'data:image/jpeg;base64,AAAA', width: 1600, height: 900 }
  test('one slide per page, id page-N, the page box in its own proportions', () => {
    const html = pdfPagesHtml([page, page], { lang: 'nb', pageLabel: (n) => `Side ${n}` })
    assert.match(html, /<section class="slide" id="page-1" aria-label="Side 1">/)
    assert.match(html, /id="page-2"/)
    assert.match(html, /aspect-ratio:1600\/900;--r:1\.77778/)
    assert.ok(!/<script/i.test(html), 'the page carries no script of its own')
  })
  test('anything but a JPEG data URL is left out, and labels are escaped', () => {
    const html = pdfPagesHtml([{ ...page, src: 'https://evil.example/x.jpg' }, page], {
      lang: 'nb"><script>',
      pageLabel: () => '<b>"x"</b>',
    })
    assert.ok(!html.includes('evil.example'))
    assert.ok(!html.includes('<script>'))
    assert.ok(html.includes('&lt;b&gt;&quot;x&quot;&lt;/b&gt;'))
  })
})

describe('the routes', () => {
  const admin = readFileSync('server/api/admin/deals/[slug]/documents/[key]/comments.ts', 'utf8')
  const util = readFileSync('server/utils/dealDocumentComments.ts', 'utf8')
  const memberGet = readFileSync('server/api/member/deals/[slug]/doc/[key]/comments.get.ts', 'utf8')
  const memberPost = readFileSync('server/api/member/deals/[slug]/doc/[key]/comments.post.ts', 'utf8')
  const reply = readFileSync('server/api/member/deals/[slug]/comments/[id]/reply.post.ts', 'utf8')

  test('the agent route is a defineAdminRoute, POST only, scope comments:write', () => {
    assert.match(admin, /export default defineAdminRoute\(\{\s*POST: \{\s*scope: 'comments:write'/)
    assert.ok(!/\b(GET|PATCH|PUT|DELETE): \{/.test(admin))
  })
  test('comments:write is a scope, and a committee one (it names which cases and documents exist)', () => {
    assert.ok((API_SCOPES as readonly string[]).includes('comments:write'))
    assert.ok(COMMITTEE_SCOPES.includes('comments:write'))
    assert.ok(needsCommittee(['comments:write']))
    const mint = readFileSync('scripts/mint-api-token.mjs', 'utf8')
    assert.match(mint, /'comments:write',\n\]/)
    assert.match(mint, /const COMMITTEE_SCOPES = \[[^\]]*'comments:write'/)
  })
  test('the agent writes as the agent: its token, no person, and never the text into the audit', () => {
    assert.match(util, /by_kind, agent_ref, api_token_id/)
    assert.match(util, /'agent', \$\{agent\}, \$\{caller\.tokenId\}/)
    assert.ok(!/audit\.summary\.(body|text)/.test(admin))
  })
  test('every member route checks the case (and the material) before it reads or writes', () => {
    for (const src of [memberGet, memberPost]) assert.match(src, /requireCaseDocument\(viewer, slug, key\)/)
    assert.match(util, /const deal = await requireCase\(viewer, slug\)\n\s+const doc = deal\.materialShared \?/)
    assert.match(
      reply,
      /requireCase\(viewer, slug\)[\s\S]*if \(!viewer\.isCommittee\) throw createError\(\{ statusCode: 404/,
    )
  })
  test('the threads leave the server through buildDeckThreads only', () => {
    assert.match(util, /const threads = buildDeckThreads\(viewer, await documentRows\(dealId, doc\.key\)\)/)
    assert.ok(!/return [^\n]*documentRows/.test(util))
  })
})
