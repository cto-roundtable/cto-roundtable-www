/**
 * An offering's FAQ in the portal (invest_faq_items, ctoroundtable-hq migration 054). All
 * SQL for it lives here; the rules (valid input, order, who sees what, promoting a
 * thread) are pure in server/utils/investFaqRules.ts.
 *
 * Who sees what: published items to every member who can see the offering
 * (requireVisibleOffering runs first); drafts, retired items and where an answer came
 * from (origin) to the investment committee (`current-komite`, isDocumentCommentReader,
 * the same reader as the deck's threads) only. The committee writes; every write names
 * its writer (setActor) for the audit trigger. Items are never deleted, only retired.
 *
 * The red thread: a question asked on an item is a thread with faq_item_id
 * (server/utils/investComments.ts); an item made from a thread has from_thread_id and an
 * origin {kind: 'thread'}.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function rowToItem(r: any): FaqItemRow {
  return {
    id: r.id,
    section: r.section,
    position: Number(r.position),
    question: r.question,
    answer: r.answer,
    status: r.status,
    origin: Array.isArray(r.origin) ? r.origin : [],
    fromThreadId: r.from_thread_id ?? null,
    publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }
}

async function allItems(offeringId: string): Promise<FaqItemRow[]> {
  const sql = useDatabase()
  const rows = (await sql`
    SELECT id, section, position, question, answer, status, origin, from_thread_id, published_at, created_at, updated_at
    FROM invest_faq_items WHERE offering_id = ${offeringId}
  `) as any[]
  return rows.map(rowToItem)
}

/** The items this viewer may see, in display order (sections by their first item). */
export async function listFaqItems(offeringId: string, isCommittee: boolean): Promise<FaqItemView[]> {
  const sql = useDatabase()
  const rows = (await sql`
    SELECT id, section, position, question, answer, status, origin, from_thread_id, published_at, created_at, updated_at
    FROM invest_faq_items
    WHERE offering_id = ${offeringId} AND (${isCommittee} OR status = 'published')
  `) as any[]
  return displayOrder(rows.map(rowToItem))
    .map((it) => faqItemView(it, isCommittee))
    .filter((it): it is FaqItemView => it !== null)
}

/** How many published items an offering has (the offering page's FAQ card). */
export async function countPublishedFaqItems(offeringId: string): Promise<number> {
  const sql = useDatabase()
  const rows = await sql`
    SELECT COUNT(*)::int AS n FROM invest_faq_items WHERE offering_id = ${offeringId} AND status = 'published'
  `
  return (rows[0] as any)?.n ?? 0
}

/**
 * The offering for an FAQ write: visible to this person and they are on the committee,
 * else the 404 of a missing offering (the committee page's gate).
 */
export async function requireFaqManager(personId: string, slug: string) {
  const { offering, preview } = await requireVisibleOffering(personId, slug)
  if (!(await isDocumentCommentReader(personId))) throw createError({ statusCode: 404, message: 'Not found' })
  return { offering, preview }
}

function parsed(input: Record<string, unknown>, partial: boolean): FaqInput {
  const r = parseFaqInput(input, partial)
  if (!r.ok) throw createError({ statusCode: 400, message: r.error })
  return r.value
}

/** Renumber every item of the offering to 10, 20, …, as statements for a transaction. */
function renumber(sql: ReturnType<typeof useDatabase>, changes: { id: string; position: number }[]) {
  return changes.map((c) => sql`UPDATE invest_faq_items SET position = ${c.position} WHERE id = ${c.id}`)
}

/** A new item, at the end of its section (or a new section last). Draft unless published is asked for. */
export async function createFaqItem(
  personId: string,
  offeringId: string,
  input: Record<string, unknown>,
  extra: { fromThreadId?: string; origin?: FaqOrigin[] } = {},
): Promise<{ id: string }> {
  const v = parsed(input, false)
  const items = await allItems(offeringId)
  const position = positionInSection(items, v.section as string)
  const origin = extra.origin ?? v.origin ?? []
  const sql = useDatabase()
  const result = (await sql.transaction([
    setActor(sql, `portal:${personId}`),
    sql`
      INSERT INTO invest_faq_items (offering_id, section, position, question, answer, status, origin, from_thread_id)
      VALUES (${offeringId}, ${v.section as string}, ${position}, ${v.question as string}, ${v.answer as string},
              ${v.status ?? 'draft'}, ${JSON.stringify(origin)}, ${extra.fromThreadId ?? null})
      RETURNING id, created_at
    `,
  ])) as any[][]
  const created = result[1]?.[0]
  // The new item shares its section's last position; renumbering puts it right after it.
  const after = [
    ...items,
    { id: created.id, section: v.section as string, position, createdAt: new Date(created.created_at).toISOString() },
  ]
  const changes = normalizePositions(after)
  if (changes.length) await sql.transaction([setActor(sql, `portal:${personId}`), ...renumber(sql, changes)])
  return { id: created.id }
}

async function requireItem(offeringId: string, id: string): Promise<{ item: FaqItemRow; items: FaqItemRow[] }> {
  if (!UUID_RE.test(id)) throw createError({ statusCode: 404, message: 'Not found' })
  const items = await allItems(offeringId)
  const item = items.find((it) => it.id === id)
  if (!item) throw createError({ statusCode: 404, message: 'Not found' })
  return { item, items }
}

/** Edit question, answer, section or status (publish, retire, back to draft). A new section moves it to that section's end. */
export async function updateFaqItem(
  personId: string,
  offeringId: string,
  id: string,
  input: Record<string, unknown>,
): Promise<void> {
  const v = parsed(input, true)
  const { item, items } = await requireItem(offeringId, id)
  const section = v.section ?? item.section
  const position = section === item.section ? item.position : positionInSection(items, section, item.id)
  const sql = useDatabase()
  const statements = [
    setActor(sql, `portal:${personId}`),
    sql`
      UPDATE invest_faq_items SET
        section = ${section},
        position = ${position},
        question = ${v.question ?? item.question},
        answer = ${v.answer ?? item.answer},
        status = ${v.status ?? item.status},
        origin = ${JSON.stringify(v.origin ?? item.origin)}
      WHERE id = ${item.id} AND offering_id = ${offeringId}
    `,
  ]
  if (section !== item.section) {
    // Moved to another section: placed after that section's last item (a newer updated row ties after it).
    const moved = items.map((it) => (it.id === item.id ? { ...it, section, position, createdAt: '9999' } : it))
    statements.push(...renumber(sql, normalizePositions(moved)))
  }
  await sql.transaction(statements)
}

/** One step up or down within its section. 409 when it is already first or last there. */
export async function moveFaqItem(personId: string, offeringId: string, id: string, dir: unknown): Promise<void> {
  if (dir !== 'up' && dir !== 'down') throw createError({ statusCode: 400, message: 'invest.faq.errors.move' })
  const { items } = await requireItem(offeringId, id)
  const changes = moveWithinSection(items, id, dir)
  if (!changes) throw createError({ statusCode: 409, message: 'invest.faq.errors.move' })
  if (!changes.length) return
  const sql = useDatabase()
  await sql.transaction([setActor(sql, `portal:${personId}`), ...renumber(sql, changes)])
}

/**
 * "Legg i FAQ-en": a published item made from a thread, with from_thread_id and an origin
 * naming the thread (never the asker). The committee wrote the question and the answer in
 * the dialog (prefilled by promoteDraft). The thread must be a root of this offering, not
 * withdrawn.
 */
export async function promoteThreadToFaq(
  personId: string,
  offeringId: string,
  threadId: string,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  const thread = await committeeThread(offeringId, threadId)
  if (!thread) throw createError({ statusCode: 404, message: 'Not found' })
  if (thread.withdrawnAt) throw createError({ statusCode: 409, message: 'invest.comments.errors.withdrawn' })
  return createFaqItem(
    personId,
    offeringId,
    { ...input, status: input.status ?? 'published' },
    { fromThreadId: thread.id, origin: [threadOrigin(thread.id, thread.createdAt)] },
  )
}
