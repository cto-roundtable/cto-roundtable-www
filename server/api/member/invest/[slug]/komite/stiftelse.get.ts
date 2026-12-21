// GET /api/member/invest/:slug/komite/stiftelse?format=csv|json
// The stiftelse export, the ONLY route that decrypts a national ID number
// (decisions/2026-12-21-fnr-only-snorre.md). Gate and audit: server/utils/investStiftelse.ts.
// Not the committee: NUXT_PII_READER_PERSON_IDS only (Snorre), with a sign-in from the last
// 10 minutes, one api_audit_log row per attempt, and Cache-Control no-store.
export default defineEventHandler(async (event) => {
  const session = event.context.session
  const slug = getRouterParam(event, 'slug') ?? ''
  const { offering } = await requireVisibleOffering(session.personId, slug)
  const format = getQuery(event).format === 'json' ? 'json' : 'csv'
  setHeader(event, 'Cache-Control', 'no-store')

  const audit = beginAudit(event)
  audit.ownerPersonId = session.personId
  audit.scope = 'pii:decrypt'
  audit.targetType = 'invest_offering'
  audit.targetId = offering.slug
  audit.summary = { format }
  const refuse = async (status: number, reason: string, body: Record<string, unknown>) => {
    audit.status = status
    audit.summary = { ...audit.summary, refused: reason }
    await writeAudit(audit)
    throw createError({ statusCode: status, message: String(body.message ?? reason), data: body })
  }

  // A non-reader gets the same 404 as a missing page, and the attempt is still logged.
  if (!isPiiReader(session.personId)) await refuse(404, 'not_reader', { message: 'Not found' })
  if (!isRecentSession(session)) await refuse(403, 'reauth', { code: 'reauth', message: 'invest.stiftelse.reauth' })
  const ring = runtimeKeyring()
  if (!ring) await refuse(503, 'no_key', { message: 'invest.stiftelse.noKey' })

  let result: ReturnType<typeof buildStiftelse>
  try {
    result = buildStiftelse(await readStiftelseRows(offering.id), ring)
  } catch (err) {
    audit.status = 500
    audit.summary = { ...audit.summary, error: 'decrypt_or_read' }
    await writeAudit(audit)
    throw err
  }
  audit.status = 200
  audit.summary = { format, rows: result.stiftere.length, decrypted: result.decrypted, missing: result.mangler.length }
  await writeAudit(audit)

  if (format === 'json') return result
  setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
  setHeader(event, 'Content-Disposition', `attachment; filename="stiftelse-${offering.slug}.csv"`)
  return stiftelseCsv(result)
})
