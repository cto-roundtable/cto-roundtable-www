// The red thread of CTORI questions, the pure half the pages share (FAQ, Spørsmål og svar,
// the deck, the committee's inbox): where a thread was asked (its place, and the link
// there), how far it has come (its status), and an FAQ answer's plain text as blocks.
// No Vue and no Nuxt, so tests/unit/invest-questions.test.ts runs it directly. Who sees
// which thread is the server's (server/utils/investComments.ts), never this file's.

/** Where a question was asked. `slide` and `document` are on a document; `faq` on an FAQ item. */
export interface ThreadPlace {
  kind: 'slide' | 'document' | 'faq' | 'general'
  documentKey?: string | null
  documentTitle?: string | null
  /** The slide's element id (or its number) in the version it was written on. */
  slide?: string | null
  /** 1-based, in that version; null when the slide is gone or unknown. */
  slideNumber?: number | null
  faqItemId?: string | null
  faqQuestion?: string | null
}

export interface ThreadLike {
  id: string
  place: ThreadPlace
  public: boolean
  withdrawnAt: string | null
  replies: { withdrawnAt: string | null }[]
  /** The published FAQ item made from this thread (the committee sees drafts too). */
  faqItem: { id: string; question: string; status?: string } | null
}

export const THREAD_STATUSES = ['waiting', 'answered', 'shared', 'faq', 'withdrawn'] as const
export type ThreadStatus = (typeof THREAD_STATUSES)[number]

/**
 * How far a thread has come, one word:
 *   withdrawn   the writer took it back;
 *   faq         an FAQ item was made of it (published, or for the committee any);
 *   waiting     no reply yet (also when the writer shared it with everyone: it still waits);
 *   shared      answered, and everyone sees it (the writer chose "alle", or a reply is for everyone);
 *   answered    answered, for the writer only.
 */
export function threadStatus(th: ThreadLike): ThreadStatus {
  if (th.withdrawnAt) return 'withdrawn'
  if (th.faqItem) return 'faq'
  if (!th.replies.some((r) => !r.withdrawnAt)) return 'waiting'
  return th.public ? 'shared' : 'answered'
}

/** The committee's inbox filters. */
export const INBOX_FILTERS = ['waiting', 'all', 'shared', 'faq'] as const
export type InboxFilter = (typeof INBOX_FILTERS)[number]

export function inInbox(th: ThreadLike, filter: InboxFilter): boolean {
  const s = threadStatus(th)
  if (filter === 'all') return true
  if (filter === 'waiting') return s === 'waiting'
  if (filter === 'faq') return s === 'faq'
  return th.public && !th.withdrawnAt
}

/** A label as an i18n key and its parameters, and where it links (null: nowhere to go). */
export interface PlaceLabel {
  key: string
  params: Record<string, string | number>
  to: string | null
}

/**
 * The chip that says where a question was asked, and the link back there:
 *   "Presentasjonen, slide 4" -> the deck, opened on that thread (and so its slide);
 *   "Presentasjonen"          -> the deck;
 *   "FAQ: <question>"         -> the FAQ, opened on that item;
 *   "Generelt"                -> nowhere (it is on the page you are on).
 */
export function placeLabel(slug: string, th: Pick<ThreadLike, 'id' | 'place'>): PlaceLabel {
  const p = th.place
  const base = `/member/invest/${slug}`
  if ((p.kind === 'slide' || p.kind === 'document') && p.documentKey) {
    const doc = `${base}/dokument/${p.documentKey}`
    const name = p.documentKey === 'deck' ? null : (p.documentTitle ?? p.documentKey)
    if (p.kind === 'slide') {
      const query = `?thread=${th.id}`
      if (p.slideNumber) {
        return name
          ? { key: 'invest.questions.place.docSlide', params: { name, n: p.slideNumber }, to: doc + query }
          : { key: 'invest.questions.place.deckSlide', params: { n: p.slideNumber }, to: doc + query }
      }
    }
    return name
      ? { key: 'invest.questions.place.doc', params: { name }, to: doc }
      : { key: 'invest.questions.place.deck', params: {}, to: doc }
  }
  if (p.kind === 'faq' && p.faqItemId) {
    return {
      key: 'invest.questions.place.faq',
      params: { question: shorten(p.faqQuestion ?? '', 70) },
      to: `${base}/faq#faq-${p.faqItemId}`,
    }
  }
  return { key: 'invest.questions.place.general', params: {}, to: null }
}

export function shorten(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`
}

/** A run of text, bold or not. */
export interface Span {
  text: string
  bold: boolean
}
export type FaqBlock = { type: 'p'; spans: Span[] } | { type: 'ul'; items: Span[][] }

/**
 * An FAQ answer's plain text as blocks: a blank line starts a paragraph, lines starting
 * "- " are a list, **words** are bold. Anything else is text: no HTML, no links, so it is
 * rendered by Vue as text and never through v-html.
 */
export function faqBlocks(text: string): FaqBlock[] {
  const blocks: FaqBlock[] = []
  for (const chunk of text.replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
    const lines = chunk.split('\n').filter((l) => l.trim())
    let para: string[] = []
    let list: Span[][] | null = null
    const flushPara = () => {
      if (para.length) blocks.push({ type: 'p', spans: spans(para.join(' ')) })
      para = []
    }
    const flushList = () => {
      if (list?.length) blocks.push({ type: 'ul', items: list })
      list = null
    }
    for (const line of lines) {
      const m = /^\s*[-•]\s+(.*)$/.exec(line)
      if (m) {
        flushPara()
        list ??= []
        list.push(spans(m[1] ?? ''))
      } else {
        flushList()
        para.push(line.trim())
      }
    }
    flushPara()
    flushList()
  }
  return blocks
}

/** **bold** inside a line; an unmatched ** is text. */
export function spans(line: string): Span[] {
  const out: Span[] = []
  const re = /\*\*(.+?)\*\*/g
  let at = 0
  for (const m of line.matchAll(re)) {
    if (m.index > at) out.push({ text: line.slice(at, m.index), bold: false })
    out.push({ text: m[1] ?? '', bold: true })
    at = m.index + m[0].length
  }
  if (at < line.length) out.push({ text: line.slice(at), bold: false })
  return out
}

/**
 * Items already in display order (the server sorts them) into sections, in the order the
 * sections first appear.
 */
export function bySection<T extends { section: string }>(items: T[]): { section: string; items: T[] }[] {
  const groups: { section: string; items: T[] }[] = []
  for (const it of items) {
    const g = groups.find((x) => x.section === it.section)
    if (g) g.items.push(it)
    else groups.push({ section: it.section, items: [it] })
  }
  return groups
}
