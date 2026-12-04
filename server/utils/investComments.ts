/**
 * Questions and comments about an offering (the CTORI4 deck, its FAQ, or the offering in
 * general), and the committee's replies. Table invest_document_comments (ctoroundtable-hq
 * migrations 043, 044 and 054). All SQL for it lives here; the offering check
 * (requireVisibleOffering) runs first.
 *
 * One thread per question, whatever door it came in by (054, Snorre 2026-12-04): its
 * PLACE is a spot on a slide or the document as a whole (document_id, as 043/044), an FAQ
 * item (faq_item_id, "spør om dette"), or the offering in general (neither). The
 * visibility rules below are the same for every place, and so are reply, "for alle" and
 * withdraw. An FAQ item made from a thread points back at it (invest_faq_items.from_thread_id).
 *
 * Who sees what. The committee runs investment matters and the board (`styret`) is
 * network only (Snorre, 2026-10-29), so the board gets nothing extra here:
 *   - the investment committee (`current-komite`) sees every thread on every version
 *     of the document, with names, and is the only one that replies;
 *   - a member sees their own threads, with every reply on them;
 *   - the WRITER chooses who sees a comment or question (044, Snorre 2026-10-30):
 *     "bare komiteen" (visibility `committee`, as above) or "alle" (`all`: every member
 *     who can see the offering sees it, and the replies on it the committee gave for
 *     everyone). Whether "alle" shows the writer's name is PUBLIC_SHOWS_AUTHOR;
 *   - a reply the committee marks public ("for alle") on a `committee` question is shown
 *     to every member, with the question it answers, WITHOUT the asker's name: they
 *     did not choose to be shown.
 * A member never sees which committee member replied: the reply is "the committee".
 * The filtering happens in SQL, so a row a viewer may not see never leaves the database.
 *
 * A comment is written on the CURRENT version of the document and stays tied to that
 * version (document_id), so a new deck keeps the old comments readable. Where it is:
 *   - anchor: the block it is about, an element id (a slide, `slide-4`, checked against
 *     the document's own sections) or a block anchor the viewer made (`part1~p[2]`),
 *     or null for the whole document;
 *   - slide: the slide it sits on (its id, checked, or its 1-based number);
 *   - target: where in the block (the words around a selection, a point, a level), kept
 *     as the viewer sent it, cleaned to known fields;
 *   - quote: the words selected.
 */

export const DOCUMENT_COMMENT_KINDS = ['question', 'comment'] as const
export type DocumentCommentKind = (typeof DOCUMENT_COMMENT_KINDS)[number]
export const DOCUMENT_COMMENT_VISIBILITIES = ['committee', 'all'] as const
export type DocumentCommentVisibility = (typeof DOCUMENT_COMMENT_VISIBILITIES)[number]
/** What a comment is when the writer does not say: "bare komiteen" (dc-65 H3, recommended). */
export const DEFAULT_VISIBILITY: DocumentCommentVisibility = 'committee'
/** A comment for "alle" shows its writer's name to the other members (dc-65 H2, recommended yes). */
export const PUBLIC_SHOWS_AUTHOR = true
export const MAX_DOCUMENT_COMMENT = 4000
export const MAX_DOCUMENT_QUOTE = 300
/** Comments and replies one person may write in an hour, across all documents. */
const MAX_PER_HOUR = 20

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// The same rules as the table's CHECKs (044).
const ANCHOR = /^[A-Za-z0-9_~./:#[\]-]{1,300}$/
const SLIDE_NUMBER = /^[1-9][0-9]{0,3}$/
const TARGET_LEVELS = ['block', 'box', 'part', 'page'] as const

export interface OutlinePart {
  id: string
  title: string
}

export interface DocumentReply {
  id: string
  body: string
  public: boolean
  createdAt: string
  withdrawnAt: string | null
  mine: boolean
  /** committee only */
  author?: { name: string }
}

/** Where in a block a comment is, as the viewer reported it (cleaned to these fields). */
export interface DocumentCommentTarget {
  prefix?: string
  suffix?: string
  /** x, y in % of the document; vw, vh the frame's viewport when it was taken. */
  point?: { x: number; y: number; vw: number; vh: number }
  level?: (typeof TARGET_LEVELS)[number]
}

export interface DocumentThread {
  id: string
  kind: DocumentCommentKind
  /** Who the writer chose to see it. */
  visibility: DocumentCommentVisibility
  anchor: string | null
  /** The slide it sits on: an id of the outline, or a 1-based number. */
  slide: string | null
  /** The anchored part's (or its slide's) title in the version it was written on. */
  anchorTitle: string | null
  target: DocumentCommentTarget | null
  quote: string | null
  body: string
  version: number
  createdAt: string
  withdrawnAt: string | null
  mine: boolean
  /** Shown to every member: the writer chose "alle", or a reply on it is for everyone. */
  public: boolean
  replies: DocumentReply[]
  /** The committee; and every member on a comment for "alle" when PUBLIC_SHOWS_AUTHOR. */
  author?: { name: string }
  /** Where it was asked (app/utils/investQuestions.ts turns it into a label and a link). */
  place: ThreadPlace
  /** The FAQ item made from it: published (the committee: any status), else null. */
  faqItem: { id: string; question: string; status?: string } | null
}

export interface ThreadPlace {
  kind: 'slide' | 'document' | 'faq' | 'general'
  documentKey: string | null
  documentTitle: string | null
  slide: string | null
  slideNumber: number | null
  faqItemId: string | null
  faqQuestion: string | null
}

/** The investment committee reads every thread with names and replies. One place to change it. */
export function isDocumentCommentReader(personId: string): Promise<boolean> {
  return isCommitteeMember(personId)
}

// The outline of a version never changes (a version's bytes are fixed), so it is
// kept per sha256 for the life of the server.
const outlineCache = new Map<string, OutlinePart[]>()

/**
 * The parts a comment can point at: every element with an id that is a <section>
 * (the deck's slides), titled by its first heading. A document without sections has
 * no parts; comments on it are on the whole document.
 */
export function documentOutline(html: string): OutlinePart[] {
  const parts: OutlinePart[] = []
  const re = /<section\b[^>]*\bid\s*=\s*["']([A-Za-z][A-Za-z0-9_-]{0,63})["'][^>]*>([\s\S]*?)(?=<section\b|$)/gi
  for (const m of html.matchAll(re)) {
    const heading = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(m[2] ?? '')
    const title = heading ? textOf(heading[1] ?? '') : ''
    parts.push({ id: m[1] as string, title: title.slice(0, 140) })
  }
  return parts
}

function textOf(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

async function outlinesFor(offeringId: string, key: string): Promise<Map<number, OutlinePart[]>> {
  const sql = useDatabase()
  const versions = await sql`
    SELECT version, sha256 FROM invest_offering_documents
    WHERE offering_id = ${offeringId} AND key = ${key}
  `
  const missing = versions.filter((v: any) => !outlineCache.has(v.sha256)).map((v: any) => v.version as number)
  if (missing.length) {
    const rows = await sql`
      SELECT sha256, content_type, body FROM invest_offering_documents
      WHERE offering_id = ${offeringId} AND key = ${key} AND version = ANY(${missing})
    `
    for (const r of rows as any[]) {
      const html = String(r.content_type).startsWith('text/html') ? toText(r.body) : ''
      outlineCache.set(r.sha256, documentOutline(html))
    }
  }
  return new Map(versions.map((v: any) => [v.version as number, outlineCache.get(v.sha256) ?? []]))
}

/** bytea comes back as a hex string ("\x…") or a Uint8Array, depending on the driver path. */
function toText(v: unknown): string {
  if (typeof v === 'string') return Buffer.from(v.startsWith('\\x') ? v.slice(2) : v, 'hex').toString('utf8')
  return Buffer.from(v as Uint8Array).toString('utf8')
}

/** The current version of a document (id, version and its outline), or a 404. */
async function currentVersion(offeringId: string, key: string) {
  const sql = useDatabase()
  const rows = await sql`
    SELECT id, version FROM invest_offering_documents
    WHERE offering_id = ${offeringId} AND key = ${key}
    ORDER BY version DESC
    LIMIT 1
  `
  const r = rows[0] as any
  if (!r) throw createError({ statusCode: 404, message: 'Not found' })
  const outlines = await outlinesFor(offeringId, key)
  return { id: r.id as string, version: r.version as number, outline: outlines.get(r.version) ?? [] }
}

export interface ThreadViewer {
  personId: string
  isCommittee: boolean
}

/**
 * Every row of the offering's threads this viewer may see, oldest first, optionally only
 * one document (by key), only FAQ threads, or only one FAQ item. The visibility rule
 * (043, 044) is here once, for every place:
 *   - the committee sees every row;
 *   - a member sees their own threads with every reply on them;
 *   - a root the writer shared with everyone ("alle"), not withdrawn;
 *   - a root with a reply the committee gave for everyone, not withdrawn (without the
 *     asker's name: buildThreads);
 *   - such a reply itself, while its root is not withdrawn.
 */
async function threadRows(
  viewer: ThreadViewer,
  offeringId: string,
  only: { docKey?: string; faqOnly?: boolean; faqItemId?: string } = {},
) {
  const sql = useDatabase()
  const docKey = only.docKey ?? null
  const faqOnly = Boolean(only.faqOnly)
  const faqItemId = only.faqItemId ?? null
  return (await sql`
    SELECT c.id, c.parent_id, c.kind, c.anchor, c.slide, c.target, c.quote, c.body, c.public, c.withdrawn_at,
           c.created_at, c.author_person_id, p.name AS author_name,
           d.version, d.key AS doc_key, d.title AS doc_title,
           c.faq_item_id, fi.question AS faq_question
    FROM invest_document_comments c
    JOIN persons p ON p.id = c.author_person_id
    LEFT JOIN invest_offering_documents d ON d.id = c.document_id
    LEFT JOIN invest_faq_items fi ON fi.id = c.faq_item_id
    LEFT JOIN invest_document_comments root ON root.id = c.parent_id
    WHERE c.offering_id = ${offeringId}
      AND (${docKey}::text IS NULL OR d.key = ${docKey})
      AND (NOT ${faqOnly} OR c.faq_item_id IS NOT NULL)
      AND (${faqItemId}::uuid IS NULL OR c.faq_item_id = ${faqItemId}::uuid)
      AND (
        ${viewer.isCommittee}
        OR COALESCE(root.author_person_id, c.author_person_id) = ${viewer.personId}
        OR (c.parent_id IS NULL AND c.public AND c.withdrawn_at IS NULL)
        OR (c.parent_id IS NULL AND c.withdrawn_at IS NULL AND EXISTS (
              SELECT 1 FROM invest_document_comments x
              WHERE x.parent_id = c.id AND x.public AND x.withdrawn_at IS NULL))
        OR (c.parent_id IS NOT NULL AND c.public AND c.withdrawn_at IS NULL AND root.withdrawn_at IS NULL)
      )
    ORDER BY c.created_at, c.id
  `) as any[]
}

/** The FAQ items made from threads, by thread id: published ones, and for the committee every one. */
async function promotedItems(viewer: ThreadViewer, offeringId: string) {
  const sql = useDatabase()
  const rows = (await sql`
    SELECT id, question, status, from_thread_id
    FROM invest_faq_items
    WHERE offering_id = ${offeringId} AND from_thread_id IS NOT NULL
      AND (${viewer.isCommittee} OR status = 'published')
    ORDER BY (status = 'published') DESC, created_at DESC
  `) as any[]
  const out = new Map<string, { id: string; question: string; status?: string }>()
  for (const r of rows) {
    if (out.has(r.from_thread_id)) continue
    out.set(r.from_thread_id, {
      id: r.id,
      question: r.question,
      ...(viewer.isCommittee ? { status: r.status } : {}),
    })
  }
  return out
}

/** Rows into threads (roots with their replies), each with its place and FAQ item. */
async function buildThreads(viewer: ThreadViewer, offeringId: string, rows: any[]): Promise<DocumentThread[]> {
  const keys = [...new Set(rows.filter((r) => r.doc_key).map((r) => r.doc_key as string))]
  const outlinesByKey = new Map(
    await Promise.all(keys.map(async (k) => [k, await outlinesFor(offeringId, k)] as const)),
  )
  const promoted = await promotedItems(viewer, offeringId)
  const threads: DocumentThread[] = []
  const byId = new Map<string, DocumentThread>()
  for (const r of rows) {
    if (r.parent_id) continue
    const outline = r.doc_key ? (outlinesByKey.get(r.doc_key)?.get(r.version) ?? []) : []
    const mine = r.author_person_id === viewer.personId
    const titleOf = (id: string | null) => (id ? (outline.find((o) => o.id === id)?.title ?? null) : null)
    const shown = r.public && !r.withdrawn_at
    const t: DocumentThread = {
      id: r.id,
      kind: r.kind,
      visibility: r.public ? 'all' : 'committee',
      anchor: r.anchor,
      slide: r.slide,
      anchorTitle: titleOf(r.anchor) ?? titleOf(r.slide),
      target: r.target ?? null,
      quote: r.quote,
      body: r.body,
      version: r.version ?? 0,
      createdAt: r.created_at,
      withdrawnAt: r.withdrawn_at,
      mine,
      public: shown,
      replies: [],
      ...(viewer.isCommittee || (shown && PUBLIC_SHOWS_AUTHOR) ? { author: { name: r.author_name } } : {}),
      place: placeOf(r, outline),
      faqItem: promoted.get(r.id) ?? null,
    }
    threads.push(t)
    byId.set(t.id, t)
  }
  for (const r of rows) {
    if (!r.parent_id) continue
    const t = byId.get(r.parent_id)
    if (!t) continue
    // A member sees withdrawn replies nowhere; the committee sees them, marked.
    if (r.withdrawn_at && !viewer.isCommittee) continue
    // A withdrawn question is shown to nobody but its author and the committee, so it is not "for everyone".
    if (r.public && !r.withdrawn_at && !t.withdrawnAt) t.public = true
    t.replies.push({
      id: r.id,
      body: r.body,
      public: r.public,
      createdAt: r.created_at,
      withdrawnAt: r.withdrawn_at,
      mine: r.author_person_id === viewer.personId,
      ...(viewer.isCommittee ? { author: { name: r.author_name } } : {}),
    })
  }
  return threads
}

function placeOf(r: any, outline: OutlinePart[]): ThreadPlace {
  const none = {
    documentKey: null,
    documentTitle: null,
    slide: null,
    slideNumber: null,
    faqItemId: null,
    faqQuestion: null,
  }
  if (r.doc_key) {
    const slide = (r.slide as string | null) ?? null
    let slideNumber: number | null = null
    if (slide) {
      const i = outline.findIndex((o) => o.id === slide)
      slideNumber = i >= 0 ? i + 1 : SLIDE_NUMBER.test(slide) ? Number(slide) : null
    }
    return {
      ...none,
      kind: slide ? 'slide' : 'document',
      documentKey: r.doc_key,
      documentTitle: r.doc_title ?? null,
      slide,
      slideNumber,
    }
  }
  if (r.faq_item_id) return { ...none, kind: 'faq', faqItemId: r.faq_item_id, faqQuestion: r.faq_question ?? null }
  return { ...none, kind: 'general' }
}

/**
 * What this viewer may see on one document: the current version's outline, and the
 * threads (oldest first), on every version.
 */
export async function listDocumentThreads(
  viewer: ThreadViewer,
  offeringId: string,
  key: string,
): Promise<{ version: number; outline: OutlinePart[]; threads: DocumentThread[] }> {
  const current = await currentVersion(offeringId, key)
  const threads = await buildThreads(viewer, offeringId, await threadRows(viewer, offeringId, { docKey: key }))
  return { version: current.version, outline: current.outline, threads }
}

/**
 * Every thread of the offering this viewer may see, from every place (Spørsmål og svar,
 * the committee's inbox), or only the FAQ's threads (the FAQ page).
 */
export async function listOfferingThreads(
  viewer: ThreadViewer,
  offeringId: string,
  only: { faqOnly?: boolean } = {},
): Promise<DocumentThread[]> {
  return buildThreads(viewer, offeringId, await threadRows(viewer, offeringId, only))
}

/** One thread with every reply, for the committee (promoting it to the FAQ), or null. */
export async function committeeThread(offeringId: string, threadId: string) {
  if (!UUID.test(threadId)) return null
  const sql = useDatabase()
  const rows = (await sql`
    SELECT c.id, c.parent_id, c.body, c.created_at, c.withdrawn_at
    FROM invest_document_comments c
    WHERE c.offering_id = ${offeringId} AND (c.id = ${threadId} OR c.parent_id = ${threadId})
    ORDER BY c.created_at
  `) as any[]
  const root = rows.find((r) => r.id === threadId && !r.parent_id)
  if (!root) return null
  return {
    id: root.id as string,
    body: root.body as string,
    createdAt: new Date(root.created_at).toISOString(),
    withdrawnAt: root.withdrawn_at as string | null,
    replies: rows
      .filter((r) => r.parent_id)
      .map((r) => ({
        body: r.body as string,
        createdAt: new Date(r.created_at).toISOString(),
        withdrawnAt: r.withdrawn_at as string | null,
        // Only the committee replies (reply.post.ts), so every reply is the committee's.
        byCommittee: true,
      })),
  }
}

function cleanBody(value: unknown, max: number, errorKey: string): string {
  if (typeof value !== 'string' || !value.trim()) throw createError({ statusCode: 400, message: errorKey })
  const body = value.replace(/\r\n/g, '\n').trim()
  if (body.length > max) throw createError({ statusCode: 400, message: 'invest.comments.errors.tooLong' })
  return body
}

async function underRateLimit(personId: string) {
  const sql = useDatabase()
  const recent = await sql`
    SELECT COUNT(*)::int AS n FROM invest_document_comments
    WHERE author_person_id = ${personId} AND created_at > NOW() - interval '1 hour'
  `
  if ((recent[0] as any).n >= MAX_PER_HOUR) {
    throw createError({ statusCode: 429, message: 'invest.comments.errors.tooMany' })
  }
}

const given = (v: unknown) => v !== undefined && v !== null && v !== ''

/**
 * Where in a block, from the viewer: only the known fields, each checked, so what is
 * stored is small and means one thing. Anything else in it is dropped; a bad value
 * of a known field is a 400.
 */
function cleanTarget(value: unknown): DocumentCommentTarget | null {
  if (!given(value)) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw createError({ statusCode: 400, message: 'invest.comments.errors.anchor' })
  }
  const v = value as Record<string, unknown>
  const out: DocumentCommentTarget = {}
  const bad = () => createError({ statusCode: 400, message: 'invest.comments.errors.anchor' })
  for (const k of ['prefix', 'suffix'] as const) {
    if (!given(v[k])) continue
    if (typeof v[k] !== 'string') throw bad()
    out[k] = (v[k] as string).slice(0, 64)
  }
  if (given(v.point)) {
    const p = v.point as Record<string, unknown>
    const n = (x: unknown, max: number) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= max
    if (typeof p !== 'object' || !n(p.x, 100) || !n(p.y, 100) || !n(p.vw, 10000) || !n(p.vh, 10000)) throw bad()
    const r = (x: unknown) => Math.round((x as number) * 100) / 100
    out.point = { x: r(p.x), y: r(p.y), vw: Math.round(p.vw as number), vh: Math.round(p.vh as number) }
  }
  if (given(v.level)) {
    if (!TARGET_LEVELS.includes(v.level as (typeof TARGET_LEVELS)[number])) throw bad()
    out.level = v.level as (typeof TARGET_LEVELS)[number]
  }
  return Object.keys(out).length ? out : null
}

/** A member (or the committee) writes a comment or question on the current version. */
export async function addDocumentComment(
  personId: string,
  offeringId: string,
  key: string,
  input: {
    kind?: unknown
    body?: unknown
    anchor?: unknown
    slide?: unknown
    target?: unknown
    quote?: unknown
    visibility?: unknown
  },
): Promise<{ id: string }> {
  if (!DOCUMENT_COMMENT_KINDS.includes(input.kind as DocumentCommentKind)) {
    throw createError({ statusCode: 400, message: 'invest.comments.errors.kind' })
  }
  const visibility = given(input.visibility) ? input.visibility : DEFAULT_VISIBILITY
  if (!DOCUMENT_COMMENT_VISIBILITIES.includes(visibility as DocumentCommentVisibility)) {
    throw createError({ statusCode: 400, message: 'invest.comments.errors.visibility' })
  }
  const body = cleanBody(input.body, MAX_DOCUMENT_COMMENT, 'invest.comments.errors.body')
  const current = await currentVersion(offeringId, key)
  // The slide: one of this version's sections, or a slide's number when it has no id.
  let slide: string | null = null
  if (given(input.slide)) {
    const ok =
      typeof input.slide === 'string' &&
      (current.outline.some((o) => o.id === input.slide) || SLIDE_NUMBER.test(input.slide))
    if (!ok) throw createError({ statusCode: 400, message: 'invest.comments.errors.anchor' })
    slide = input.slide as string
  }
  // The anchor: a section of this version, or a block anchor the viewer made in it
  // (which only the frame can resolve; it is checked for shape, like the table does).
  let anchor: string | null = null
  if (given(input.anchor)) {
    if (typeof input.anchor !== 'string' || !ANCHOR.test(input.anchor)) {
      throw createError({ statusCode: 400, message: 'invest.comments.errors.anchor' })
    }
    anchor = input.anchor
    // An anchor that is a slide is on that slide.
    if (!slide && current.outline.some((o) => o.id === anchor)) slide = anchor
  }
  const target = cleanTarget(input.target)
  let quote: string | null = null
  if (typeof input.quote === 'string' && input.quote.trim()) {
    quote = input.quote.replace(/\s+/g, ' ').trim()
    if (quote.length > MAX_DOCUMENT_QUOTE)
      throw createError({ statusCode: 400, message: 'invest.comments.errors.quote' })
  }
  await underRateLimit(personId)
  const sql = useDatabase()
  const [, rows] = (await sql.transaction([
    setActor(sql, `portal:${personId}`),
    sql`
      INSERT INTO invest_document_comments
        (offering_id, document_id, kind, anchor, slide, target, quote, body, author_person_id, public)
      VALUES (${offeringId}, ${current.id}, ${input.kind as string}, ${anchor}, ${slide},
              ${target ? JSON.stringify(target) : null}, ${quote}, ${body}, ${personId}, ${visibility === 'all'})
      RETURNING id
    `,
  ])) as any[][]
  return { id: rows?.[0].id }
}

/**
 * A question or comment that is not on a document: on an FAQ item ("spør om dette"), or on
 * the offering in general ("still et spørsmål"). Same rules as on the deck: the writer
 * chooses who sees it, the committee answers. An FAQ item must be one the writer can see
 * and not retired (a member: published).
 */
export async function addOfferingQuestion(
  personId: string,
  offeringId: string,
  isCommittee: boolean,
  input: { kind?: unknown; body?: unknown; visibility?: unknown; faqItemId?: unknown },
): Promise<{ id: string }> {
  const kind = given(input.kind) ? input.kind : 'question'
  if (!DOCUMENT_COMMENT_KINDS.includes(kind as DocumentCommentKind)) {
    throw createError({ statusCode: 400, message: 'invest.comments.errors.kind' })
  }
  const visibility = given(input.visibility) ? input.visibility : DEFAULT_VISIBILITY
  if (!DOCUMENT_COMMENT_VISIBILITIES.includes(visibility as DocumentCommentVisibility)) {
    throw createError({ statusCode: 400, message: 'invest.comments.errors.visibility' })
  }
  const body = cleanBody(input.body, MAX_DOCUMENT_COMMENT, 'invest.comments.errors.body')
  const sql = useDatabase()
  let faqItemId: string | null = null
  if (given(input.faqItemId)) {
    if (typeof input.faqItemId !== 'string' || !UUID.test(input.faqItemId)) {
      throw createError({ statusCode: 400, message: 'invest.questions.errors.faqItem' })
    }
    const item = (
      await sql`
      SELECT id FROM invest_faq_items
      WHERE id = ${input.faqItemId} AND offering_id = ${offeringId}
        AND (status = 'published' OR (${isCommittee} AND status = 'draft'))
    `
    )[0] as any
    if (!item) throw createError({ statusCode: 400, message: 'invest.questions.errors.faqItem' })
    faqItemId = item.id
  }
  await underRateLimit(personId)
  const [, rows] = (await sql.transaction([
    setActor(sql, `portal:${personId}`),
    sql`
      INSERT INTO invest_document_comments (offering_id, faq_item_id, kind, body, author_person_id, public)
      VALUES (${offeringId}, ${faqItemId}, ${kind as string}, ${body}, ${personId}, ${visibility === 'all'})
      RETURNING id
    `,
  ])) as any[][]
  return { id: rows?.[0].id }
}

/** A comment of this offering, or a 404 (also for an id from another offering). */
async function commentOf(offeringId: string, commentId: string) {
  if (!UUID.test(commentId)) throw createError({ statusCode: 404, message: 'Not found' })
  const sql = useDatabase()
  const rows = await sql`
    SELECT c.id, c.parent_id, c.document_id, c.faq_item_id, c.author_person_id, c.withdrawn_at
    FROM invest_document_comments c
    WHERE c.id = ${commentId} AND c.offering_id = ${offeringId}
  `
  const r = rows[0] as any
  if (!r) throw createError({ statusCode: 404, message: 'Not found' })
  return r as {
    id: string
    parent_id: string | null
    document_id: string | null
    faq_item_id: string | null
    author_person_id: string
    withdrawn_at: string | null
  }
}

/** The committee replies to a comment or question, for its author only or for everyone. */
export async function replyToDocumentComment(
  personId: string,
  offeringId: string,
  commentId: string,
  input: { body?: unknown; public?: unknown },
): Promise<{ id: string }> {
  const root = await commentOf(offeringId, commentId)
  if (root.parent_id) throw createError({ statusCode: 400, message: 'invest.comments.errors.replyToReply' })
  if (root.withdrawn_at) throw createError({ statusCode: 409, message: 'invest.comments.errors.withdrawn' })
  const body = cleanBody(input.body, MAX_DOCUMENT_COMMENT, 'invest.comments.errors.body')
  await underRateLimit(personId)
  const sql = useDatabase()
  // A reply sits where its question sits: the same offering, document version and FAQ item (054's trigger).
  const [, rows] = (await sql.transaction([
    setActor(sql, `portal:${personId}`),
    sql`
      INSERT INTO invest_document_comments
        (offering_id, document_id, faq_item_id, parent_id, kind, body, author_person_id, public)
      VALUES (${offeringId}, ${root.document_id}, ${root.faq_item_id}, ${root.id}, 'reply', ${body}, ${personId},
              ${input.public === true})
      RETURNING id
    `,
  ])) as any[][]
  return { id: rows?.[0].id }
}

/** The committee shows a reply to every member, or takes it back. */
export async function setDocumentReplyPublic(
  personId: string,
  offeringId: string,
  replyId: string,
  value: unknown,
): Promise<void> {
  if (typeof value !== 'boolean') throw createError({ statusCode: 400, message: 'invest.comments.errors.unknown' })
  const reply = await commentOf(offeringId, replyId)
  if (!reply.parent_id) throw createError({ statusCode: 400, message: 'invest.comments.errors.notReply' })
  const sql = useDatabase()
  await sql.transaction([
    setActor(sql, `portal:${personId}`),
    sql`UPDATE invest_document_comments SET public = ${value} WHERE id = ${reply.id}`,
  ])
}

/** The author withdraws their own comment or reply. The row stays, marked. */
export async function withdrawDocumentComment(personId: string, offeringId: string, commentId: string): Promise<void> {
  const c = await commentOf(offeringId, commentId)
  if (c.author_person_id !== personId || c.withdrawn_at) throw createError({ statusCode: 404, message: 'Not found' })
  const sql = useDatabase()
  await sql.transaction([
    setActor(sql, `portal:${personId}`),
    sql`UPDATE invest_document_comments SET withdrawn_at = NOW() WHERE id = ${c.id} AND withdrawn_at IS NULL`,
  ])
}

/** Per document key: threads with no reply yet (the committee's to-do), for the offering page. */
export async function unansweredDocumentThreads(offeringId: string): Promise<Record<string, number>> {
  const sql = useDatabase()
  const rows = await sql`
    SELECT d.key, COUNT(*)::int AS n
    FROM invest_document_comments c
    JOIN invest_offering_documents d ON d.id = c.document_id
    WHERE c.offering_id = ${offeringId} AND c.parent_id IS NULL AND c.withdrawn_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM invest_document_comments r
                      WHERE r.parent_id = c.id AND r.withdrawn_at IS NULL)
    GROUP BY d.key
  `
  return Object.fromEntries((rows as any[]).map((r) => [r.key, r.n]))
}

/**
 * The offering page's counts: threads every member sees (the writer chose "alle", or a
 * reply is for everyone; never withdrawn) and, for the committee, threads from every
 * place with no reply yet.
 */
export async function threadCounts(offeringId: string): Promise<{ shared: number; waiting: number }> {
  const sql = useDatabase()
  const rows = await sql`
    SELECT
      COUNT(*) FILTER (WHERE c.public OR EXISTS (
        SELECT 1 FROM invest_document_comments r
        WHERE r.parent_id = c.id AND r.public AND r.withdrawn_at IS NULL))::int AS shared,
      COUNT(*) FILTER (WHERE NOT EXISTS (
        SELECT 1 FROM invest_document_comments r
        WHERE r.parent_id = c.id AND r.withdrawn_at IS NULL))::int AS waiting
    FROM invest_document_comments c
    WHERE c.offering_id = ${offeringId} AND c.parent_id IS NULL AND c.withdrawn_at IS NULL
  `
  const r = rows[0] as any
  return { shared: r?.shared ?? 0, waiting: r?.waiting ?? 0 }
}
