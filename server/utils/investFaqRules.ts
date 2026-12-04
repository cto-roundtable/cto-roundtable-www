/**
 * The pure rules of an offering's FAQ (invest_faq_items, ctoroundtable-hq migration 054):
 * what a valid item is, who sees what of it, the order of items and sections, and what
 * an item made from a question thread starts as. No database and no Nuxt, so
 * tests/unit/invest-faq.test.ts runs it directly; server/utils/investFaq.ts does the SQL.
 *
 * Order: `position` orders the items of an offering, a section is a name on the item,
 * and sections come in the order of their first item. Every write that touches order
 * renumbers the whole offering to 10, 20, 30 … (normalizePositions), so a section's
 * items always sit together and a move is a swap.
 */

export const FAQ_STATUSES = ['draft', 'published', 'retired'] as const
export type FaqStatus = (typeof FAQ_STATUSES)[number]
export const FAQ_ORIGIN_KINDS = ['meeting', 'slack', 'thread', 'document'] as const
export type FaqOriginKind = (typeof FAQ_ORIGIN_KINDS)[number]

// The table's CHECKs (054).
export const MAX_FAQ_SECTION = 80
export const MAX_FAQ_QUESTION = 300
export const MAX_FAQ_ANSWER = 4000
export const MAX_FAQ_ORIGIN_BYTES = 4096
export const MAX_FAQ_ORIGIN_LABEL = 200

export interface FaqOrigin {
  kind: FaqOriginKind
  label: string
  date?: string
  ref?: string
}

export interface FaqItemRow {
  id: string
  section: string
  position: number
  question: string
  answer: string
  status: FaqStatus
  origin: FaqOrigin[]
  fromThreadId: string | null
  publishedAt: string | null
  createdAt: string
  updatedAt: string
}

/** What a viewer gets of an item: the committee all of it, a member the words only. */
export type FaqItemView = Pick<FaqItemRow, 'id' | 'section' | 'question' | 'answer'> &
  Partial<Pick<FaqItemRow, 'status' | 'origin' | 'fromThreadId' | 'publishedAt' | 'updatedAt'>>

/** A member sees a published item; the committee every item, drafts and retired ones too. */
export function faqVisible(status: FaqStatus, isCommittee: boolean): boolean {
  return isCommittee || status === 'published'
}

/**
 * The item as this viewer may see it, or null. Origin (meetings, Slack, the thread it came
 * from), status and dates are the committee's: a member gets the question and the answer.
 */
export function faqItemView(item: FaqItemRow, isCommittee: boolean): FaqItemView | null {
  if (!faqVisible(item.status, isCommittee)) return null
  const base = { id: item.id, section: item.section, question: item.question, answer: item.answer }
  if (!isCommittee) return base
  return {
    ...base,
    status: item.status,
    origin: item.origin,
    fromThreadId: item.fromThreadId,
    publishedAt: item.publishedAt,
    updatedAt: item.updatedAt,
  }
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim() : null)

export interface FaqInput {
  section?: string
  question?: string
  answer?: string
  status?: FaqStatus
  origin?: FaqOrigin[]
}

/**
 * A committee write, checked like the table checks it, with an i18n key for each refusal.
 * `partial`: an edit, where every field may be left out (but none may be emptied).
 */
export function parseFaqInput(input: Record<string, unknown>, partial: boolean): Parsed<FaqInput> {
  const out: FaqInput = {}
  const text = (key: 'section' | 'question' | 'answer', max: number) => {
    if (input[key] === undefined && partial) return null
    const v = clean(input[key])
    if (!v) return `invest.faq.errors.${key}`
    if (v.length > max) return 'invest.faq.errors.tooLong'
    out[key] = key === 'section' ? v.replace(/\s+/g, ' ') : v
    return null
  }
  const error = text('section', MAX_FAQ_SECTION) ?? text('question', MAX_FAQ_QUESTION) ?? text('answer', MAX_FAQ_ANSWER)
  if (error) return { ok: false, error }
  if (input.status !== undefined) {
    if (!FAQ_STATUSES.includes(input.status as FaqStatus)) return { ok: false, error: 'invest.faq.errors.status' }
    out.status = input.status as FaqStatus
  }
  if (input.origin !== undefined) {
    const origin = parseOrigin(input.origin)
    if (!origin) return { ok: false, error: 'invest.faq.errors.origin' }
    out.origin = origin
  }
  return { ok: true, value: out }
}

/** An origin list as the table accepts it (054's invest_faq_origin_ok), cleaned to the known fields; null if not. */
export function parseOrigin(value: unknown): FaqOrigin[] | null {
  if (!Array.isArray(value)) return null
  const out: FaqOrigin[] = []
  for (const e of value) {
    if (!e || typeof e !== 'object') return null
    const o = e as Record<string, unknown>
    const label = clean(o.label)
    if (!FAQ_ORIGIN_KINDS.includes(o.kind as FaqOriginKind) || !label || label.length > MAX_FAQ_ORIGIN_LABEL)
      return null
    const item: FaqOrigin = { kind: o.kind as FaqOriginKind, label }
    if (typeof o.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(o.date)) item.date = o.date.slice(0, 10)
    if (typeof o.ref === 'string' && o.ref.trim()) item.ref = o.ref.trim().slice(0, 300)
    out.push(item)
  }
  return JSON.stringify(out).length <= MAX_FAQ_ORIGIN_BYTES ? out : null
}

export interface Ordered {
  id: string
  section: string
  position: number
  createdAt: string
}

/**
 * The items in display order: sections in the order of their first item, items within a
 * section by position (ties: the older first).
 */
export function displayOrder<T extends Ordered>(items: T[]): T[] {
  const sorted = [...items].sort(
    (a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  )
  const sections: string[] = []
  for (const it of sorted) if (!sections.includes(it.section)) sections.push(it.section)
  return sections.flatMap((s) => sorted.filter((it) => it.section === s))
}

/** Sections with their items, in display order. */
export function groupSections<T extends Ordered>(items: T[]): { section: string; items: T[] }[] {
  const groups: { section: string; items: T[] }[] = []
  for (const it of displayOrder(items)) {
    const last = groups[groups.length - 1]
    if (last && last.section === it.section) last.items.push(it)
    else groups.push({ section: it.section, items: [it] })
  }
  return groups
}

/** 10, 20, 30 … in display order: the positions that change (id and the new position). */
export function normalizePositions(items: Ordered[]): { id: string; position: number }[] {
  return displayOrder(items)
    .map((it, i) => ({ id: it.id, from: it.position, position: (i + 1) * 10 }))
    .filter((x) => x.from !== x.position)
    .map(({ id, position }) => ({ id, position }))
}

/**
 * Where an item goes in a section: right after that section's last item (the same
 * position, and created later, so after it; then renumbered), or after everything for a
 * new section.
 */
export function positionInSection(items: Ordered[], section: string, exceptId?: string): number {
  const others = items.filter((it) => it.id !== exceptId)
  const inSection = others.filter((it) => it.section === section)
  if (inSection.length) return Math.max(...inSection.map((it) => it.position))
  return others.length ? Math.max(...others.map((it) => it.position)) + 10 : 10
}

/**
 * Move one item a step up or down within its section; every item renumbered. Null when
 * it cannot move that way (first or last of its section, or not there).
 */
export function moveWithinSection(
  items: Ordered[],
  id: string,
  dir: 'up' | 'down',
): { id: string; position: number }[] | null {
  const order = displayOrder(items)
  const i = order.findIndex((it) => it.id === id)
  if (i < 0) return null
  const j = dir === 'up' ? i - 1 : i + 1
  const me = order[i] as Ordered
  const other = order[j]
  if (!other || other.section !== me.section) return null
  order[i] = other
  order[j] = me
  return order
    .map((it, k) => ({ id: it.id, from: it.position, position: (k + 1) * 10 }))
    .filter((x) => x.from !== x.position)
    .map(({ id: itemId, position }) => ({ id: itemId, position }))
}

export interface PromoteSource {
  body: string
  createdAt: string
  replies: { body: string; createdAt: string; withdrawnAt: string | null; byCommittee: boolean }[]
}

/**
 * What "Legg i FAQ-en" starts as: the question as asked, and the committee's latest reply
 * as the answer, each cut to what the table holds. The committee edits both before saving.
 */
export function promoteDraft(thread: PromoteSource): { question: string; answer: string } {
  const replies = thread.replies
    .filter((r) => !r.withdrawnAt && r.byCommittee && r.body.trim())
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const latest = replies[replies.length - 1]
  return {
    question: thread.body.replace(/\s+/g, ' ').trim().slice(0, MAX_FAQ_QUESTION),
    answer: (latest?.body ?? '').trim().slice(0, MAX_FAQ_ANSWER),
  }
}

/** The origin an item made from a thread gets: the thread, by id and date, never the asker's name. */
export function threadOrigin(threadId: string, askedAt: string): FaqOrigin {
  return { kind: 'thread', label: 'Member question in the portal', date: askedAt.slice(0, 10), ref: threadId }
}
