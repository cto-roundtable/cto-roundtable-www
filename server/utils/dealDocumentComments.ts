/**
 * Comments ON a case's document (a founder's pitch deck, a PDF) by members, the committee and
 * agents. All SQL for them lives here; the rules are pure in server/utils/caseDeckRules.ts.
 * A pin is a deal_comments row with a place (hq migration 056): it is input on the case like
 * any other comment, so the committee's lists, the digest and GET /api/admin/comments see it.
 *
 * Every member route runs requireCaseDocument first: the case check (a case you cannot see
 * is the 404 of one that does not exist), then the material (a document is only there once
 * it is shared with you), then the document itself. Only after that are rows read, and
 * buildDeckThreads leaves out every row the viewer may not see (canSeeDeckRow).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY = /^[a-z0-9-]{1,40}$/
/** Comments and replies one person may write in an hour on cases (as addComment). */
const PERSON_MAX_PER_HOUR = 20

export interface CaseDocumentVersion {
  id: string
  key: string
  title: string
  version: number
  contentType: string
}

/** The current version of a document key of this deal, or null. */
async function currentDocument(dealId: string, key: string): Promise<CaseDocumentVersion | null> {
  if (!KEY.test(key)) return null
  const sql = useDatabase()
  const r = (
    await sql`
    SELECT id, key, title, version, content_type FROM deal_documents
    WHERE deal_id = ${dealId} AND key = ${key}
    ORDER BY version DESC LIMIT 1
  `
  )[0] as any
  return r ? { id: r.id, key: r.key, title: r.title, version: r.version, contentType: r.content_type } : null
}

/** The case, and the current version of its document `key`, for a viewer who may see both; else the 404. */
export async function requireCaseDocument(viewer: CaseViewer, slug: string, key: string) {
  const deal = await requireCase(viewer, slug)
  const doc = deal.materialShared ? await currentDocument(deal.id, key) : null
  if (!doc) throw createError({ statusCode: 404, message: 'Document not found' })
  return { deal, doc }
}

/** Every row of the threads on any version of this document key, oldest first (unfiltered). */
async function documentRows(dealId: string, key: string): Promise<DeckRow[]> {
  const sql = useDatabase()
  const rows = await sql`
    SELECT c.id, c.parent_id, c.kind, c.page, c.target, c.body, c.withdrawn_at, c.created_at,
           c.author_person_id, p.name AS author_name, c.by_kind, c.agent_ref,
           d.version,
           COALESCE(root.author_person_id, c.author_person_id) AS root_author_person_id,
           COALESCE(root.withdrawn_at, c.withdrawn_at) AS root_withdrawn_at
    FROM deal_comments c
    LEFT JOIN deal_comments root ON root.id = c.parent_id
    JOIN deal_documents d ON d.id = COALESCE(root.document_id, c.document_id)
    LEFT JOIN persons p ON p.id = c.author_person_id
    WHERE c.deal_id = ${dealId} AND d.deal_id = ${dealId} AND d.key = ${key}
    ORDER BY c.created_at, c.id
  `
  return (rows as any[]).map((r) => ({ ...r, page: r.page === null ? null : Number(r.page) }))
}

/** What this viewer sees on one document of a case: the threads, and whether they reply. */
export async function listCaseDocumentThreads(viewer: CaseViewer, dealId: string, doc: CaseDocumentVersion) {
  const threads = buildDeckThreads(viewer, await documentRows(dealId, doc.key))
  return { version: doc.version, canReply: viewer.isCommittee, threads }
}

async function underPersonLimit(personId: string) {
  const sql = useDatabase()
  const recent = await sql`
    SELECT COUNT(*)::int AS n FROM deal_comments
    WHERE author_person_id = ${personId} AND created_at > NOW() - interval '1 hour'
  `
  if ((recent[0] as any).n >= PERSON_MAX_PER_HOUR) {
    throw createError({ statusCode: 429, message: 'invest.comments.errors.tooMany' })
  }
}

/**
 * A member (or the committee) pins a comment on the current version: on a page and a point
 * of it, or on the document as a whole. It is for the committee only; "alle" does not exist
 * on a case (§5). Tied to the open round, if any, like every comment on the case.
 */
export async function addCaseDocumentComment(
  personId: string,
  dealId: string,
  doc: CaseDocumentVersion,
  input: { kind?: unknown; body?: unknown; slide?: unknown; target?: unknown; visibility?: unknown },
): Promise<{ id: string }> {
  const kind = input.kind ?? 'comment'
  if (!DECK_COMMENT_KINDS.includes(kind as DeckCommentKind)) {
    throw createError({ statusCode: 400, message: 'invest.comments.errors.kind' })
  }
  if (input.visibility !== undefined && input.visibility !== null && input.visibility !== 'committee') {
    throw createError({ statusCode: 400, message: 'invest.comments.errors.visibility' })
  }
  const body = deckBody(input.body)
  if (body === 'empty') throw createError({ statusCode: 400, message: 'invest.comments.errors.body' })
  if (body === 'long') throw createError({ statusCode: 400, message: 'invest.comments.errors.tooLong' })
  let page: number | null = null
  if (input.slide !== undefined && input.slide !== null && input.slide !== '') {
    page = deckPageOf(input.slide)
    if (page === null) throw createError({ statusCode: 400, message: 'invest.comments.errors.anchor' })
  }
  const target = page === null ? null : cleanDeckTarget(input.target)
  if (target === 'bad') throw createError({ statusCode: 400, message: 'invest.comments.errors.anchor' })
  await underPersonLimit(personId)
  const sql = useDatabase()
  const [, rows] = (await sql.transaction([
    setActor(sql, `portal:${personId}`),
    sql`
      INSERT INTO deal_comments (deal_id, round_id, kind, body, author_person_id, document_id, page, target)
      VALUES (
        ${dealId},
        (SELECT id FROM deal_rounds WHERE deal_id = ${dealId} AND status = 'open' ORDER BY opened_at DESC LIMIT 1),
        ${kind as string}, ${body}, ${personId}, ${doc.id}, ${page}, ${target ? JSON.stringify(target) : null}
      )
      RETURNING id
    `,
  ])) as any[][]
  return { id: rows?.[0].id }
}

/** The committee replies in a thread on a case (one level; never to a withdrawn comment). */
export async function replyToCaseComment(
  personId: string,
  dealId: string,
  commentId: string,
  input: { body?: unknown },
): Promise<{ id: string }> {
  if (!UUID.test(commentId)) throw createError({ statusCode: 404, message: 'Not found' })
  const sql = useDatabase()
  const root = (
    await sql`SELECT id, parent_id, withdrawn_at FROM deal_comments WHERE id = ${commentId} AND deal_id = ${dealId}`
  )[0] as any
  if (!root) throw createError({ statusCode: 404, message: 'Not found' })
  if (root.parent_id) throw createError({ statusCode: 400, message: 'invest.comments.errors.replyToReply' })
  if (root.withdrawn_at) throw createError({ statusCode: 409, message: 'invest.comments.errors.withdrawn' })
  const body = deckBody(input.body)
  if (body === 'empty') throw createError({ statusCode: 400, message: 'invest.comments.errors.body' })
  if (body === 'long') throw createError({ statusCode: 400, message: 'invest.comments.errors.tooLong' })
  await underPersonLimit(personId)
  const [, rows] = (await sql.transaction([
    setActor(sql, `portal:${personId}`),
    sql`
      INSERT INTO deal_comments (deal_id, parent_id, kind, body, author_person_id)
      VALUES (${dealId}, ${root.id}, 'reply', ${body}, ${personId})
      RETURNING id
    `,
  ])) as any[][]
  return { id: rows?.[0].id }
}

/**
 * An agent writes a comment on a case's document (POST /api/admin/deals/:slug/documents/:key/comments,
 * scope comments:write). On the current version unless it names one, on a page and a point or
 * on the document as a whole. It has no person: it is shown as the agent (its token's name),
 * and the token's owner answers for it. Only the committee sees it.
 */
export async function addAgentDocumentComment(
  caller: { tokenId: string; tokenName: string },
  deal: { id: string; slug: string },
  key: string,
  input: Record<string, unknown>,
) {
  const parsed = parseAgentComment(input)
  if (!parsed.ok) throw createError({ statusCode: 400, message: parsed.error })
  const { page, target, body, kind, version } = parsed.value
  const sql = useDatabase()
  let doc: CaseDocumentVersion | null = null
  if (version === null) doc = await currentDocument(deal.id, key)
  else if (KEY.test(key)) {
    const r = (
      await sql`
      SELECT id, key, title, version, content_type FROM deal_documents
      WHERE deal_id = ${deal.id} AND key = ${key} AND version = ${version}
    `
    )[0] as any
    doc = r ? { id: r.id, key: r.key, title: r.title, version: r.version, contentType: r.content_type } : null
  }
  if (!doc) throw createError({ statusCode: 404, message: 'Document not found' })
  const recent = await sql`
    SELECT COUNT(*)::int AS n FROM deal_comments
    WHERE api_token_id = ${caller.tokenId} AND created_at > NOW() - interval '1 hour'
  `
  if ((recent[0] as any).n >= AGENT_MAX_PER_HOUR) {
    throw createError({ statusCode: 429, message: `At most ${AGENT_MAX_PER_HOUR} comments an hour per token` })
  }
  const agent = deckAgentName(caller.tokenName)
  const [, rows] = (await sql.transaction([
    setActor(sql, `api:${caller.tokenId}`),
    sql`
      INSERT INTO deal_comments (deal_id, round_id, kind, body, by_kind, agent_ref, api_token_id, document_id, page, target)
      VALUES (
        ${deal.id},
        (SELECT id FROM deal_rounds WHERE deal_id = ${deal.id} AND status = 'open' ORDER BY opened_at DESC LIMIT 1),
        ${kind}, ${body}, 'agent', ${agent}, ${caller.tokenId}, ${doc.id}, ${page},
        ${target ? JSON.stringify(target) : null}
      )
      RETURNING id, created_at
    `,
  ])) as any[][]
  const row = rows?.[0]
  return {
    comment: {
      id: row.id as string,
      deal: { slug: deal.slug },
      document: { key: doc.key, version: doc.version },
      page,
      point: target?.point ? { x: target.point.x, y: target.point.y } : null,
      kind,
      agent: { name: agent },
      createdAt: row.created_at,
    },
  }
}
