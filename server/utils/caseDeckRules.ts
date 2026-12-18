/**
 * Comments ON a case's document (a founder's pitch deck, a PDF): the pure rules. No
 * database, no Nuxt, so `npm run test:unit` pins them (tests/unit/case-deck.test.ts).
 * The SQL is server/utils/dealDocumentComments.ts.
 *
 * A pin on the deck is a deal_comments row with a place (hq migration 056): the document
 * VERSION it was written on, the 1-based page, and where on the page (a point in % of the
 * page). It is input on the case like any other comment (decision 2026-10-22 §5), so the
 * case's rule decides who sees it, after the case and its material:
 *   - the committee (`current-komite`) sees every thread, with names, agents labelled;
 *   - a member sees their own threads (withdrawn ones marked) and the replies on them,
 *     never which committee member replied, and never anyone else's thread;
 *   - an agent's comment has no person, so it is never a member's own: the committee's.
 * Only the committee replies.
 */

export const DECK_COMMENT_KINDS = ['comment', 'founder_question'] as const
export type DeckCommentKind = (typeof DECK_COMMENT_KINDS)[number]
export const MAX_DECK_COMMENT = 4000
export const MAX_PAGE = 2000
/** Shown names of agents are cut to this (the table's CHECK). */
export const MAX_AGENT_NAME = 80
/** Comments one agent token may write in an hour, across all cases. */
export const AGENT_MAX_PER_HOUR = 120

/** What `page-N` (the frame's section id for page N) or N means: the page, or null. */
export function deckPageOf(value: unknown): number | null {
  let n: number | null = null
  if (typeof value === 'number' && Number.isInteger(value)) n = value
  else if (typeof value === 'string') {
    const m = /^(?:page-)?([1-9][0-9]{0,3})$/.exec(value)
    if (m) n = Number(m[1])
  }
  return n !== null && n >= 1 && n <= MAX_PAGE ? n : null
}

/** The frame's section id of a page. */
export const deckPageId = (page: number) => `page-${page}`

export interface PagePoint {
  x: number
  y: number
  vw: number
  vh: number
}

export interface PageTarget {
  level?: 'page'
  /** x, y in % of the PAGE (not the document), so it holds at any size and in both views. */
  point?: PagePoint
}

const pct = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100
const px = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 10000
const round2 = (x: number) => Math.round(x * 100) / 100

/**
 * Where on the page, from the viewer or an agent: only `level` and `point`, each checked.
 * undefined/null/'' = no target; anything malformed = 'bad'.
 */
export function cleanDeckTarget(value: unknown): PageTarget | null | 'bad' {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'object' || Array.isArray(value)) return 'bad'
  const v = value as Record<string, unknown>
  const out: PageTarget = {}
  if (v.level !== undefined && v.level !== null) {
    if (v.level !== 'page') return 'bad'
    out.level = 'page'
  }
  if (v.point !== undefined && v.point !== null) {
    const p = v.point as Record<string, unknown>
    if (typeof p !== 'object' || !pct(p.x) || !pct(p.y)) return 'bad'
    // An agent has no viewport; 0 says so.
    const vw = p.vw === undefined ? 0 : p.vw
    const vh = p.vh === undefined ? 0 : p.vh
    if (!px(vw) || !px(vh)) return 'bad'
    out.point = {
      x: round2(p.x as number),
      y: round2(p.y as number),
      vw: Math.round(vw as number),
      vh: Math.round(vh as number),
    }
  }
  return Object.keys(out).length ? out : null
}

/** The body of a comment: trimmed, CRLF to LF, 1 to `max` characters; else 'empty' or 'long'. */
export function deckBody(value: unknown, max = MAX_DECK_COMMENT): string | 'empty' | 'long' {
  if (typeof value !== 'string' || !value.trim()) return 'empty'
  const body = value.replace(/\r\n/g, '\n').trim()
  return body.length > max ? 'long' : body
}

/** The name an agent is shown under: its token's name, trimmed and cut, never empty. */
export function deckAgentName(tokenName: string): string {
  const name = tokenName.replace(/\s+/g, ' ').trim().slice(0, MAX_AGENT_NAME)
  return name || 'agent'
}

export interface DeckViewer {
  personId: string
  isCommittee: boolean
}

/** One deal_comments row of a document's threads, as the SQL reads it. */
export interface DeckRow {
  id: string
  parent_id: string | null
  kind: string
  page: number | null
  target: PageTarget | null
  body: string
  withdrawn_at: string | null
  created_at: string
  author_person_id: string | null
  author_name: string | null
  by_kind: 'person' | 'agent'
  agent_ref: string | null
  /** the version of the document the thread (its root) was written on */
  version: number
  /** for a reply: its root's author and withdrawal; for a root: its own */
  root_author_person_id: string | null
  root_withdrawn_at: string | null
}

/**
 * Whether this viewer may see this row. The committee: every row. A member: their own
 * roots (withdrawn ones too, marked), and the replies on them that are not withdrawn.
 */
export function canSeeDeckRow(viewer: DeckViewer, row: DeckRow): boolean {
  if (viewer.isCommittee) return true
  if (row.root_author_person_id !== viewer.personId) return false
  return row.parent_id === null || row.withdrawn_at === null
}

export interface DeckReply {
  id: string
  body: string
  public: false
  createdAt: string
  withdrawnAt: string | null
  mine: boolean
  /** committee only */
  author?: { name: string }
}

/** The shape the deck's comment layer reads (app/composables/useDocumentComments.ts). */
export interface DeckThread {
  id: string
  kind: string
  visibility: 'committee'
  anchor: null
  /** `page-N`, the frame's id of the page; null = the document as a whole */
  slide: string | null
  page: number | null
  anchorTitle: null
  target: PageTarget | null
  quote: null
  body: string
  version: number
  createdAt: string
  withdrawnAt: string | null
  mine: boolean
  public: false
  replies: DeckReply[]
  /** committee only: the person who wrote it */
  author?: { name: string }
  /** committee only (only the committee sees an agent's comment): the agent, labelled as one */
  agent?: { name: string }
}

/** Rows (oldest first) into the threads this viewer may see. */
export function buildDeckThreads(viewer: DeckViewer, rows: DeckRow[]): DeckThread[] {
  const visible = rows.filter((r) => canSeeDeckRow(viewer, r))
  const threads: DeckThread[] = []
  const byId = new Map<string, DeckThread>()
  for (const r of visible) {
    if (r.parent_id) continue
    const agent = r.by_kind === 'agent'
    const th: DeckThread = {
      id: r.id,
      kind: r.kind,
      visibility: 'committee',
      anchor: null,
      slide: r.page ? deckPageId(r.page) : null,
      page: r.page,
      anchorTitle: null,
      target: r.target ?? null,
      quote: null,
      body: r.body,
      version: r.version,
      createdAt: r.created_at,
      withdrawnAt: r.withdrawn_at,
      mine: !agent && r.author_person_id === viewer.personId,
      public: false,
      replies: [],
      ...(viewer.isCommittee && !agent ? { author: { name: r.author_name ?? '' } } : {}),
      ...(viewer.isCommittee && agent ? { agent: { name: r.agent_ref ?? 'agent' } } : {}),
    }
    threads.push(th)
    byId.set(th.id, th)
  }
  for (const r of visible) {
    if (!r.parent_id) continue
    const th = byId.get(r.parent_id)
    if (!th) continue
    th.replies.push({
      id: r.id,
      body: r.body,
      public: false,
      createdAt: r.created_at,
      withdrawnAt: r.withdrawn_at,
      mine: r.author_person_id === viewer.personId,
      ...(viewer.isCommittee ? { author: { name: r.author_name ?? '' } } : {}),
    })
  }
  return threads
}

/** What an agent posts: checked and cleaned, or the first problem as a sentence for its log. */
export function parseAgentComment(input: Record<string, unknown>):
  | {
      ok: true
      value: {
        page: number | null
        target: PageTarget | null
        body: string
        kind: DeckCommentKind
        version: number | null
      }
    }
  | { ok: false; error: string } {
  const body = deckBody(input.body)
  if (body === 'empty') return { ok: false, error: 'body is required' }
  if (body === 'long') return { ok: false, error: `body is at most ${MAX_DECK_COMMENT} characters` }
  const kind = input.kind === undefined || input.kind === null ? 'comment' : input.kind
  if (!DECK_COMMENT_KINDS.includes(kind as DeckCommentKind)) {
    return { ok: false, error: `kind must be one of ${DECK_COMMENT_KINDS.join(', ')}` }
  }
  let page: number | null = null
  if (input.page !== undefined && input.page !== null) {
    page = typeof input.page === 'number' ? deckPageOf(input.page) : null
    if (page === null) return { ok: false, error: `page must be a whole number from 1 to ${MAX_PAGE}` }
  }
  let target: PageTarget | null = null
  if (input.point !== undefined && input.point !== null) {
    if (page === null) return { ok: false, error: 'a point needs a page' }
    const t = cleanDeckTarget({ level: 'page', point: input.point })
    if (t === 'bad' || t === null) return { ok: false, error: 'point must be {x, y}, each 0 to 100 (% of the page)' }
    target = t
  } else if (page !== null) {
    target = { level: 'page' }
  }
  let version: number | null = null
  if (input.version !== undefined && input.version !== null) {
    if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
      return { ok: false, error: 'version must be a whole number from 1' }
    }
    version = input.version
  }
  return { ok: true, value: { page, target, body, kind: kind as DeckCommentKind, version } }
}
