// The CTORI FAQ's pure rules (server/utils/investFaqRules.ts) and the red thread's
// (app/utils/investQuestions.ts): input, order, who sees what of an item, promoting a
// thread, a thread's status and place, an answer's text. Run: npm run test:unit.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { faqBlocks, inInbox, placeLabel, type ThreadLike, threadStatus } from '../../app/utils/investQuestions.ts'
import {
  displayOrder,
  type FaqItemRow,
  faqItemView,
  faqVisible,
  groupSections,
  moveWithinSection,
  normalizePositions,
  parseFaqInput,
  parseOrigin,
  positionInSection,
  promoteDraft,
  threadOrigin,
} from '../../server/utils/investFaqRules.ts'

const item = (over: Partial<FaqItemRow>): FaqItemRow => ({
  id: 'i1',
  section: 'A',
  position: 10,
  question: 'Q?',
  answer: 'A.',
  status: 'published',
  origin: [{ kind: 'meeting', label: 'Online meeting 1 Dec 2026' }],
  fromThreadId: null,
  publishedAt: '2026-12-04T10:00:00.000Z',
  createdAt: '2026-12-04T10:00:00.000Z',
  updatedAt: '2026-12-04T10:00:00.000Z',
  ...over,
})

describe('who sees an FAQ item', () => {
  test('a member sees published items only, the committee every status', () => {
    assert.equal(faqVisible('published', false), true)
    assert.equal(faqVisible('draft', false), false)
    assert.equal(faqVisible('retired', false), false)
    for (const s of ['draft', 'published', 'retired'] as const) assert.equal(faqVisible(s, true), true)
  })
  test('a member gets the words, never origin, status or the thread it came from', () => {
    const v = faqItemView(item({ fromThreadId: 't1' }), false)
    assert.deepEqual(v, { id: 'i1', section: 'A', question: 'Q?', answer: 'A.' })
    assert.equal(faqItemView(item({ status: 'draft' }), false), null)
  })
  test('the committee gets origin and status', () => {
    const v = faqItemView(item({ status: 'retired', fromThreadId: 't1' }), true)
    assert.equal(v?.status, 'retired')
    assert.equal(v?.fromThreadId, 't1')
    assert.equal(v?.origin?.[0]?.kind, 'meeting')
  })
})

describe('parseFaqInput', () => {
  test('a new item needs section, question and answer', () => {
    assert.deepEqual(parseFaqInput({ question: 'Q', answer: 'A' }, false), {
      ok: false,
      error: 'invest.faq.errors.section',
    })
    assert.deepEqual(parseFaqInput({ section: 'S', answer: 'A' }, false), {
      ok: false,
      error: 'invest.faq.errors.question',
    })
    assert.deepEqual(parseFaqInput({ section: 'S', question: 'Q' }, false), {
      ok: false,
      error: 'invest.faq.errors.answer',
    })
    const ok = parseFaqInput({ section: '  Your   say ', question: ' Q? ', answer: 'A\r\n\r\nB' }, false)
    assert.deepEqual(ok, { ok: true, value: { section: 'Your say', question: 'Q?', answer: 'A\n\nB' } })
  })
  test('an edit may leave fields out but not empty them', () => {
    assert.deepEqual(parseFaqInput({ status: 'retired' }, true), { ok: true, value: { status: 'retired' } })
    assert.deepEqual(parseFaqInput({ question: '  ' }, true), { ok: false, error: 'invest.faq.errors.question' })
  })
  test('lengths and status as the table checks them', () => {
    assert.equal(parseFaqInput({ section: 'x'.repeat(81), question: 'Q', answer: 'A' }, false).ok, false)
    assert.equal(parseFaqInput({ section: 'S', question: 'x'.repeat(301), answer: 'A' }, false).ok, false)
    assert.equal(parseFaqInput({ section: 'S', question: 'Q', answer: 'x'.repeat(4001) }, false).ok, false)
    assert.equal(parseFaqInput({ section: 'S', question: 'Q', answer: 'x'.repeat(4000) }, false).ok, true)
    assert.deepEqual(parseFaqInput({ status: 'deleted' }, true), { ok: false, error: 'invest.faq.errors.status' })
  })
  test('origin: known kinds and a label, cleaned to the known fields', () => {
    assert.deepEqual(
      parseOrigin([{ kind: 'slack', label: ' #invest ', date: '2026-12-01T10:00', ref: 'x', name: 'Ola' }]),
      [{ kind: 'slack', label: '#invest', date: '2026-12-01', ref: 'x' }],
    )
    assert.equal(parseOrigin([{ kind: 'email', label: 'x' }]), null)
    assert.equal(parseOrigin([{ kind: 'meeting' }]), null)
    assert.equal(parseOrigin({}), null)
    assert.equal(parseOrigin(Array.from({ length: 40 }, () => ({ kind: 'meeting', label: 'x'.repeat(150) }))), null)
  })
})

const o = (id: string, section: string, position: number, createdAt = '2026-12-01') => ({
  id,
  section,
  position,
  createdAt,
})

describe('order', () => {
  test('sections come in the order of their first item, items by position', () => {
    const items = [o('b1', 'B', 20), o('a1', 'A', 10), o('a2', 'A', 30), o('b2', 'B', 40)]
    assert.deepEqual(
      displayOrder(items).map((i) => i.id),
      ['a1', 'a2', 'b1', 'b2'],
    )
    assert.deepEqual(
      groupSections(items).map((g) => [g.section, g.items.map((i) => i.id)]),
      [
        ['A', ['a1', 'a2']],
        ['B', ['b1', 'b2']],
      ],
    )
  })
  test('a tie goes to the older item', () => {
    const items = [o('new', 'A', 10, '2026-12-04'), o('old', 'A', 10, '2026-12-01')]
    assert.deepEqual(
      displayOrder(items).map((i) => i.id),
      ['old', 'new'],
    )
  })
  test('normalize renumbers to 10, 20 … and lists only what changes', () => {
    assert.deepEqual(normalizePositions([o('a', 'A', 10), o('b', 'A', 20)]), [])
    assert.deepEqual(normalizePositions([o('a', 'A', 5), o('b', 'B', 7), o('c', 'A', 9)]), [
      { id: 'a', position: 10 },
      { id: 'c', position: 20 },
      { id: 'b', position: 30 },
    ])
  })
  test('a new item lands at the end of its section, a new section last', () => {
    const items = [o('a1', 'A', 10), o('a2', 'A', 20), o('b1', 'B', 30)]
    const p = positionInSection(items, 'A')
    assert.equal(p, 20)
    const after = [...items, o('a3', 'A', p, '2026-12-05')]
    assert.deepEqual(
      displayOrder(after).map((i) => i.id),
      ['a1', 'a2', 'a3', 'b1'],
    )
    assert.equal(positionInSection(items, 'C'), 40)
    assert.equal(positionInSection([], 'C'), 10)
  })
  test('a move swaps with the neighbour in the same section only', () => {
    const items = [o('a1', 'A', 10), o('a2', 'A', 20), o('b1', 'B', 30)]
    assert.deepEqual(moveWithinSection(items, 'a2', 'up'), [
      { id: 'a2', position: 10 },
      { id: 'a1', position: 20 },
    ])
    assert.equal(moveWithinSection(items, 'a1', 'up'), null)
    assert.equal(moveWithinSection(items, 'a2', 'down'), null, 'never across a section')
    assert.equal(moveWithinSection(items, 'b1', 'down'), null)
    assert.equal(moveWithinSection(items, 'zz', 'up'), null)
  })
})

describe('promoting a thread', () => {
  test('the question as asked, the latest committee reply as the answer', () => {
    const d = promoteDraft({
      body: 'How  much\nmust I put in?',
      createdAt: '2026-12-02T09:00:00Z',
      replies: [
        { body: 'Old answer', createdAt: '2026-12-02T10:00:00Z', withdrawnAt: null, byCommittee: true },
        {
          body: 'Withdrawn',
          createdAt: '2026-12-02T12:00:00Z',
          withdrawnAt: '2026-12-02T13:00:00Z',
          byCommittee: true,
        },
        { body: 'New answer', createdAt: '2026-12-02T11:00:00Z', withdrawnAt: null, byCommittee: true },
      ],
    })
    assert.deepEqual(d, { question: 'How much must I put in?', answer: 'New answer' })
  })
  test('no reply: an empty answer to write', () => {
    assert.equal(promoteDraft({ body: 'Q', createdAt: 'x', replies: [] }).answer, '')
  })
  test('the origin names the thread and its date, never a person', () => {
    const origin = threadOrigin('t1', '2026-12-02T09:00:00.000Z')
    assert.deepEqual(origin, { kind: 'thread', label: 'Member question in the portal', date: '2026-12-02', ref: 't1' })
  })
})

const th = (over: Partial<ThreadLike>): ThreadLike => ({
  id: 't1',
  place: { kind: 'general' },
  public: false,
  withdrawnAt: null,
  replies: [],
  faqItem: null,
  ...over,
})
const reply = { withdrawnAt: null }

describe('thread status', () => {
  test('waiting, answered, shared, in the FAQ, withdrawn', () => {
    assert.equal(threadStatus(th({})), 'waiting')
    assert.equal(threadStatus(th({ public: true })), 'waiting', 'shared but unanswered still waits')
    assert.equal(
      threadStatus(th({ replies: [{ withdrawnAt: '2026-12-01' }] })),
      'waiting',
      'a withdrawn reply is no answer',
    )
    assert.equal(threadStatus(th({ replies: [reply] })), 'answered')
    assert.equal(threadStatus(th({ replies: [reply], public: true })), 'shared')
    assert.equal(threadStatus(th({ faqItem: { id: 'f', question: 'Q' } })), 'faq')
    assert.equal(threadStatus(th({ withdrawnAt: '2026-12-01', faqItem: { id: 'f', question: 'Q' } })), 'withdrawn')
  })
  test('the inbox filters', () => {
    const waiting = th({})
    const shared = th({ replies: [reply], public: true })
    const faq = th({ replies: [reply], faqItem: { id: 'f', question: 'Q' } })
    const gone = th({ withdrawnAt: 'x', public: true })
    const all = [waiting, shared, faq, gone]
    assert.deepEqual(
      all.filter((t) => inInbox(t, 'waiting')),
      [waiting],
    )
    assert.deepEqual(
      all.filter((t) => inInbox(t, 'shared')),
      [shared],
    )
    assert.deepEqual(
      all.filter((t) => inInbox(t, 'faq')),
      [faq],
    )
    assert.equal(all.filter((t) => inInbox(t, 'all')).length, 4)
  })
})

describe('place labels', () => {
  test('a slide of the deck opens the deck on the thread', () => {
    const l = placeLabel(
      'ctori-4',
      th({ place: { kind: 'slide', documentKey: 'deck', slide: 'slide-4', slideNumber: 4 } }),
    )
    assert.deepEqual(l, {
      key: 'invest.questions.place.deckSlide',
      params: { n: 4 },
      to: '/member/invest/ctori-4/dokument/deck?thread=t1',
    })
  })
  test('the deck as a whole, and a slide that is gone from the deck', () => {
    assert.deepEqual(placeLabel('ctori-4', th({ place: { kind: 'document', documentKey: 'deck' } })), {
      key: 'invest.questions.place.deck',
      params: {},
      to: '/member/invest/ctori-4/dokument/deck',
    })
    const gone = placeLabel(
      'ctori-4',
      th({ place: { kind: 'slide', documentKey: 'deck', slide: 'slide-9', slideNumber: null } }),
    )
    assert.equal(gone.key, 'invest.questions.place.deck')
  })
  test('another document is named', () => {
    const l = placeLabel(
      'ctori-4',
      th({
        place: { kind: 'slide', documentKey: 'vedtekter', documentTitle: 'Vedtekter', slide: '2', slideNumber: 2 },
      }),
    )
    assert.deepEqual(l.params, { name: 'Vedtekter', n: 2 })
    assert.equal(l.key, 'invest.questions.place.docSlide')
  })
  test('an FAQ item links to its panel, the question shortened', () => {
    const l = placeLabel(
      'ctori-4',
      th({ place: { kind: 'faq', faqItemId: 'f1', faqQuestion: `${'word '.repeat(30)}end?` } }),
    )
    assert.equal(l.key, 'invest.questions.place.faq')
    assert.equal(l.to, '/member/invest/ctori-4/faq#faq-f1')
    assert.ok(String(l.params.question).length <= 70)
    assert.ok(String(l.params.question).endsWith('…'))
  })
  test('general links nowhere', () => {
    assert.deepEqual(placeLabel('ctori-4', th({})), { key: 'invest.questions.place.general', params: {}, to: null })
  })
})

describe('an answer as blocks', () => {
  test('paragraphs, a list, bold; never HTML', () => {
    const blocks = faqBlocks('First **bold** line\nsame para.\n\n- one\n- **two**\nAfter list.\n\n<b>x</b>')
    assert.deepEqual(blocks, [
      {
        type: 'p',
        spans: [
          { text: 'First ', bold: false },
          { text: 'bold', bold: true },
          { text: ' line same para.', bold: false },
        ],
      },
      { type: 'ul', items: [[{ text: 'one', bold: false }], [{ text: 'two', bold: true }]] },
      { type: 'p', spans: [{ text: 'After list.', bold: false }] },
      { type: 'p', spans: [{ text: '<b>x</b>', bold: false }] },
    ])
  })
  test('an unmatched ** stays text', () => {
    assert.deepEqual(faqBlocks('a ** b'), [{ type: 'p', spans: [{ text: 'a ** b', bold: false }] }])
  })
})

describe('bySection (the pages)', () => {
  test('keeps the server order and groups by first appearance', async () => {
    const { bySection } = await import('../../app/utils/investQuestions.ts')
    const g = bySection([
      { id: 'a', section: 'A' },
      { id: 'b', section: 'B' },
      { id: 'c', section: 'A' },
    ])
    assert.deepEqual(
      g.map((x) => [x.section, x.items.map((i) => i.id)]),
      [
        ['A', ['a', 'c']],
        ['B', ['b']],
      ],
    )
  })
})
